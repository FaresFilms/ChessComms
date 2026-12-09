import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Chess, type Color, type Square } from 'chess.js';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { findLessonById, formatLessonsForPrompt } from './src/analysis/coachLessons.ts';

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
  lesson: {
    id: string;
    number: number;
    title: string;
    sourceTitle: string;
    sourceUrl: string;
  } | null;
}

interface GameReviewKeyMoment {
  moveNumber: number;
  mover: 'white' | 'black';
  san: string;
  rating: string;
  evalBefore: string;
  evalAfter: string;
  betterLineSan?: string | null;
  refutationLineSan?: string | null;
}

interface GameReviewRequestBody {
  model?: string;
  gameId?: string;
  white?: string;
  black?: string;
  result?: string;
  playedAs?: string;
  whiteAccuracy?: number | null;
  blackAccuracy?: number | null;
  keyMoments?: GameReviewKeyMoment[];
}

interface GameReviewPayload {
  summary: string;
  turningPoints: string[];
  lessonsApplied: Array<{
    id: string;
    number: number;
    title: string;
    sourceUrl: string;
    takeaway: string;
  }>;
}

interface AiHintPayload {
  hint: string;
}

const MAX_CACHE_ENTRIES = 500;
const FLASH_TIMEOUT_MS = 25000;
const PRO_TIMEOUT_MS = 45000;
const responseCache = new Map<string, AiCommentaryPayload>();
const reviewCache = new Map<string, GameReviewPayload>();
const hintCache = new Map<string, AiHintPayload>();

