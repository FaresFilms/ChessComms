import { Chess } from 'chess.js';
import type { GameMeta, PlayerInfo, PlyRecord, StreamState } from '../types';

interface LichessPlayerRaw {
  user?: { name?: string; title?: string; id?: string };
  name?: string;
  aiLevel?: number;
  rating?: number;
  ratingDiff?: number;
}

interface LichessGameLine {
  id?: string;
  speed?: string;
  perf?: string;
  rated?: boolean;
  variant?: { key?: string; name?: string; short?: string };
  players?: {
    white?: LichessPlayerRaw;
    black?: LichessPlayerRaw;
  };
  fen?: string;
  lm?: string;
  wc?: number;
  bc?: number;
  turns?: number;
  status?: { id: number; name: string };
  winner?: 'white' | 'black';
}

function normalizePlayer(raw: LichessPlayerRaw | undefined, fallback: string): PlayerInfo {
  if (!raw) return { name: fallback };
  if (raw.aiLevel) {
    return { name: `Stockfish Level ${raw.aiLevel}`, rating: raw.rating, ratingDiff: raw.ratingDiff };
  }
  return {
    name: raw.user?.name || raw.name || fallback,
    title: raw.user?.title,
    rating: raw.rating,
    ratingDiff: raw.ratingDiff,
  };
}

/**
 * Extract an 8-character Lichess game ID from a URL or raw ID.
 */
export function parseLichessGameId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Raw 8-12 char alphanumeric ID
  if (/^[a-zA-Z0-9]{8,12}$/.test(trimmed)) {
    return trimmed.slice(0, 8);
  }

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProtocol);
    if (!url.hostname.toLowerCase().includes('lichess.org')) {
      return null;
    }
    const segments = url.pathname.split('/').filter(Boolean);
    for (const seg of segments) {
      if (/^[a-zA-Z0-9]{8,12}$/.test(seg) && seg !== 'analysis' && seg !== 'study') {
        return seg.slice(0, 8);
      }
    }
  } catch {
    // Fallback regex
    const match = trimmed.match(/lichess\.org\/([a-zA-Z0-9]{8})/);
    if (match) return match[1];
  }

  return null;
}

/**
 * Fetch an active standard game ID from Lichess TV channels.
 */
