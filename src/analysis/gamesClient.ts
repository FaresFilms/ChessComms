import { Chess } from 'chess.js';
import type { PlyRecord } from '../types';
import { START_FEN } from './chessHelpers';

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

const LOCAL_STORAGE_KEY = 'lcc-recorded-games';

function readLocalMirror(): RecordedGame[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RecordedGame[]) : [];
  } catch {
    return [];
  }
}

function writeLocalMirror(games: RecordedGame[]): void {
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(games.slice(0, 50)));
  } catch {
    // ignore quota errors
  }
}

function mergeGames(serverGames: RecordedGame[], localGames: RecordedGame[]): RecordedGame[] {
  const seen = new Set<string>();
  const merged: RecordedGame[] = [];
  for (const g of [...serverGames, ...localGames]) {
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    merged.push(g);
  }
  merged.sort((a, b) => (b.recordedAt || b.playedAt).localeCompare(a.recordedAt || a.playedAt));
  return merged;
}

export async function fetchRecordedGames(): Promise<RecordedGame[]> {
  const local = readLocalMirror();
  try {
    const res = await fetch('/api/games', { cache: 'no-store' });
    if (!res.ok) return local;
    const data = (await res.json()) as { games?: RecordedGame[] };
    const serverGames = Array.isArray(data.games) ? data.games : [];
    const merged = mergeGames(serverGames, []);
    // Keep local mirror synced with server (preserve any local-only items if server just restarted)
    const combined = mergeGames(merged, local);
    writeLocalMirror(combined);
    return combined;
  } catch {
    return local;
  }
}

export async function saveRecordedGame(params: {
  pgn: string;
  white?: string;
  black?: string;
  result?: string;
  playedAs?: 'white' | 'black';
  source?: 'chess.com' | 'pgn' | 'manual';
}): Promise<{ ok: true; game: RecordedGame } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/games', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json()) as { ok?: boolean; game?: RecordedGame; error?: string };
    if (!res.ok || !data.game) {
      return { ok: false, error: data.error ?? 'Failed to save game' };
    }
    const existing = readLocalMirror();
    writeLocalMirror(mergeGames([data.game], existing));
    return { ok: true, game: data.game };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to save game',
    };
  }
}

export async function importChessComUsername(username: string): Promise<{
  ok: boolean;
  importedCount: number;
  games: RecordedGame[];
  error?: string;
}> {
  try {
    const res = await fetch('/api/games/import-chesscom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      importedCount?: number;
      games?: RecordedGame[];
      error?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        importedCount: 0,
        games: readLocalMirror(),
        error: data.error ?? 'Import failed',
      };
    }
    const games = Array.isArray(data.games) ? data.games : [];
    writeLocalMirror(games);
    return {
      ok: true,
      importedCount: data.importedCount ?? 0,
      games,
    };
  } catch (err) {
    return {
      ok: false,
      importedCount: 0,
      games: readLocalMirror(),
      error: err instanceof Error ? err.message : 'Import failed',
    };
  }
}

export async function deleteRecordedGame(id: string): Promise<void> {
  const local = readLocalMirror().filter((g) => g.id !== id);
  writeLocalMirror(local);
  try {
    await fetch(`/api/games/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch {
    // ignore network error
  }
}

export function parsePgnToPlies(pgn: string): {
  plies: PlyRecord[];
  headers: Record<string, string>;
} {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const headers = chess.getHeaders();
  const history = chess.history({ verbose: true });

  const replay = new Chess();
  const plies: PlyRecord[] = [{ ply: 0, fen: START_FEN, uci: null, san: null }];
  history.forEach((m, idx) => {
    replay.move(m);
    plies.push({
      ply: idx + 1,
      fen: replay.fen(),
      uci: `${m.from}${m.to}${m.promotion ?? ''}`,
      san: m.san,
    });
  });

  return { plies, headers };
}

export function formatRelativeDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
