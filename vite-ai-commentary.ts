import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Chess, type Color, type Square } from 'chess.js';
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
const FLASH_TIMEOUT_MS = 25000;
const PRO_TIMEOUT_MS = 40000;
const responseCache = new Map<string, AiCommentaryPayload>();
const hintCache = new Map<string, AiHintPayload>();

const PIECE_NAMES: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

function computeMaterialTotals(chess: Chess): { white: number; black: number } {
  let white = 0;
  let black = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      const val = PIECE_VALUES[sq.type] ?? 0;
      if (sq.color === 'w') white += val;
      else black += val;
    }
  }
  return { white, black };
}

function formatPieceList(chess: Chess, color: Color): string {
  const order = ['k', 'q', 'r', 'b', 'n', 'p'];
  const groups: Record<string, string[]> = { k: [], q: [], r: [], b: [], n: [], p: [] };
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== color) continue;
      groups[sq.type].push(sq.square);
    }
  }
  const parts: string[] = [];
  for (const t of order) {
    if (groups[t].length === 0) continue;
    const label = PIECE_NAMES[t];
    parts.push(`${label}${groups[t].length > 1 ? 's' : ''} on ${groups[t].join(', ')}`);
  }
  return parts.join('; ');
}

function describeSquareList(chess: Chess, squares: Square[]): string {
  return squares
    .map((sq) => {
      const piece = chess.get(sq);
      return piece ? `${PIECE_NAMES[piece.type]}@${sq}` : sq;
    })
    .join(', ');
}

function describeBoardPieces(fen: string): string {
  try {
    const chess = new Chess(fen);
    const mat = computeMaterialTotals(chess);
    const diff = mat.white - mat.black;
    const balance =
      diff === 0
        ? 'equal'
        : diff > 0
          ? `White +${diff}`
          : `Black +${Math.abs(diff)}`;

    const exposed: string[] = [];
    for (const row of chess.board()) {
      for (const sq of row) {
        if (!sq || sq.type === 'p' || sq.type === 'k') continue;
        const oppColor: Color = sq.color === 'w' ? 'b' : 'w';
        const attackers = chess.attackers(sq.square, oppColor);
        if (attackers.length > 0) {
          const defenders = chess.attackers(sq.square, sq.color);
          const owner = sq.color === 'w' ? 'White' : 'Black';
          exposed.push(
            `${owner} ${PIECE_NAMES[sq.type]}@${sq.square} (attacked by ${describeSquareList(chess, attackers)}; ${defenders.length > 0 ? `defended by ${describeSquareList(chess, defenders)}` : 'UNDEFENDED'})`,
          );
        }
      }
    }

    const lines = [
      `White pieces: ${formatPieceList(chess, 'w')}`,
      `Black pieces: ${formatPieceList(chess, 'b')}`,
      `Material: White ${mat.white} vs Black ${mat.black} (${balance})`,
    ];
    if (exposed.length > 0) {
      lines.push(`Attacked non-pawn pieces: ${exposed.join(' | ')}`);
    }
    if (chess.inCheck()) {
      lines.push(`${chess.turn() === 'w' ? 'White' : 'Black'} king is IN CHECK.`);
    }
    return lines.join('\n');
  } catch {
    return 'Board state unavailable.';
  }
}

