import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

type AiCoachModel = 'deepseek-flash' | 'deepseek-v4-pro';

interface CommentaryRequestBody {
  model?: string;
  mover?: string;
  moveNumber?: number;
  san?: string;
  playedUci?: string;
  rating?: string;
  winLoss?: number;
  evalBeforeText?: string;
  evalAfterText?: string;
  beforeFen?: string;
  afterFen?: string;
  betterLineSan?: string | null;
  refutationLineSan?: string | null;
}

interface HintRequestBody {
  model?: string;
  fen?: string;
  sideToMove?: string;
  bestMoveSan?: string;
  bestLineSan?: string | null;
  evalText?: string;
}

interface AiCommentaryPayload {
  why: string;
  betterMove: string | null;
}

interface AiHintPayload {
  hint: string;
}

const MAX_CACHE_ENTRIES = 500;
const FLASH_TIMEOUT_MS = 15000;
const PRO_TIMEOUT_MS = 35000;
const responseCache = new Map<string, AiCommentaryPayload>();
const hintCache = new Map<string, AiHintPayload>();

function resolveModel(raw: unknown): AiCoachModel {
  return raw === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : 'deepseek-flash';
}

function getDeepSeekApiKey(): string | null {
  const fromEnv = process.env.DEEPSEEK_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  const envLocalPath = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(envLocalPath)) return null;

  try {
    const content = fs.readFileSync(envLocalPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('DEEPSEEK_API_KEY=')) {
        const val = line
          .slice('DEEPSEEK_API_KEY='.length)
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (val) return val;
      }
    }
  } catch {
    // ignore local env read errors
  }

  return null;
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 32 * 1024) {
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({} as T);
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as T) : ({} as T));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function setBoundedCache<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

