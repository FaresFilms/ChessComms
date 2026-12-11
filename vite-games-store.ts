import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Chess } from 'chess.js';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

export interface RecordedGame {
  id: string;
  source: 'chess.com' | 'pgn' | 'manual';
  sourceUrl?: string;
  white: string;
  black: string;
  whiteRating?: number;
  blackRating?: number;
  result: string;
  timeControl?: string;
  playedAs: 'white' | 'black';
  pgn: string;
  moveCount: number;
  playedAt: string;
  recordedAt: string;
}

interface SaveGameBody {
  pgn?: unknown;
  moves?: unknown;
  white?: unknown;
  black?: unknown;
  whiteRating?: unknown;
  blackRating?: unknown;
  result?: unknown;
  timeControl?: unknown;
  playedAs?: unknown;
  source?: unknown;
  sourceUrl?: unknown;
  playedAt?: unknown;
}

const MAX_GAMES = 100;
const STORE_PATH = path.resolve(process.cwd(), 'data', 'recorded-games.json');

let gamesCache: RecordedGame[] | null = null;

function loadGames(): RecordedGame[] {
  if (gamesCache) return gamesCache;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        gamesCache = parsed as RecordedGame[];
        return gamesCache;
      }
    }
  } catch {
    // start empty if corrupted
  }
  gamesCache = [];
  return gamesCache;
}

function persistGames(games: RecordedGame[]): void {
  gamesCache = games.slice(0, MAX_GAMES);
  try {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(gamesCache, null, 2), 'utf8');
  } catch (err) {
    console.warn('[games-store] Failed to persist games:', err);
  }
}