export async function fetchLichessTvGameId(): Promise<string> {
  const res = await fetch('https://lichess.org/api/tv/channels');
  if (!res.ok) {
    throw new Error(`Lichess TV returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as Record<string, { gameId?: string }>;
  const preferredChannels = ['blitz', 'rapid', 'bullet', 'classical', 'best', 'ultraBullet'];
  for (const ch of preferredChannels) {
    const gid = data[ch]?.gameId;
    if (gid) return gid;
  }
  throw new Error('No active standard Lichess TV game found');
}

function uciToSan(prevFen: string | null, uci: string | null): string | null {
  if (!prevFen || !uci || uci.length < 4) return null;
  try {
    const chess = new Chess(prevFen);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci[4] : undefined;
    const move = chess.move({ from, to, promotion });
    return move ? move.san : uci;
  } catch {
    return uci;
  }
}

const KEEPALIVE_TIMEOUT_MS = 18000;

function isTerminalStatus(status?: { id: number; name: string }): boolean {
  if (!status) return false;
  if (status.name === 'created' || status.name === 'started') return false;
  return status.id >= 25 || (status.name !== 'created' && status.name !== 'started');
}

export interface StreamCallbacks {
  onStateChange: (state: StreamState, message?: string) => void;
  onMeta: (meta: GameMeta) => void;
  onPlies: (plies: PlyRecord[]) => void;
}

export class LichessGameStream {
  private readonly gameId: string;
  private readonly callbacks: StreamCallbacks;
  private controller: AbortController | null = null;
  private stopped = false;
  private stalledAbort = false;
  private reconnectTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private reconnectAttempt = 0;

  private plies: PlyRecord[] = [];
  private meta: GameMeta | null = null;
  private finished = false;

  constructor(gameId: string, callbacks: StreamCallbacks) {
    this.gameId = gameId;
    this.callbacks = callbacks;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearWatchdog();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      window.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private resetWatchdog(): void {
    this.clearWatchdog();
    if (this.stopped || this.finished) return;
    this.watchdogTimer = window.setTimeout(() => {
      if (this.stopped || this.finished) return;
      this.stalledAbort = true;
      this.controller?.abort();
    }, KEEPALIVE_TIMEOUT_MS);
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopped || this.finished) return;
    const delayMs = Math.min(10000, 1000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.callbacks.onStateChange(
      'reconnecting',
      `${reason}. Reconnecting in ${Math.round(delayMs / 1000)}s...`,
    );
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && !this.finished) {
        this.connect();
      }
    }, delayMs);
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.finished) return;

    this.controller = new AbortController();
    this.stalledAbort = false;
    const isReconnect = this.plies.length > 0 || this.meta !== null;
    this.callbacks.onStateChange(isReconnect ? 'reconnecting' : 'connecting');

    try {
      const response = await fetch(`https://lichess.org/api/stream/game/${this.gameId}`, {
        headers: { Accept: 'application/x-ndjson' },
        cache: 'no-store',
        signal: this.controller.signal,
      });

      if (!response.ok) {
        if (response.status === 404) {
          this.callbacks.onStateChange('error', `Game "${this.gameId}" not found on Lichess.`);
          return;
        }
        if (response.status === 429) {
          this.scheduleReconnect('Rate limited by Lichess');
          return;
        }
        throw new Error(`HTTP ${response.status}`);
      }

      if (!response.body) {
        throw new Error('ReadableStream not supported by browser');
      }

      this.reconnectAttempt = 0;
      this.callbacks.onStateChange('live');
      this.resetWatchdog();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let linePlyIndex = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        this.resetWatchdog();
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line.length > 0) {
            linePlyIndex = this.handleLine(line, linePlyIndex);
          }
          newlineIdx = buffer.indexOf('\n');
        }
      }

      const trailing = buffer.trim();
      if (trailing.length > 0) {
        this.handleLine(trailing, linePlyIndex);
      }

      this.clearWatchdog();

      if (!this.stopped) {
        if (this.finished) {
          this.callbacks.onStateChange('finished');
        } else {
          this.scheduleReconnect('Stream closed');
        }
      }
    } catch (err) {
      this.clearWatchdog();
      if (this.stopped) return;
      if (this.stalledAbort) {
        this.stalledAbort = false;
        this.scheduleReconnect('Stream stalled');
        return;
      }
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Network error';
      this.scheduleReconnect(`Connection lost (${msg})`);
    }
  }

  private handleLine(rawLine: string, linePlyIndex: number): number {
    let parsed: LichessGameLine;
    try {
      parsed = JSON.parse(rawLine) as LichessGameLine;
    } catch {
      return linePlyIndex;
    }

    // Metadata line (initial game info or final game-over summary)
    if (parsed.players && parsed.id) {
      const terminal = isTerminalStatus(parsed.status);
      this.meta = {
        id: parsed.id,
        speed: parsed.speed,
        perf: parsed.perf,
        variant: parsed.variant?.key,
        rated: parsed.rated,
        white: normalizePlayer(parsed.players.white, 'White'),
        black: normalizePlayer(parsed.players.black, 'Black'),
        status: terminal ? parsed.status : undefined,
        winner: terminal ? parsed.winner : undefined,
      };
      this.callbacks.onMeta(this.meta);

      if (terminal) {
        this.finished = true;
        this.clearWatchdog();
        this.callbacks.onStateChange('finished');
      }
      return linePlyIndex;
    }

    // Position / move line
    if (parsed.fen) {
      if (linePlyIndex >= this.plies.length) {
        // Check if Lichess sent a live takeback (matching one of the last 1-3 plies)
        if (this.plies.length >= 2) {
          const checkStart = Math.max(0, this.plies.length - 3);
          for (let i = this.plies.length - 2; i >= checkStart; i--) {
            if (this.plies[i].fen === parsed.fen) {
              const truncated = this.plies.slice(0, i + 1);
              truncated[i] = { ...truncated[i], wc: parsed.wc, bc: parsed.bc };
              this.plies = truncated;
              this.callbacks.onPlies(this.plies);
              return i + 1;
            }
          }
        }

        const prevFen = this.plies.length > 0 ? this.plies[this.plies.length - 1].fen : null;
        const uci = parsed.lm ?? null;
        const san = uciToSan(prevFen, uci);
        const record: PlyRecord = {
          ply: linePlyIndex,
          fen: parsed.fen,
          uci,
          san,
          wc: parsed.wc,
          bc: parsed.bc,
        };
        this.plies = [...this.plies, record];
        this.callbacks.onPlies(this.plies);
        return linePlyIndex + 1;
      }

      // Reconnect replay: reconcile if line diverged (e.g. takeback while disconnected)
      const existing = this.plies[linePlyIndex];
      if (existing.fen !== parsed.fen) {
        const prefix = this.plies.slice(0, linePlyIndex);
        const prevFen = prefix.length > 0 ? prefix[prefix.length - 1].fen : null;
        const uci = parsed.lm ?? null;
        const san = uciToSan(prevFen, uci);
        const record: PlyRecord = {
          ply: linePlyIndex,
          fen: parsed.fen,
          uci,
          san,
          wc: parsed.wc,
          bc: parsed.bc,
        };
        this.plies = [...prefix, record];
        this.callbacks.onPlies(this.plies);
      } else if (linePlyIndex === this.plies.length - 1) {
        if (existing.wc !== parsed.wc || existing.bc !== parsed.bc) {
          const updated = [...this.plies];
          updated[linePlyIndex] = { ...existing, wc: parsed.wc, bc: parsed.bc };
          this.plies = updated;
          this.callbacks.onPlies(this.plies);
        }
      }
      return linePlyIndex + 1;
    }

    return linePlyIndex;
  }
}