async function callDeepSeekJson(params: {
  apiKey: string;
  model: AiCoachModel;
  systemPrompt: string;
  userPrompt: string;
  flashMaxTokens: number;
  proMaxTokens: number;
  temperature: number;
}): Promise<Record<string, unknown> | null> {
  const { apiKey, model, systemPrompt, userPrompt, flashMaxTokens, proMaxTokens, temperature } =
    params;

  const controller = new AbortController();
  const timeoutMs = model === 'deepseek-v4-pro' ? PRO_TIMEOUT_MS : FLASH_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const upstreamBody =
    model === 'deepseek-v4-pro'
      ? {
          model: 'deepseek-v4-pro',
          thinking: { type: 'enabled' },
          reasoning_effort: 'low',
          max_tokens: proMaxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }
      : {
          model: 'deepseek-flash',
          thinking: { type: 'disabled' },
          temperature,
          max_tokens: flashMaxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        };

  try {
    const upstream = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(upstreamBody),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      console.warn(`[ai-commentary] DeepSeek upstream HTTP ${upstream.status}`);
      return null;
    }

    const data = (await upstream.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      return null;
    }

    return JSON.parse(rawContent) as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

const SYSTEM_PROMPT = `You are a thorough, honest, insightful chess coach explaining a move analyzed by Stockfish.
Strict rules:
1. Stay 100% grounded in the provided FEN positions, rating, evaluations, and Stockfish lines. NEVER invent moves, captures, checks, or threats that are not actually present in the position or Stockfish PV.
2. Give rich, educational explanations for EVERY move (2-4 clear sentences, ~60-95 words in "why") covering the real chess concepts at play: piece activity, center control, king safety, pawn structure, tempo, pins, forks, deflections, or prophylaxis.
3. Explicitly include an "as opposed to..." comparison in EVERY explanation:
   - For "inaccuracy", "mistake", or "blunder": explain what the played move concedes, blocks, or exposes AS OPPOSED TO Stockfish's recommended continuation, walking through the concrete 2-3 move tactical or positional consequence in plain English. Still be honest and proportional—if it's a minor inaccuracy, acknowledge the move is playable while explaining the subtle edge Stockfish's idea gets.
   - For "best", "excellent", or "good": explain *why* this move accomplishes something concrete (squares controlled, pieces activated, threats prevented, tempo gained) AS OPPOSED TO passive/natural alternatives or traps—and if "excellent"/"good", briefly contrast it with Stockfish's #1 line if provided.
4. For "betterMove": write 1-2 clear sentences (~25-50 words) explaining step-by-step why Stockfish's top line works and what it achieves as opposed to the move played (or null if rating is "best").
5. Respond ONLY with a valid JSON object matching this exact format:
{"why": "2-4 sentence explanation with an 'as opposed to...' comparison.", "betterMove": "1-2 sentence explanation of the better line, or null if rating is best."}`;

const HINT_SYSTEM_PROMPT = `You are a Socratic chess coach giving the player a subtle nudge BEFORE they move.
Strict rules:
1. Study the provided FEN and Stockfish's best move/line to understand the real reason behind the move (e.g., an endangered/hanging piece, an undefended enemy target, a tactic like a fork/pin/skewer, king safety, piece activation, or central control).
2. NEVER reveal the exact move, destination square, or algebraic notation (do NOT write squares like e4, d5, c6, or moves like Nf3, O-O, Qxd5, etc.).
3. Give a short, helpful 1-2 sentence nudge (~10-28 words) that points the player's attention in the right direction or asks a guiding question, such as:
   - "Your knight is in danger—check what's attacking it and whether it's defended."
   - "One of your opponent's pieces is unprotected. Look for a way to attack or win it."
   - "Where should your queen go so she stays safe while eyeing the center?"
   - "Your king is still in the center—think about king safety and getting your rook into the game."
4. Stay 100% grounded in the real position—never invent threats that don't exist.
5. Respond ONLY with a valid JSON object matching this exact format:
{"hint": "1-2 sentence Socratic coaching nudge without naming any move or square."}`;

export function aiCommentaryPlugin(): Plugin {
  const attachServer = (server: ViteDevServer | PreviewServer): void => {
    server.middlewares.use('/api/commentary', async (req, res, next) => {
      const pathOnly = (req.url || '/').split('?')[0];
      if (req.method !== 'POST' || (pathOnly !== '/' && pathOnly !== '')) {
        next();
        return;
      }

      const apiKey = getDeepSeekApiKey();
      if (!apiKey) {
        sendJson(res, 503, { error: 'DEEPSEEK_API_KEY not configured' });
        return;
      }

      try {
        const body = await readJsonBody<CommentaryRequestBody>(req);
        const beforeFen = typeof body.beforeFen === 'string' ? body.beforeFen.trim() : '';
        const afterFen = typeof body.afterFen === 'string' ? body.afterFen.trim() : '';
        const playedUci = typeof body.playedUci === 'string' ? body.playedUci.trim() : '';
        const san = typeof body.san === 'string' ? body.san.trim() : '';
        const rating = typeof body.rating === 'string' ? body.rating.trim() : '';

        if (!beforeFen || !afterFen || !playedUci || !san || !rating) {
          sendJson(res, 400, { error: 'Missing required commentary fields' });
          return;
        }

        const model = resolveModel(body.model);
        const betterLineSan =
          typeof body.betterLineSan === 'string' ? body.betterLineSan.trim() : null;
        const refutationLineSan =
          typeof body.refutationLineSan === 'string' ? body.refutationLineSan.trim() : null;

        const cacheKey = `${model}|${beforeFen}|${playedUci}|${rating}|${betterLineSan ?? ''}|${refutationLineSan ?? ''}`;
        const cached = responseCache.get(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const moverLabel = body.mover === 'black' ? 'Black' : 'White';
        const moveTag = `${body.moveNumber ?? '?'}${body.mover === 'black' ? '...' : '.'} ${san}`;
        const winLossStr =
          typeof body.winLoss === 'number' ? `${body.winLoss.toFixed(1)}%` : 'unknown';

        const userPrompt = [
          `Side: ${moverLabel}`,
          `Played move: ${moveTag} (${playedUci})`,
          `Engine rating: ${rating} (win% loss: ${winLossStr})`,
          `Eval swing (White perspective): ${body.evalBeforeText ?? '?'} -> ${body.evalAfterText ?? '?'}`,
          `FEN before move: ${beforeFen}`,
          `FEN after move: ${afterFen}`,
          betterLineSan ? `Stockfish best line before move: ${betterLineSan}` : null,
          refutationLineSan ? `Stockfish best continuation after move: ${refutationLineSan}` : null,
        ]
          .filter(Boolean)
          .join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 550,
          proMaxTokens: 2200,
          temperature: 0.25,
        });

        if (!parsed || typeof parsed.why !== 'string' || !parsed.why.trim()) {
          sendJson(res, 502, { error: 'AI commentary unavailable' });
          return;
        }

        const result: AiCommentaryPayload = {
          why: parsed.why.trim(),
          betterMove:
            rating === 'best'
              ? null
              : typeof parsed.betterMove === 'string' && parsed.betterMove.trim()
                ? parsed.betterMove.trim()
                : null,
        };

        setBoundedCache(responseCache, cacheKey, result);
        sendJson(res, 200, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'AI commentary error';
        console.warn(`[ai-commentary] ${msg}`);
        sendJson(res, 502, { error: 'AI commentary unavailable' });
      }
    });

    server.middlewares.use('/api/hint', async (req, res, next) => {
      const pathOnly = (req.url || '/').split('?')[0];
      if (req.method !== 'POST' || (pathOnly !== '/' && pathOnly !== '')) {
        next();
        return;
      }

      const apiKey = getDeepSeekApiKey();
      if (!apiKey) {
        sendJson(res, 503, { error: 'DEEPSEEK_API_KEY not configured' });
        return;
      }

      try {
        const body = await readJsonBody<HintRequestBody>(req);
        const fen = typeof body.fen === 'string' ? body.fen.trim() : '';
        const bestMoveSan =
          typeof body.bestMoveSan === 'string' ? body.bestMoveSan.trim() : '';

        if (!fen || !bestMoveSan) {
          sendJson(res, 400, { error: 'Missing required hint fields' });
          return;
        }

        const model = resolveModel(body.model);
        const sideLabel = body.sideToMove === 'black' ? 'Black' : 'White';
        const bestLineSan =
          typeof body.bestLineSan === 'string' ? body.bestLineSan.trim() : null;
        const cacheKey = `hint|${model}|${fen}|${bestMoveSan}`;
        const cached = hintCache.get(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const userPrompt = [
          `Player to move: ${sideLabel}`,
          `FEN: ${fen}`,
          body.evalText ? `Current eval (White perspective): ${body.evalText}` : null,
          `Stockfish best move (DO NOT REVEAL THIS): ${bestMoveSan}`,
          bestLineSan ? `Stockfish continuation (DO NOT REVEAL MOVES/SQUARES): ${bestLineSan}` : null,
        ]
          .filter(Boolean)
          .join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: HINT_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 140,
          proMaxTokens: 1200,
          temperature: 0.3,
        });

        if (!parsed || typeof parsed.hint !== 'string' || !parsed.hint.trim()) {
          sendJson(res, 502, { error: 'AI hint unavailable' });
          return;
        }

        const result: AiHintPayload = { hint: parsed.hint.trim() };
        setBoundedCache(hintCache, cacheKey, result);
        sendJson(res, 200, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'AI hint error';
        console.warn(`[ai-hint] ${msg}`);
        sendJson(res, 502, { error: 'AI hint unavailable' });
      }
    });
  };

  return {
    name: 'ai-commentary-server',
    configureServer(server: ViteDevServer) {
      attachServer(server);
    },
    configurePreviewServer(server: PreviewServer) {
      attachServer(server);
    },
  };
}