function applyCors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  applyCors(res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function parseOptionalRating(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return Math.round(val);
  if (typeof val === 'string') {
    const n = Number(val.replace(/[^\d]/g, ''));
    if (Number.isFinite(n) && n >= 100 && n <= 4000) return Math.round(n);
  }
  return undefined;
}

function normalizeMovesKey(pgn: string): string {
  try {
    const chess = new Chess();
    chess.loadPgn(pgn);
    return chess.history().join(' ');
  } catch {
    return pgn.trim();
  }
}

const UNICODE_FIGURINE_MAP: Record<string, string> = {
  '♔': 'K',
  '♚': 'K',
  '♕': 'Q',
  '♛': 'Q',
  '♖': 'R',
  '♜': 'R',
  '♗': 'B',
  '♝': 'B',
  '♘': 'N',
  '♞': 'N',
  '♙': '',
  '♟': '',
};

export function normalizeMoveToken(raw: string): string {
  let s = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim();
  for (const [sym, letter] of Object.entries(UNICODE_FIGURINE_MAP)) {
    if (s.includes(sym)) {
      s = s.split(sym).join(letter);
    }
  }
  s = s.replace(/^\d+\.{1,3}/, '');
  s = s.replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
  return s;
}

function isNoiseToken(token: string): boolean {
  if (!token) return true;
  if (/^\d+\.{0,3}$/.test(token)) return true;
  if (/^(1-0|0-1|1\/2-1\/2|\*|½-½)$/i.test(token)) return true;
  // Pure clock / duration / evaluation tokens (e.g. 0:01.2, 9:58, 1.4s, +0.3, -1.2, #3)
  if (/^\d+:\d+(?:\.\d+)?$/.test(token)) return true;
  if (/^\d+(?:\.\d+)?(?:s|sec|ms|m|h)$/i.test(token)) return true;
  if (/^[+-]\d+(?:\.\d+)?$/.test(token)) return true;
  return false;
}

export function tryApplySanToken(
  chess: Chess,
  raw: string,
): 'moved' | 'noise' | 'invalid' {
  const normalized = normalizeMoveToken(raw);
  if (isNoiseToken(normalized)) {
    return 'noise';
  }

  const stripped = normalized.replace(/[!?]+$/, '');
  for (const candidate of [normalized, stripped]) {
    if (!candidate) continue;
    try {
      const moved = chess.move(candidate);
      if (moved) return 'moved';
    } catch {
      // try longest-first legal SAN prefix match below
    }
  }

  // Match legal SAN longest-first so glued timestamps like "e40:01.2" or "Nf39:58"
  // recover the exact legal move without corrupting rank digits like "4" in "e4".
  const legalMoves = chess.moves().sort((a, b) => b.length - a.length);
  for (const san of legalMoves) {
    const sanBase = san.replace(/[+#]$/, '');
    for (const prefix of san === sanBase ? [san] : [san, sanBase]) {
      if (!normalized.startsWith(prefix)) continue;
      const rest = normalized.slice(prefix.length);
      if (!rest || /^(?:[!?+#]+|\s*(?:\d|[:.()])|$)/.test(rest)) {
        try {
          const moved = chess.move(san);
          if (moved) return 'moved';
        } catch {
          // continue checking remaining candidates
        }
      }
    }
  }

  // Fallback for UCI tokens (e.g. e2e4, e7e8q)
  const uciMatch = normalized.match(/^([a-h][1-8])([a-h][1-8])([qrbn])?/i);
  if (uciMatch) {
    try {
      const moved = chess.move({
        from: uciMatch[1].toLowerCase(),
        to: uciMatch[2].toLowerCase(),
        promotion: uciMatch[3]?.toLowerCase(),
      });
      if (moved) return 'moved';
    } catch {
      // ignore invalid UCI
    }
  }

  return 'invalid';
}

export function buildRecordedGame(body: SaveGameBody): RecordedGame | null {
  const rawPgn = typeof body.pgn === 'string' ? body.pgn.trim() : '';
  const rawMoves = Array.isArray(body.moves)
    ? body.moves.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
    : [];

  const chess = new Chess();
  let loadedFromPgn = false;

  if (rawPgn) {
    try {
      chess.loadPgn(rawPgn);
      if (chess.history().length > 0) {
        loadedFromPgn = true;
      }
    } catch {
      loadedFromPgn = false;
    }
  }

  if (!loadedFromPgn) {
    const fallbackPgnTokens =
      rawMoves.length === 0 && rawPgn
        ? rawPgn
            .replace(/^\[[^\]]*\]$/gm, ' ')
            .replace(/\{[^}]*\}/g, ' ')
            .split(/\s+/)
            .filter(Boolean)
        : rawMoves;

    if (fallbackPgnTokens.length > 0) {
      chess.reset();
      let consecutiveInvalid = 0;
      for (const token of fallbackPgnTokens) {
        const status = tryApplySanToken(chess, token);
        if (status === 'moved') {
          consecutiveInvalid = 0;
          continue;
        }
        if (status === 'noise') {
          continue;
        }
        consecutiveInvalid += 1;
        if (consecutiveInvalid >= 3 || (chess.history().length > 0 && consecutiveInvalid >= 2)) {
          break;
        }
      }
    }
  }

  const history = chess.history();
  if (history.length === 0) {
    return null;
  }

  const headers = chess.getHeaders();
  const white =
    (typeof body.white === 'string' && body.white.trim()) ||
    headers.White ||
    'White';
  const black =
    (typeof body.black === 'string' && body.black.trim()) ||
    headers.Black ||
    'Black';
  const whiteRating =
    parseOptionalRating(body.whiteRating) ?? parseOptionalRating(headers.WhiteElo);
  const blackRating =
    parseOptionalRating(body.blackRating) ?? parseOptionalRating(headers.BlackElo);
  const result =
    (typeof body.result === 'string' && body.result.trim()) ||
    headers.Result ||
    '*';
  const timeControl =
    (typeof body.timeControl === 'string' && body.timeControl.trim()) ||
    headers.TimeControl ||
    undefined;
  const playedAs: 'white' | 'black' =
    body.playedAs === 'black' ? 'black' : 'white';
  const source: RecordedGame['source'] =
    body.source === 'chess.com'
      ? 'chess.com'
      : body.source === 'pgn'
        ? 'pgn'
        : 'manual';
  const sourceUrl =
    typeof body.sourceUrl === 'string' && body.sourceUrl.trim()
      ? body.sourceUrl.trim()
      : undefined;

  chess.setHeader('White', white);
  chess.setHeader('Black', black);
  chess.setHeader('Result', result);
  if (whiteRating) chess.setHeader('WhiteElo', String(whiteRating));
  if (blackRating) chess.setHeader('BlackElo', String(blackRating));
  if (timeControl) chess.setHeader('TimeControl', timeControl);

  const nowIso = new Date().toISOString();
  const playedAt =
    typeof body.playedAt === 'string' && body.playedAt.trim()
      ? body.playedAt.trim()
      : nowIso;

  return {
    id: crypto.randomUUID().slice(0, 12),
    source,
    sourceUrl,
    white,
    black,
    whiteRating,
    blackRating,
    result,
    timeControl,
    playedAs,
    pgn: chess.pgn(),
    moveCount: Math.ceil(history.length / 2),
    playedAt,
    recordedAt: nowIso,
  };
}

function upsertGame(candidate: RecordedGame): { game: RecordedGame; inserted: boolean } {
  const games = loadGames();
  const candidateMoves = normalizeMovesKey(candidate.pgn);

  const existing = games.find((g) => {
    if (candidate.sourceUrl && g.sourceUrl && g.sourceUrl === candidate.sourceUrl) {
      return true;
    }
    return (
      g.white === candidate.white &&
      g.black === candidate.black &&
      g.result === candidate.result &&
      normalizeMovesKey(g.pgn) === candidateMoves
    );
  });

  if (existing) {
    return { game: existing, inserted: false };
  }

  const next = [candidate, ...games].slice(0, MAX_GAMES);
  persistGames(next);
  return { game: candidate, inserted: true };
}

function isPlaceholderPlayerName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    !lower ||
    lower === 'you' ||
    lower === 'opponent' ||
    lower === 'white' ||
    lower === 'black' ||
    lower.startsWith('guest')
  );
}

async function tryFetchOfficialChessComFallback(
  body: SaveGameBody,
): Promise<RecordedGame | null> {
  if (body.source !== 'chess.com') return null;

  const sourceUrl = typeof body.sourceUrl === 'string' ? body.sourceUrl : '';
  const idMatch = sourceUrl.match(/\/game\/(?:live|daily)\/(\d+)/i);
  const targetId = idMatch ? idMatch[1] : null;

  const rawCandidates = [body.white, body.black]
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => !isPlaceholderPlayerName(v) && /^[a-z0-9_-]{2,40}$/i.test(v));

  if (rawCandidates.length === 0) return null;

  const whiteLower = typeof body.white === 'string' ? body.white.trim().toLowerCase() : '';
  const blackLower = typeof body.black === 'string' ? body.black.trim().toLowerCase() : '';
  const headers = { 'User-Agent': 'ChessComms/1.0' };

  for (const user of rawCandidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const archivesRes = await fetch(
        `https://api.chess.com/pub/player/${encodeURIComponent(user.toLowerCase())}/games/archives`,
        { headers, signal: controller.signal },
      );
      if (!archivesRes.ok) continue;
      const archivesJson = (await archivesRes.json()) as { archives?: string[] };
      const archives = Array.isArray(archivesJson.archives) ? archivesJson.archives : [];
      if (archives.length === 0) continue;

      const latestRes = await fetch(archives[archives.length - 1], {
        headers,
        signal: controller.signal,
      });
      if (!latestRes.ok) continue;
      const latestJson = (await latestRes.json()) as {
        games?: Array<{
          url?: string;
          pgn?: string;
          time_control?: string;
          end_time?: number;
          white?: { username?: string; rating?: number };
          black?: { username?: string; rating?: number };
        }>;
      };
      const list = Array.isArray(latestJson.games) ? latestJson.games : [];

      let found = targetId
        ? list.find(
            (g) =>
              typeof g.url === 'string' && g.url.endsWith(`/${targetId}`) && Boolean(g.pgn),
          )
        : undefined;

      // Also support /play/online (no numeric game ID in URL) by matching recent end_time & players
      if (!found && list.length > 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        const reversed = [...list].reverse();
        found = reversed.find((g) => {
          if (!g.pgn || !g.end_time || nowSec - g.end_time > 900) return false;
          const gw = (g.white?.username ?? '').toLowerCase();
          const gb = (g.black?.username ?? '').toLowerCase();
          if (whiteLower && !isPlaceholderPlayerName(whiteLower) && blackLower && !isPlaceholderPlayerName(blackLower)) {
            return gw === whiteLower && gb === blackLower;
          }
          return true;
        });
      }

      if (found?.pgn) {
        const rebuilt = buildRecordedGame({
          ...body,
          pgn: found.pgn,
          white: found.white?.username ?? body.white,
          black: found.black?.username ?? body.black,
          whiteRating: found.white?.rating ?? body.whiteRating,
          blackRating: found.black?.rating ?? body.blackRating,
          timeControl: found.time_control ?? body.timeControl,
          sourceUrl: found.url ?? body.sourceUrl,
        });
        if (rebuilt) return rebuilt;
      }
    } catch {
      // ignore archive lookup failures and continue to next candidate
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export function gamesStorePlugin(): Plugin {
  const attachServer = (server: ViteDevServer | PreviewServer): void => {
    server.middlewares.use('/api/games', async (req, res, next) => {
      applyCors(res);
      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
      }

      const pathOnly = (req.url || '/').split('?')[0];

      try {
        if (req.method === 'GET' && (pathOnly === '/' || pathOnly === '')) {
          sendJson(res, 200, { games: loadGames() });
          return;
        }

        if (req.method === 'POST' && pathOnly === '/import-chesscom') {
          const body = await readJsonBody(req);
          const rawUser =
            typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
          if (!rawUser || !/^[a-z0-9_-]{2,40}$/i.test(rawUser)) {
            sendJson(res, 400, { error: 'Enter a valid Chess.com username' });
            return;
          }

          const headers = { 'User-Agent': 'ChessComms/1.0' };
          const archivesRes = await fetch(
            `https://api.chess.com/pub/player/${encodeURIComponent(rawUser)}/games/archives`,
            { headers },
          );
          if (!archivesRes.ok) {
            sendJson(res, 404, { error: `Chess.com user "${rawUser}" not found` });
            return;
          }
          const archivesJson = (await archivesRes.json()) as { archives?: string[] };
          const archives = Array.isArray(archivesJson.archives) ? archivesJson.archives : [];
          if (archives.length === 0) {
            sendJson(res, 200, { ok: true, importedCount: 0, games: loadGames() });
            return;
          }

          const latestArchiveUrl = archives[archives.length - 1];
          const monthRes = await fetch(latestArchiveUrl, { headers });
          if (!monthRes.ok) {
            sendJson(res, 502, { error: 'Failed to fetch Chess.com games archive' });
            return;
          }
          const monthJson = (await monthRes.json()) as {
            games?: Array<{
              url?: string;
              pgn?: string;
              rules?: string;
              time_control?: string;
              end_time?: number;
              white?: { username?: string; rating?: number; result?: string };
              black?: { username?: string; rating?: number; result?: string };
            }>;
          };

          const rawGames = (monthJson.games ?? [])
            .filter((g) => g.rules === 'chess' && typeof g.pgn === 'string' && g.pgn.trim())
            .slice(-10)
            .reverse();

          let importedCount = 0;
          for (const g of rawGames) {
            const wName = g.white?.username ?? 'White';
            const bName = g.black?.username ?? 'Black';
            const playedAs: 'white' | 'black' =
              bName.toLowerCase() === rawUser ? 'black' : 'white';
            const candidate = buildRecordedGame({
              pgn: g.pgn,
              white: wName,
              black: bName,
              whiteRating: g.white?.rating,
              blackRating: g.black?.rating,
              timeControl: g.time_control,
              playedAs,
              source: 'chess.com',
              sourceUrl: g.url,
              playedAt: g.end_time ? new Date(g.end_time * 1000).toISOString() : undefined,
            });
            if (candidate && upsertGame(candidate).inserted) {
              importedCount += 1;
            }
          }

          sendJson(res, 200, { ok: true, importedCount, games: loadGames() });
          return;
        }

        if (req.method === 'POST' && (pathOnly === '/' || pathOnly === '')) {
          const body = (await readJsonBody(req)) as SaveGameBody;
          let candidate = buildRecordedGame(body);
          if (!candidate || candidate.moveCount < 1) {
            const officialCandidate = await tryFetchOfficialChessComFallback(body);
            if (officialCandidate) {
              candidate = officialCandidate;
            }
          }
          if (!candidate) {
            const rawMovesSample = Array.isArray(body.moves)
              ? body.moves.slice(0, 8)
              : [];
            console.warn('[games-store] Rejected game save:', {
              source: body.source,
              sourceUrl: body.sourceUrl,
              white: body.white,
              black: body.black,
              pgnLen: typeof body.pgn === 'string' ? body.pgn.length : 0,
              movesCount: Array.isArray(body.moves) ? body.moves.length : 0,
              movesSample: rawMovesSample,
            });
            sendJson(res, 400, { error: 'Valid PGN or move list is required' });
            return;
          }

          const { game } = upsertGame(candidate);
          const host = req.headers.host || 'localhost:5173';
          const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
          const origin = `${proto}://${host}`;
          sendJson(res, 201, {
            ok: true,
            game,
            analysisUrl: `${origin}/?game=${encodeURIComponent(game.id)}`,
          });
          return;
        }

        const idMatch = pathOnly.match(/^\/([a-zA-Z0-9_-]+)$/);
        if (idMatch) {
          const targetId = idMatch[1];
          const games = loadGames();

          if (req.method === 'GET') {
            const found = games.find((g) => g.id === targetId);
            if (!found) {
              sendJson(res, 404, { error: 'Game not found' });
              return;
            }
            sendJson(res, 200, { game: found });
            return;
          }

          if (req.method === 'DELETE') {
            const nextList = games.filter((g) => g.id !== targetId);
            if (nextList.length === games.length) {
              sendJson(res, 404, { error: 'Game not found' });
              return;
            }
            persistGames(nextList);
            sendJson(res, 200, { ok: true });
            return;
          }
        }

        next();
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Games store error';
        sendJson(res, 400, { error: message });
      }
    });
  };

  return {
    name: 'games-store-server',
    configureServer(server: ViteDevServer) {
      attachServer(server);
    },
    configurePreviewServer(server: PreviewServer) {
      attachServer(server);
    },
  };
}