const PIECE_NAMES: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const NAME_TO_CHAR: Record<string, string> = {
  pawn: 'p',
  knight: 'n',
  bishop: 'b',
  rook: 'r',
  queen: 'q',
  king: 'k',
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

    // Compute exact enemy pieces attacked and friendly pieces defended by the moved piece
    const directAttacks: string[] = [];
    const directDefenses: string[] = [];
    for (const row of chess.board()) {
      for (const sq of row) {
        if (!sq || sq.square === move.to) continue;
        const rayAttackers = chess.attackers(sq.square, move.color);
        if (!rayAttackers.includes(move.to as Square)) continue;
        const owner = sq.color === 'w' ? 'White' : 'Black';
        const targetLabel = `${owner} ${PIECE_NAMES[sq.type]}@${sq.square}`;
        if (sq.color !== move.color) {
          directAttacks.push(targetLabel);
        } else {
          directDefenses.push(targetLabel);
        }
      }
    }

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
      `Moved piece (${pieceName}@${move.to}) directly attacks enemy pieces: ${
        directAttacks.length > 0 ? directAttacks.join(', ') : 'none'
      }.`,
      `Moved piece (${pieceName}@${move.to}) directly defends friendly pieces: ${
        directDefenses.length > 0 ? directDefenses.join(', ') : 'none'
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
      const moveNum = chess.moveNumber();
      const turn = chess.turn();
      const move = chess.move(tok);
      if (!move) break;
      const mover = move.color === 'w' ? 'White' : 'Black';
      const opp = move.color === 'w' ? 'Black' : 'White';
      const pieceName = PIECE_NAMES[move.piece] ?? 'piece';
      const prefix = turn === 'w' ? `${moveNum}.` : `${moveNum}...`;
      let desc = `${prefix} ${move.san} (${mover} ${pieceName} ${move.from}->${move.to}`;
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

function buildPvBoards(startFen: string, sanLine: string | null): Chess[] {
  const boards: Chess[] = [];
  if (!sanLine || !sanLine.trim()) return boards;
  try {
    const chess = new Chess(startFen);
    const tokens = sanLine.trim().split(/\s+/).slice(0, 4);
    for (const tok of tokens) {
      const m = chess.move(tok);
      if (!m) break;
      boards.push(new Chess(chess.fen()));
    }
  } catch {
    // ignore invalid PV
  }
  return boards;
}

function findHallucinations(
  text: string,
  beforeFen: string,
  afterFen: string,
  betterLineSan: string | null,
  refutationLineSan: string | null,
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  let beforeChess: Chess;
  let afterChess: Chess;
  try {
    beforeChess = new Chess(beforeFen);
    afterChess = new Chess(afterFen);
  } catch {
    return errors;
  }

  const boards: Chess[] = [
    beforeChess,
    afterChess,
    ...buildPvBoards(beforeFen, betterLineSan),
    ...buildPvBoards(afterFen, refutationLineSan),
  ];

  const checkClaim = (rawMatch: string, sqRaw: string, pieceRaw: string): void => {
    const sq = sqRaw.toLowerCase() as Square;
    const pieceName = pieceRaw.toLowerCase();
    const pieceChar = NAME_TO_CHAR[pieceName];
    if (!pieceChar) return;

    const exists = boards.some((b) => b.get(sq)?.type === pieceChar);
    if (exists) return;

    const key = `${sq}:${pieceChar}`;
    if (seen.has(key)) return;
    seen.add(key);

    const actualAfter = afterChess.get(sq);
    const actualDesc = actualAfter
      ? `a ${actualAfter.color === 'w' ? 'White' : 'Black'} ${PIECE_NAMES[actualAfter.type]}`
      : 'EMPTY';
    errors.push(
      `You wrote "${rawMatch}", but square ${sq} is ${actualDesc} (there is NO ${pieceName} on ${sq}).`,
    );
  };

  const patternA = /\b([a-h][1-8])[- ]+(pawn|knight|bishop|rook|queen|king)s?\b/gi;
  const patternB = /\b(pawn|knight|bishop|rook|queen|king)\s+(?:on|at)\s+([a-h][1-8])\b/gi;

  for (const m of text.matchAll(patternA)) {
    checkClaim(m[0], m[1], m[2]);
  }
  for (const m of text.matchAll(patternB)) {
    checkClaim(m[0], m[2], m[1]);
  }

  return errors;
}

function parseJsonPayload(rawContent: string): Record<string, unknown> | null {
  const trimmed = rawContent.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as Record<string, unknown>;
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(unfenced.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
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
  thinking?: boolean;
}): Promise<Record<string, unknown> | null> {
  const {
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    flashMaxTokens,
    proMaxTokens,
    thinking = true,
  } = params;

  const invokeOnce = async (
    targetModel: AiCoachModel,
    useThinking: boolean,
  ): Promise<Record<string, unknown> | null> => {
    const controller = new AbortController();
    const timeoutMs = targetModel === 'deepseek-v4-pro' ? PRO_TIMEOUT_MS : FLASH_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const upstreamBody = useThinking
      ? {
          model: targetModel,
          thinking: { type: 'enabled' },
          reasoning_effort: 'low',
          max_tokens: targetModel === 'deepseek-v4-pro' ? proMaxTokens : flashMaxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }
      : {
          model: targetModel,
          thinking: { type: 'disabled' },
          temperature: 0.25,
          max_tokens: Math.max(600, Math.min(flashMaxTokens, 1200)),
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
        console.warn(`[ai-commentary] DeepSeek (${targetModel}) HTTP ${upstream.status}`);
        return null;
      }

      const data = (await upstream.json()) as {
        choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      };
      const rawContent = data.choices?.[0]?.message?.content;
      if (typeof rawContent !== 'string' || !rawContent.trim()) {
        console.warn(
          `[ai-commentary] DeepSeek (${targetModel}) empty content (finish=${data.choices?.[0]?.finish_reason ?? 'unknown'}, thinking=${useThinking})`,
        );
        return null;
      }

      return parseJsonPayload(rawContent);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'request error';
      console.warn(`[ai-commentary] DeepSeek (${targetModel}) failed: ${msg}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const primary = await invokeOnce(model, thinking);
  if (primary) return primary;

  if (model === 'deepseek-v4-pro') {
    console.warn('[ai-commentary] Falling back to deepseek-flash (non-thinking) after deepseek-v4-pro failure');
    return invokeOnce('deepseek-flash', false);
  }
  if (thinking) {
    console.warn('[ai-commentary] Retrying deepseek-flash with thinking disabled after empty/failed response');
    return invokeOnce('deepseek-flash', false);
  }
  return null;
}

const SYSTEM_PROMPT = `You are a thorough, honest, insightful chess coach explaining a move analyzed by Stockfish.
Strict accuracy & grounding rules (CRITICAL):
1. Treat the VERIFIED BOARD FACT SHEET as absolute truth. NEVER mention a piece on a square where it does not exist in the Fact Sheet (e.g., do not say "f7 pawn" if f7 is empty, or "c8-rook" if rooks are on a8 and d8).
2. Rely on the "directly attacks" and "directly defends" lines—do NOT guess what a moved piece attacks from memory or clichés.
3. NEVER mislabel material trades! Look at the exact captured pieces and end-of-line material in the Fact Sheet:
   - A knight-for-bishop or bishop-for-knight trade is an EQUAL MINOR PIECE TRADE (not an exchange sacrifice, not a piece sacrifice).
   - An "exchange sacrifice" ONLY means giving up a rook (5) for a knight/bishop (3).
   - Only call something a "sacrifice" if end-of-line material actually drops by >=1 point.
4. Keep "why" to 2-3 tight, high-signal sentences (no filler or clichés) covering the real chess concepts at play (piece activity, center control, king safety, tempo, tactics, or prophylaxis).
5. Explicitly include an "as opposed to..." comparison in EVERY explanation:
   - For "inaccuracy", "mistake", or "blunder": explain what the played move concedes, blocks, or exposes AS OPPOSED TO Stockfish's recommended continuation, walking through the concrete sequence in plain English. Be proportional—if it's a minor inaccuracy, acknowledge it is playable while explaining the subtle edge Stockfish's idea gets.
   - For "best", "excellent", or "good": explain why this move works well AS OPPOSED TO passive/natural alternatives or traps—and if "excellent"/"good", briefly contrast it with Stockfish's #1 line if provided.
6. For "betterMove": write 1-2 clear sentences explaining step-by-step why Stockfish's top line works as opposed to the move played (or null if rating is "best").
7. Lesson Recall: You are given a list of Core Chess Coach Lessons (each with an [id]). If one of those lessons genuinely and clearly applies to this move (either executed well or violated), set "lessonId" to that exact id and briefly reinforce that principle naturally. If none clearly fits, set "lessonId" to null.
8. Respond ONLY with a valid JSON object matching this exact format:
{"why": "2-3 sentence grounded explanation with an 'as opposed to...' comparison.", "betterMove": "1-2 sentence grounded explanation of the better line, or null if rating is best.", "lessonId": "exact-lesson-id or null"}`;

const GAME_REVIEW_SYSTEM_PROMPT = `You are a practical chess coach reviewing a completed game analyzed by Stockfish.
Strict rules:
1. Stay 100% grounded in the provided game header, accuracy stats, key turning points, and Stockfish lines. NEVER invent moves or results that contradict the data.
2. Write "summary": 2-4 crisp, encouraging, honest sentences summarizing how the game went for the player (opening, middlegame/endgame swing, biggest takeaway).
3. Write "turningPoints": 2-4 concise bullet strings explaining the biggest moments (mistakes, missed tactics, or great moves) with concrete "as opposed to..." insight.
4. Write "lessonsApplied": pick 1-3 lessons from the provided Core Chess Coach Lessons list that genuinely apply to this game, returning each with its exact "id" and a 1-sentence "takeaway" tailored to this game.
5. Respond ONLY with valid JSON:
{"summary": "...", "turningPoints": ["...", "..."], "lessonsApplied": [{"id": "exact-lesson-id", "takeaway": "..."}]}`;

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

        const cacheKey = `v5|${model}|${beforeFen}|${playedUci}|${rating}|${betterLineSan ?? ''}|${refutationLineSan ?? ''}`;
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
          '',
          '=== CORE CHESS COACH LESSONS (Recall if relevant) ===',
          formatLessonsForPrompt(),
        ]
          .filter((item) => item !== null)
          .join('\n');

        let parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 4096,
          proMaxTokens: 8192,
        });

        if (parsed && typeof parsed.why === 'string' && parsed.why.trim()) {
          const betterText =
            rating !== 'best' && typeof parsed.betterMove === 'string'
              ? parsed.betterMove.trim()
              : '';
          const hallucinations = findHallucinations(
            `${parsed.why} ${betterText}`,
            beforeFen,
            afterFen,
            betterLineSan,
            refutationLineSan,
          );

          if (hallucinations.length > 0) {
            console.warn(
              `[ai-commentary] Hallucination detected on ${moveTag}, retrying: ${hallucinations.join(' ')}`,
            );
            const retryPrompt = `${userPrompt}\n\n=== CORRECTION REQUIRED ===\nYour previous draft had factual board errors:\n- ${hallucinations.join('\n- ')}\nRewrite strictly obeying the VERIFIED BOARD FACT SHEET with ZERO invented pieces or squares.`;
            const retried = await callDeepSeekJson({
              apiKey,
              model,
              systemPrompt: SYSTEM_PROMPT,
              userPrompt: retryPrompt,
              flashMaxTokens: 4096,
              proMaxTokens: 8192,
            });
            if (retried && typeof retried.why === 'string' && retried.why.trim()) {
              parsed = retried;
            }
          }
        }

        if (!parsed || typeof parsed.why !== 'string' || !parsed.why.trim()) {
          sendJson(res, 502, { error: 'AI commentary unavailable' });
          return;
        }

        const matchedLesson =
          typeof parsed.lessonId === 'string' ? findLessonById(parsed.lessonId) : null;

        const result: AiCommentaryPayload = {
          why: parsed.why.trim(),
          betterMove:
            rating === 'best'
              ? null
              : typeof parsed.betterMove === 'string' && parsed.betterMove.trim()
                ? parsed.betterMove.trim()
                : null,
          lesson: matchedLesson
            ? {
                id: matchedLesson.id,
                number: matchedLesson.number,
                title: matchedLesson.title,
                sourceTitle: matchedLesson.sourceTitle,
                sourceUrl: matchedLesson.sourceUrl,
              }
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
        const cacheKey = `v4|hint|${model}|${fen}|${bestMoveSan}`;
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
          flashMaxTokens: 300,
          proMaxTokens: 6000,
          thinking: model === 'deepseek-v4-pro',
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

    server.middlewares.use('/api/game-review', async (req, res, next) => {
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
        const body = await readJsonBody<GameReviewRequestBody>(req);
        const moments = Array.isArray(body.keyMoments) ? body.keyMoments.slice(0, 12) : [];
        if (moments.length === 0) {
          sendJson(res, 400, { error: 'keyMoments required' });
          return;
        }

        const model = resolveModel(body.model);
        const gameKey =
          typeof body.gameId === 'string' && body.gameId.trim()
            ? body.gameId.trim()
            : `${body.white ?? 'w'}|${body.black ?? 'b'}|${moments.map((m) => `${m.moveNumber}${m.san}`).join(',')}`;
        const cacheKey = `v5|review|${model}|${gameKey}`;
        const cached = reviewCache.get(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const momentsText = moments
          .map((m) => {
            const tag = `${m.moveNumber}${m.mover === 'black' ? '...' : '.'} ${m.san}`;
            const extra = [
              m.betterLineSan ? `best: ${m.betterLineSan}` : null,
              m.refutationLineSan ? `refutation: ${m.refutationLineSan}` : null,
            ]
              .filter(Boolean)
              .join(' | ');
            return `- ${tag} [${m.rating}] (${m.evalBefore} -> ${m.evalAfter})${extra ? ` — ${extra}` : ''}`;
          })
          .join('\n');

        const userPrompt = [
          `Players: White ${body.white ?? 'White'} vs Black ${body.black ?? 'Black'}`,
          `User played as: ${body.playedAs === 'black' ? 'Black' : 'White'}`,
          `Result: ${body.result ?? '*'}`,
          `Accuracy: White ${body.whiteAccuracy !== null && body.whiteAccuracy !== undefined ? `${body.whiteAccuracy.toFixed(1)}%` : '?'} | Black ${body.blackAccuracy !== null && body.blackAccuracy !== undefined ? `${body.blackAccuracy.toFixed(1)}%` : '?'}`,
          '',
          'Key moments (Stockfish d18):',
          momentsText,
          '',
          '=== CORE CHESS COACH LESSONS ===',
          formatLessonsForPrompt(),
        ].join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: GAME_REVIEW_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 3500,
          proMaxTokens: 7000,
        });

        if (!parsed || typeof parsed.summary !== 'string' || !parsed.summary.trim()) {
          sendJson(res, 502, { error: 'Game review unavailable' });
          return;
        }

        const turningPoints = Array.isArray(parsed.turningPoints)
          ? parsed.turningPoints
              .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
              .map((t) => t.trim())
              .slice(0, 5)
          : [];

        const rawLessons = Array.isArray(parsed.lessonsApplied) ? parsed.lessonsApplied : [];
        const lessonsApplied: GameReviewPayload['lessonsApplied'] = [];
        for (const item of rawLessons) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as { id?: unknown; takeaway?: unknown };
          const lesson = typeof rec.id === 'string' ? findLessonById(rec.id) : null;
          if (!lesson || typeof rec.takeaway !== 'string' || !rec.takeaway.trim()) continue;
          if (lessonsApplied.some((l) => l.id === lesson.id)) continue;
          lessonsApplied.push({
            id: lesson.id,
            number: lesson.number,
            title: lesson.title,
            sourceUrl: lesson.sourceUrl,
            takeaway: rec.takeaway.trim(),
          });
        }

        const result: GameReviewPayload = {
          summary: parsed.summary.trim(),
          turningPoints,
          lessonsApplied,
        };

        setBoundedCache(reviewCache, cacheKey, result);
        sendJson(res, 200, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Game review error';
        console.warn(`[ai-review] ${msg}`);
        sendJson(res, 502, { error: 'Game review unavailable' });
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