function describeMoveFact(beforeFen: string, playedUci: string): string {
  try {
    const chess = new Chess(beforeFen);
    const matBefore = computeMaterialTotals(chess);
    const move = chess.move({
      from: playedUci.slice(0, 2),
      to: playedUci.slice(2, 4),
      promotion: playedUci.length > 4 ? playedUci[4] : undefined,
    });
    if (!move) return 'Move details unavailable.';

    const moverSide = move.color === 'w' ? 'White' : 'Black';
    const oppSide = move.color === 'w' ? 'Black' : 'White';
    const oppColor: Color = move.color === 'w' ? 'b' : 'w';
    const pieceName = PIECE_NAMES[move.piece] ?? 'piece';

    const details: string[] = [
      `${moverSide} moved ${pieceName} from ${move.from} to ${move.to} (${move.san})`,
    ];
    if (move.captured) {
      const capName = PIECE_NAMES[move.captured] ?? 'piece';
      details.push(`captured ${oppSide} ${capName} on ${move.to}`);
    } else {
      details.push('non-capture move');
    }
    if (move.flags.includes('k')) details.push('castled kingside');
    if (move.flags.includes('q')) details.push('castled queenside');
    if (move.flags.includes('e')) details.push('en passant capture');
    if (move.promotion) details.push(`promoted to ${PIECE_NAMES[move.promotion]}`);
    if (chess.isCheckmate()) details.push('delivered CHECKMATE');
    else if (chess.inCheck()) details.push('gave CHECK');

    const matAfter = computeMaterialTotals(chess);
    const diffAfter = matAfter.white - matAfter.black;
    const balAfter =
      diffAfter === 0
        ? 'equal'
        : diffAfter > 0
          ? `White +${diffAfter}`
          : `Black +${Math.abs(diffAfter)}`;

    const attackersOnTo = chess.attackers(move.to as Square, oppColor);
    const defendersOnTo = chess.attackers(move.to as Square, move.color);

    const lines = [
      `Move event: ${details.join('; ')}.`,
      `Material after move: White ${matAfter.white} vs Black ${matAfter.black} (${balAfter}; was White ${matBefore.white} vs Black ${matBefore.black}).`,
      `Destination ${move.to} status: ${
        attackersOnTo.length > 0
          ? `attacked by ${describeSquareList(chess, attackersOnTo)}`
          : 'not attacked'
      }; ${
        defendersOnTo.length > 0
          ? `defended by ${describeSquareList(chess, defendersOnTo)}`
          : 'UNDEFENDED'
      }.`,
    ];
    return lines.join('\n');
  } catch {
    return 'Move details unavailable.';
  }
}

