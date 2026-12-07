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

interface AiCommentaryPayload {
  why: string;
  betterMove: string | null;
}

const MAX_CACHE_ENTRIES = 500;
const FLASH_TIMEOUT_MS = 15000;
const PRO_TIMEOUT_MS = 35000;
const responseCache = new Map<string, AiCommentaryPayload>();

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

function readJsonBody(req: IncomingMessage): Promise<CommentaryRequestBody> {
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
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as CommentaryRequestBody) : {});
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

function setCached(key: string, value: AiCommentaryPayload): void {
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest !== undefined) {
      responseCache.delete(oldest);
    }
  }
  responseCache.set(key, value);
}

const SYSTEM_PROMPT = `You are a concise, honest, friendly chess coach explaining a move analyzed by Stockfish.
Strict rules:
1. Stay 100% grounded in the provided FEN positions, rating, evaluations, and Stockfish lines. NEVER invent moves, captures, checks, or threats that are not in the position or Stockfish PV.
2. Do NOT exaggerate minor inaccuracies! If a move is "best", "excellent", or "good", briefly praise its chess purpose. If it is a small "inaccuracy" (like a slightly passive developing move), honestly say it's playable/solid and calmly explain the slight edge of Stockfish's idea rather than scaring the player with opponent routine moves.
3. For "mistake" or "blunder", clearly explain the concrete tactical or positional reason (e.g., center fork trick, pin, deflection, losing control of a key square, dropping a piece) using the actual Stockfish refutation line.
4. Keep "why" to 1-2 crisp sentences (max ~38 words) and "betterMove" to 1 short sentence (max ~24 words, or null if rating is "best").
5. Respond ONLY with a valid JSON object matching this exact format:
{"why": "1-2 sentence explanation of the move.", "betterMove": "1 sentence explaining the better move, or null if rating is best."}`;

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
        const body = await readJsonBody(req);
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

        const controller = new AbortController();
        const timeoutMs = model === 'deepseek-v4-pro' ? PRO_TIMEOUT_MS : FLASH_TIMEOUT_MS;
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        const upstreamBody =
          model === 'deepseek-v4-pro'
            ? {
                model: 'deepseek-v4-pro',
                thinking: { type: 'enabled' },
                reasoning_effort: 'low',
                max_tokens: 1500,
                response_format: { type: 'json_object' },
                messages: [
                  { role: 'system', content: SYSTEM_PROMPT },
                  { role: 'user', content: userPrompt },
                ],
              }
            : {
                model: 'deepseek-flash',
                thinking: { type: 'disabled' },
                temperature: 0.2,
                max_tokens: 240,
                response_format: { type: 'json_object' },
                messages: [
                  { role: 'system', content: SYSTEM_PROMPT },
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
            sendJson(res, 502, { error: 'AI commentary unavailable' });
            return;
          }

          const data = (await upstream.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const rawContent = data.choices?.[0]?.message?.content;
          if (typeof rawContent !== 'string' || !rawContent.trim()) {
            sendJson(res, 502, { error: 'AI commentary unavailable' });
            return;
          }

          const parsed = JSON.parse(rawContent) as {
            why?: unknown;
            betterMove?: unknown;
          };
          if (typeof parsed.why !== 'string' || !parsed.why.trim()) {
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

          setCached(cacheKey, result);
          sendJson(res, 200, result);
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'AI commentary error';
        console.warn(`[ai-commentary] ${msg}`);
        sendJson(res, 502, { error: 'AI commentary unavailable' });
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
