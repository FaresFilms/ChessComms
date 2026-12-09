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

function buildRecordedGame(body: SaveGameBody): RecordedGame | null {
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

  if (!loadedFromPgn && rawMoves.length > 0) {
    chess.reset();
    for (const token of rawMoves) {
      try {
        const clean = token.trim().replace(/[!?]+$/, '');
        const moved = chess.move(clean);
        if (!moved) break;
      } catch {
        break;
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
          const candidate = buildRecordedGame(body);
          if (!candidate) {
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