function annotateSanLine(startFen: string, sanLine: string | null): string | null {
  if (!sanLine || !sanLine.trim()) return null;
  try {
    const chess = new Chess(startFen);
    const matStart = computeMaterialTotals(chess);
    const tokens = sanLine.trim().split(/\s+/);
    const steps: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const move = chess.move(tok);
      if (!move) break;
      const mover = move.color === 'w' ? 'White' : 'Black';
      const opp = move.color === 'w' ? 'Black' : 'White';
      const pieceName = PIECE_NAMES[move.piece] ?? 'piece';
      let desc = `${i + 1}. ${move.san} (${mover} ${pieceName} ${move.from}->${move.to}`;
      if (move.captured) {
        desc += ` captures ${opp} ${PIECE_NAMES[move.captured]}@${move.to}`;
      }
      if (chess.isCheckmate()) desc += ', checkmate';
      else if (chess.inCheck()) desc += ', check';
      desc += ')';
      steps.push(desc);
    }

    if (steps.length === 0) return null;
    const matEnd = computeMaterialTotals(chess);
    const diffEnd = matEnd.white - matEnd.black;
    const balEnd =
      diffEnd === 0
        ? 'equal'
        : diffEnd > 0
          ? `White +${diffEnd}`
          : `Black +${Math.abs(diffEnd)}`;

    return `${steps.join(' -> ')}\n  End-of-line material: White ${matEnd.white} vs Black ${matEnd.black} (${balEnd}; started ${matStart.white} vs ${matStart.black})`;
  } catch {
    return sanLine;
  }
}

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
}): Promise<Record<string, unknown> | null> {
  const { apiKey, model, systemPrompt, userPrompt, flashMaxTokens, proMaxTokens } = params;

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
          thinking: { type: 'enabled' },
          reasoning_effort: 'low',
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
Strict accuracy & grounding rules (CRITICAL):
1. Treat the VERIFIED BOARD FACT SHEET as absolute truth. NEVER mention a piece on a square where it does not exist in the Fact Sheet (e.g., do not say "c8-rook" if the rooks are on a8 and d8).
2. NEVER mislabel material trades! Look at the exact captured pieces and end-of-line material in the Fact Sheet:
   - A knight-for-bishop or bishop-for-knight trade is an EQUAL MINOR PIECE TRADE (not an exchange sacrifice, not a piece sacrifice).
   - An "exchange sacrifice" ONLY means giving up a rook (5) for a knight/bishop (3).
   - Only call something a "sacrifice" if end-of-line material actually drops by >=1 point.
3. NEVER invent pins, open files, or threats that contradict the Fact Sheet. Only cite moves present in the Stockfish lines or verifiable from the listed piece squares.
4. Give rich, educational explanations for EVERY move (2-4 clear sentences, ~60-95 words in "why") covering the real chess concepts at play: piece activity, center control, king safety, pawn structure, tempo, tactics, or prophylaxis.
5. Explicitly include an "as opposed to..." comparison in EVERY explanation:
   - For "inaccuracy", "mistake", or "blunder": explain what the played move concedes, blocks, or exposes AS OPPOSED TO Stockfish's recommended continuation, walking through the concrete sequence in plain English. Be proportional—if it's a minor inaccuracy, acknowledge it is playable while explaining the subtle edge Stockfish's idea gets.
   - For "best", "excellent", or "good": explain why this move works well AS OPPOSED TO passive/natural alternatives or traps—and if "excellent"/"good", briefly contrast it with Stockfish's #1 line if provided.
6. For "betterMove": write 1-2 clear sentences (~25-50 words) explaining step-by-step why Stockfish's top line works as opposed to the move played (or null if rating is "best").
7. Respond ONLY with a valid JSON object matching this exact format:
{"why": "2-4 sentence grounded explanation with an 'as opposed to...' comparison.", "betterMove": "1-2 sentence grounded explanation of the better line, or null if rating is best."}`;

const HINT_SYSTEM_PROMPT = `You are a Socratic chess coach giving the player a subtle nudge BEFORE they move.
Strict rules:
1. Study the VERIFIED BOARD FACT SHEET and Stockfish's annotated best line to identify the real reason behind the best move (e.g., an endangered/UNDEFENDED piece listed in the Fact Sheet, an undefended enemy target, a tactic like a fork/pin/skewer, king safety, piece activation, or central control).
2. NEVER mention any piece on a square where it does not exist in the Fact Sheet, and NEVER invent threats that aren't real.
3. NEVER reveal the exact move, destination square, or algebraic notation (do NOT write squares like e4, d5, c6, or moves like Nf3, O-O, Qxd5, etc.).
4. Give a short, helpful 1-2 sentence nudge (~10-28 words) that points the player's attention in the right direction or asks a guiding question, such as:
   - "Your knight is in danger—check what's attacking it and whether it's defended."
   - "One of your opponent's pieces is unprotected. Look for a way to attack or win it."
   - "Where should your queen go so she stays safe while eyeing the center?"
   - "Your king is still in the center—think about king safety and getting your rook into the game."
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

        const cacheKey = `v3|${model}|${beforeFen}|${playedUci}|${rating}|${betterLineSan ?? ''}|${refutationLineSan ?? ''}`;
        const cached = responseCache.get(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const moverLabel = body.mover === 'black' ? 'Black' : 'White';
        const moveTag = `${body.moveNumber ?? '?'}${body.mover === 'black' ? '...' : '.'} ${san}`;
        const winLossStr =
          typeof body.winLoss === 'number' ? `${body.winLoss.toFixed(1)}%` : 'unknown';

        const moveFact = describeMoveFact(beforeFen, playedUci);
        const afterBoardFact = describeBoardPieces(afterFen);
        const annotatedBetter = annotateSanLine(beforeFen, betterLineSan);
        const annotatedRefutation = annotateSanLine(afterFen, refutationLineSan);

        const userPrompt = [
          `Side: ${moverLabel}`,
          `Played move: ${moveTag} (${playedUci})`,
          `Engine rating: ${rating} (win% loss: ${winLossStr})`,
          `Eval swing (White perspective): ${body.evalBeforeText ?? '?'} -> ${body.evalAfterText ?? '?'}`,
          '',
          '=== VERIFIED BOARD FACT SHEET ===',
          moveFact,
          '',
          'Position AFTER played move:',
          afterBoardFact,
          annotatedBetter ? `\nStockfish best line BEFORE move (annotated):\n${annotatedBetter}` : null,
          annotatedRefutation
            ? `\nStockfish best continuation AFTER move (annotated):\n${annotatedRefutation}`
            : null,
        ]
          .filter((item) => item !== null)
          .join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 1400,
          proMaxTokens: 2400,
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
        const cacheKey = `v3|hint|${model}|${fen}|${bestMoveSan}`;
        const cached = hintCache.get(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const boardFact = describeBoardPieces(fen);
        const annotatedLine = annotateSanLine(fen, bestLineSan ?? bestMoveSan);

        const userPrompt = [
          `Player to move: ${sideLabel}`,
          body.evalText ? `Current eval (White perspective): ${body.evalText}` : null,
          '',
          '=== VERIFIED BOARD FACT SHEET ===',
          boardFact,
          `Stockfish best move (DO NOT REVEAL THIS): ${bestMoveSan}`,
          annotatedLine
            ? `Stockfish continuation (DO NOT REVEAL MOVES/SQUARES):\n${annotatedLine}`
            : null,
        ]
          .filter((item) => item !== null)
          .join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: HINT_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 1600,
          proMaxTokens: 3000,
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
