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
  lookaheadMoves?: number | null;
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
  ply?: number;
  moveNumber: number;
  mover: 'white' | 'black';
  san: string;
  rating: string;
  evalBefore: string;
  evalAfter: string;
  beforeFen?: string;
  playedUci?: string;
  betterLineSan?: string | null;
  refutationLineSan?: string | null;
}

interface SpecificGameLesson {
  title: string;
  moveNumber: number | null;
  ply: number | null;
  whatHappened: string;
  specificRule: string;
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
  estimatedElo?: number | null;
  lookaheadMoves?: number | null;
  keyMoments?: GameReviewKeyMoment[];
}

interface GameReviewPayload {
  summary: string;
  mainLesson: SpecificGameLesson | null;
  secondaryLessons: SpecificGameLesson[];
  turningPoints: string[];
  lessonsApplied: Array<{
    id: string;
    number: number;
    title: string;
    sourceUrl: string;
    takeaway: string;
  }>;
}

interface CoachChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface CoachChatRequestBody {
  model?: string;
  fen?: string;
  beforeFen?: string | null;
  playedUci?: string | null;
  betterMoveBeforeSan?: string | null;
  betterLineBeforeSan?: string | null;
  ply?: number;
  moveNumber?: number;
  lastMoveSan?: string | null;
  sideToMove?: string;
  playedAs?: string;
  whiteName?: string;
  blackName?: string;
  result?: string;
  estimatedElo?: number | null;
  whiteAccuracy?: number | null;
  blackAccuracy?: number | null;
  fullGameAnnotated?: string;
  evalText?: string;
  bestMoveSan?: string | null;
  bestLineSan?: string | null;
  recentMovesSan?: string;
  lookaheadMoves?: number | null;
  question?: string;
  history?: CoachChatTurn[];
}

interface PersonalCoachRequestBody {
  model?: string;
  statsSummary?: string;
  gamesDigest?: string;
}

interface PersonalCoachChatRequestBody {
  model?: string;
  statsSummary?: string;
  gamesDigest?: string;
  reportSummary?: string;
  question?: string;
  history?: CoachChatTurn[];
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

function detectRoyalAlignments(chess: Chess): string[] {
  const board = chess.board();
  const notes: string[] = [];
  const dirs: Array<[number, number, string]> = [
    [0, 1, 'rank'],
    [0, -1, 'rank'],
    [1, 0, 'file'],
    [-1, 0, 'file'],
    [1, 1, 'diagonal'],
    [1, -1, 'diagonal'],
    [-1, 1, 'diagonal'],
    [-1, -1, 'diagonal'],
  ];

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const anchor = board[r][c];
      if (!anchor || anchor.type !== 'k') continue;
      const ownerLabel = anchor.color === 'w' ? 'White' : 'Black';

      for (const [dr, dc, axis] of dirs) {
        let nr = r + dr;
        let nc = c + dc;
        let firstFriendly: { type: string; square: Square } | null = null;

        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          const cell = board[nr][nc];
          if (cell) {
            if (!firstFriendly) {
              if (cell.color === anchor.color && cell.type !== 'p') {
                firstFriendly = { type: cell.type, square: cell.square };
              } else {
                break;
              }
            } else {
              const canSlide =
                cell.color !== anchor.color &&
                (cell.type === 'q' ||
                  (axis !== 'diagonal' && cell.type === 'r') ||
                  (axis === 'diagonal' && cell.type === 'b'));
              if (canSlide) {
                const enemyLabel = cell.color === 'w' ? 'White' : 'Black';
                notes.push(
                  `${ownerLabel} ${PIECE_NAMES[firstFriendly.type]}@${firstFriendly.square} is PINNED to ${ownerLabel} king@${anchor.square} along the ${axis} by ${enemyLabel} ${PIECE_NAMES[cell.type]}@${cell.square}`,
                );
              }
              break;
            }
          }
          nr += dr;
          nc += dc;
        }

        if (firstFriendly && firstFriendly.type === 'q') {
          notes.push(
            `${ownerLabel} queen@${firstFriendly.square} and king@${anchor.square} stand on the same ${axis} (vulnerable to a pin if an enemy slider enters that ${axis})`,
          );
        }
      }
    }
  }
  return Array.from(new Set(notes));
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

    const alignments = detectRoyalAlignments(chess);

    const lines = [
      `White pieces: ${formatPieceList(chess, 'w')}`,
      `Black pieces: ${formatPieceList(chess, 'b')}`,
      `Material: White ${mat.white} vs Black ${mat.black} (${balance})`,
    ];
    if (exposed.length > 0) {
      lines.push(`Attacked non-pawn pieces: ${exposed.join(' | ')}`);
    }
    if (alignments.length > 0) {
      lines.push(`Pins & king/queen lineups: ${alignments.join(' | ')}`);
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

function normalizeSanToken(san: string): string {
  return san.replace(/[+#!?]+$/g, '').trim();
}

function describeLegalMoves(fen: string, focusFromSquare?: string | null): string {
  try {
    const chess = new Chess(fen);
    const verbose = chess.moves({ verbose: true });
    if (verbose.length === 0) return 'No legal moves (game over).';

    const byPiece = new Map<string, string[]>();
    for (const m of verbose) {
      const label = `${PIECE_NAMES[m.piece] ?? m.piece} on ${m.from}`;
      const list = byPiece.get(label) ?? [];
      list.push(m.san);
      byPiece.set(label, list);
    }

    const lines: string[] = [];
    if (focusFromSquare) {
      const sq = focusFromSquare.toLowerCase();
      const focusMoves = verbose.filter((m) => m.from === sq).map((m) => m.san);
      if (focusMoves.length > 0) {
        const piece = chess.get(sq as Square);
        const pieceName = piece ? PIECE_NAMES[piece.type] : 'piece';
        lines.push(
          `>>> EXACT LEGAL MOVES FOR MOVED ${pieceName.toUpperCase()} ON ${sq}: ${focusMoves.join(', ')}`,
        );
      }
    }

    for (const [label, moves] of byPiece.entries()) {
      lines.push(`- ${label}: ${moves.join(', ')}`);
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

function findIllegalMoveMentions(
  text: string,
  beforeFen: string,
  afterFen: string,
  betterLineSan: string | null,
  refutationLineSan: string | null,
  gameHistoryText = '',
): string[] {
  const errors: string[] = [];
  const allowedSans = new Set<string>();

  const collectFromBoard = (b: Chess) => {
    for (const m of b.moves()) {
      allowedSans.add(normalizeSanToken(m));
    }
  };

  try {
    collectFromBoard(new Chess(beforeFen));
  } catch {
    // ignore
  }
  try {
    collectFromBoard(new Chess(afterFen));
  } catch {
    // ignore
  }
  for (const b of buildPvBoards(beforeFen, betterLineSan)) {
    collectFromBoard(b);
  }
  for (const b of buildPvBoards(afterFen, refutationLineSan)) {
    collectFromBoard(b);
  }

  // Also allow real SAN moves that actually occurred earlier/later in the game transcript
  const sanRegex =
    /(?:^|[\s(,"'`])(?:\d+\.{1,3}\s*)?(O-O-O|O-O|[NBRQK][a-h]?[1-8]?x?[a-h][1-8](?:=[NBRQ])?[+#]?|[a-h]x[a-h][1-8](?:=[NBRQ])?[+#]?)(?=[\s.,;:!?)"'`]|$)/g;

  if (gameHistoryText) {
    for (const m of gameHistoryText.matchAll(sanRegex)) {
      if (m[1]) allowedSans.add(normalizeSanToken(m[1]));
    }
  }

  // Also allow moves from betterLineSan / refutationLineSan directly
  for (const line of [betterLineSan, refutationLineSan]) {
    if (!line) continue;
    for (const tok of line.split(/\s+/)) {
      const cleaned = normalizeSanToken(tok);
      if (cleaned) allowedSans.add(cleaned);
    }
  }

  const seenIllegal = new Set<string>();
  for (const m of text.matchAll(sanRegex)) {
    const rawMove = m[1];
    if (!rawMove) continue;
    const norm = normalizeSanToken(rawMove);
    if (!norm || allowedSans.has(norm)) continue;
    if (seenIllegal.has(norm)) continue;
    seenIllegal.add(norm);
    errors.push(
      `You suggested "${rawMove}", which is NOT a legal move in this position! ONLY suggest moves that appear in the VERIFIED LEGAL MOVES list.`,
    );
  }

  return errors.slice(0, 5);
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
      if (size > 128 * 1024) {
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

const GAME_REVIEW_SYSTEM_PROMPT = `You are a practical, concrete beginner-friendly chess coach reviewing a completed game analyzed by Stockfish.
Strict rules (CRITICAL):
1. Stay 100% grounded in the provided game header, verified board facts, key turning points, and Stockfish lines. NEVER invent moves, pieces, or squares that contradict the data.
2. Focus on generating ONE Main Big Lesson ("mainLesson") and TWO Secondary Lessons ("secondaryLessons") that the player should learn from this exact game.
3. NEVER write vague, generic advice like "in general, try to avoid being trapped", "be more careful", "look closer at threats", or "improve your position". Vague advice is useless to a beginner!
4. EVERY lesson (both mainLesson and the 2 secondaryLessons) MUST explain a concrete, mechanical chess pattern tied to a specific move from this game:
   - "title": Specific mechanical title (e.g., "Pinning a Queen Lined Up With the King", "Counting Attackers vs Defenders Before Capturing", "Never Leave a Knight Undefended Before Advancing Pawns").
   - "moveNumber": Exact integer move number from this game where this lesson applies (and "ply" integer if known, otherwise null).
   - "whatHappened": 1-2 concrete sentences naming the exact move, pieces, and squares from this game where this happened (or was missed).
   - "specificRule": 2-3 crystal-clear beginner sentences explaining HOW the chess mechanic works step-by-step and how to spot it next time (for example: "Whenever an enemy queen and king stand on the same open file or diagonal with no pieces between them, putting a rook or bishop on that line pins the queen. Because moving the queen would expose the king to check—which is illegal—the queen is frozen and cannot run away."). It is completely fine if fundamental lessons (pins, forks, hanging pieces, checks) repeat across games!
5. Write "summary": 2-3 crisp, encouraging sentences summarizing how the game went and acknowledging their estimated Game Elo performance if provided.
6. Write "turningPoints": 2-4 concise bullet strings highlighting key swings with concrete "as opposed to..." comparisons.
7. Write "lessonsApplied": optionally pick 1-2 matching Core Chess Coach Lessons by exact "id" with a 1-sentence "takeaway" if relevant (or [] if none).
8. Respond ONLY with valid JSON matching this exact structure:
{
  "summary": "...",
  "mainLesson": {"title": "...", "moveNumber": 12, "ply": 23, "whatHappened": "...", "specificRule": "..."},
  "secondaryLessons": [
    {"title": "...", "moveNumber": 8, "ply": 15, "whatHappened": "...", "specificRule": "..."},
    {"title": "...", "moveNumber": 19, "ply": 37, "whatHappened": "...", "specificRule": "..."}
  ],
  "turningPoints": ["...", "..."],
  "lessonsApplied": [{"id": "exact-lesson-id", "takeaway": "..."}]
}`;

const COACH_CHAT_SYSTEM_PROMPT = `You are a patient, concrete, beginner-friendly personal chess coach chatting with the player about their FULL GAME (from move 1 to the end) as well as the specific turn they are currently viewing on the board.
Strict grounding & teaching rules (CRITICAL):
1. You have the FULL ANNOTATED GAME, the VERIFIED BOARD FACT SHEET + VERIFIED LEGAL MOVES **BEFORE** the viewed move (for answering "what could I have done instead?"), AND the VERIFIED BOARD FACT SHEET + VERIFIED LEGAL MOVES **AFTER** the viewed move (for answering "what do I do next?").
2. NEVER mix up the BEFORE and AFTER positions! Check which square a piece sits on BEFORE the move vs AFTER the move.
3. NEVER invent or suggest ANY chess move that is not in the VERIFIED LEGAL MOVES list! If you want to suggest an escape square or alternative move, pick ONLY from the exact legal moves listed for that piece.
4. Answer whatever the student asks directly—whether it is about the whole game ("Where did I lose control?", "How was my opening?") OR about the exact turn currently on the board ("What could I have done?", "What do I do here?").
5. Reference GothamChess's Slowrun lessons when relevant (citing the episode number & principle naturally) and explain chess mechanics step-by-step in plain English (never vague advice like "play better" or "be careful").
6. Keep your answer focused, concrete, and readable (2-4 short paragraphs or bullet points, ~70-180 words).
7. Respond ONLY with a valid JSON object matching this exact format:
{"answer": "Your grounded, concrete coaching response."}`;

interface CoachBoardAnnotation {
  type: 'arrow' | 'circle';
  from: string;
  to?: string;
  color: 'red' | 'green' | 'yellow' | 'blue' | 'orange';
}

interface CoachVisualDemo {
  gameId: string;
  opponent: string;
  moveNumber: number;
  ply: number;
  title: string;
  caption: string;
  showStage: 'before' | 'after' | 'animate';
  annotations: CoachBoardAnnotation[];
}

const VALID_DEMO_COLORS = new Set(['red', 'green', 'yellow', 'blue', 'orange']);
const SQUARE_RE = /^[a-h][1-8]$/;

function sanitizeVisualDemos(raw: unknown, maxItems = 4): CoachVisualDemo[] {
  if (!Array.isArray(raw)) return [];
  const out: CoachVisualDemo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const gameId = typeof rec.gameId === 'string' ? rec.gameId.trim() : '';
    const ply =
      typeof rec.ply === 'number' && Number.isFinite(rec.ply) && rec.ply >= 1
        ? Math.round(rec.ply)
        : 0;
    if (!gameId || ply < 1) continue;
    const moveNumber =
      typeof rec.moveNumber === 'number' && Number.isFinite(rec.moveNumber) && rec.moveNumber >= 1
        ? Math.round(rec.moveNumber)
        : Math.ceil(ply / 2);
    const opponent =
      typeof rec.opponent === 'string' && rec.opponent.trim()
        ? rec.opponent.trim()
        : 'Opponent';
    const title =
      typeof rec.title === 'string' && rec.title.trim()
        ? rec.title.trim().slice(0, 90)
        : `Move ${moveNumber} vs ${opponent}`;
    const caption =
      typeof rec.caption === 'string' && rec.caption.trim()
        ? rec.caption.trim().slice(0, 260)
        : '';
    const rawStage = typeof rec.showStage === 'string' ? rec.showStage.trim().toLowerCase() : '';
    const showStage: 'before' | 'after' | 'animate' =
      rawStage === 'before' || rawStage === 'after' || rawStage === 'animate'
        ? rawStage
        : 'animate';

    const rawAnnotations = Array.isArray(rec.annotations) ? rec.annotations : [];
    const annotations: CoachBoardAnnotation[] = [];
    for (const a of rawAnnotations) {
      if (!a || typeof a !== 'object') continue;
      const ar = a as Record<string, unknown>;
      const type = ar.type === 'circle' ? 'circle' : ar.type === 'arrow' ? 'arrow' : null;
      const from = typeof ar.from === 'string' ? ar.from.trim().toLowerCase() : '';
      const to = typeof ar.to === 'string' ? ar.to.trim().toLowerCase() : '';
      const rawColor = typeof ar.color === 'string' ? ar.color.trim().toLowerCase() : 'red';
      const color = (VALID_DEMO_COLORS.has(rawColor) ? rawColor : 'red') as CoachBoardAnnotation['color'];
      if (!type || !SQUARE_RE.test(from)) continue;
      if (type === 'arrow') {
        if (!SQUARE_RE.test(to) || to === from) continue;
        annotations.push({ type: 'arrow', from, to, color });
      } else {
        annotations.push({ type: 'circle', from, color });
      }
      if (annotations.length >= 6) break;
    }

    out.push({
      gameId,
      opponent,
      moveNumber,
      ply,
      title,
      caption,
      showStage,
      annotations,
    });
    if (out.length >= maxItems) break;
  }
  return out;
}

const PERSONAL_COACH_SYSTEM_PROMPT = `You are the student's dedicated Visual Personal Chess Coach reviewing ALL of their recent games together, their recurring mistakes across games, their performance by game phase, and GothamChess's 10-episode Slowrun curriculum.
Strict rules (CRITICAL):
1. Stay 100% grounded in the provided cross-game statistics and exact game/move records. NEVER invent gameIds, opponents, plies, move numbers, or squares not present in the input.
2. The student is a VISUAL LEARNER who dislikes walls of text. Keep ALL prose crisp, punchy, and scannable!
   - "overallDiagnosis": 2 short, direct sentences (max ~45 words) diagnosing their current Elo level and #1 bottleneck.
   - "whyItHurts": 1 crisp sentence explaining the concrete mechanical consequence.
   - "concreteFix": 1 short, actionable step-by-step check to do before moving.
3. For EVERY recurring habit, attach 1-2 "visualDemos" pointing to REAL mistakes from the games digest so the student can watch the move replay on the interactive board with circles & arrows!
   - Use the EXACT "gameId", "ply", "moveNumber", and "opponent" from the digest.
   - Set "showStage": "animate" so the board animates the bad move live.
   - Draw helpful "annotations" using exact squares from playedUci / betterUci / refutationUci:
     * {"type":"circle","from":"f6","color":"red"} to highlight a hanging piece or danger square
     * {"type":"arrow","from":"e2","to":"e4","color":"red"} for the bad move or opponent's punishment capture
     * {"type":"arrow","from":"g1","to":"f3","color":"green"} for the better move
     * {"type":"circle","from":"e4","color":"yellow"} for a target or key square
4. Connect each recurring habit to the best matching GothamChess Slowrun lesson by its exact [id] when relevant (otherwise null).
5. Respond ONLY with valid JSON matching this exact structure:
{
  "overallDiagnosis": "2 crisp sentences.",
  "recurringHabits": [
    {
      "title": "Specific recurring habit title",
      "frequency": "e.g. 5 of 8 games",
      "examples": ["vs Opponent (Move 12): ...", "vs Opponent2 (Move 7): ..."],
      "whyItHurts": "1 crisp sentence.",
      "concreteFix": "1 concrete rule to check before moving.",
      "slowrunLessonId": "exact-lesson-id or null",
      "visualDemos": [
        {
          "gameId": "exact-gameId-from-digest",
          "opponent": "OpponentName",
          "moveNumber": 12,
          "ply": 23,
          "title": "Short visual title (e.g. Hanging Knight on f6)",
          "caption": "1-2 short sentences explaining what the arrows/circles show on the board.",
          "showStage": "animate",
          "annotations": [
            {"type": "circle", "from": "f6", "color": "red"},
            {"type": "arrow", "from": "e5", "to": "f6", "color": "red"},
            {"type": "arrow", "from": "f6", "to": "d7", "color": "green"}
          ]
        }
      ]
    }
  ],
  "strengths": ["Short concrete strength", "..."],
  "nextFiveGamesChecklist": ["Short rule 1", "Short rule 2", "Short rule 3"]
}`;

const PERSONAL_COACH_CHAT_SYSTEM_PROMPT = `You are the student's Visual Personal Chess Coach with full memory of ALL their analyzed games, recurring mistakes, Elo trend, and all 10 episodes of GothamChess's Slowrun series.
You ALSO control a live interactive Chess Board right next to this chat!
Strict rules (CRITICAL):
1. Stay 100% grounded in the provided player history, game digests (with exact gameId, ply, moveNumber, playedUci, betterUci, refutationUci), and GothamChess Slowrun lessons. NEVER invent games, gameIds, plies, or squares.
2. The student learns VISUALLY — do NOT write a wall of text! Keep "answer" tight, punchy, and scannable (2-4 short bullets or 2-3 short sentences, ~40-110 words). Let the board do the heavy lifting!
3. Whenever the student asks "show me", "prove it", "where am I hanging pieces?", "why do I keep losing?", or asks about any mistake/pattern/opening/tactic from their games, you MUST populate "visualDemos" with 1-4 real examples from their games digest!
   - Copy the EXACT "gameId", "ply", "moveNumber", and "opponent" from the digest.
   - Use "showStage": "animate" so the board automatically plays out their move and draws your circles/arrows.
   - Draw clear "annotations" using the exact squares from playedUci, refutationUci, and betterUci:
     * "red" circle = hanging/blundered piece or danger square
     * "red" or "orange" arrow = opponent's punishment/capture threat
     * "green" arrow = better move they should have played
     * "yellow" or "blue" circle/arrow = key square or defending piece
4. If the question is purely general (no game example fits), return "visualDemos": [].
5. Respond ONLY with valid JSON:
{
  "answer": "Short, punchy visual coaching response.",
  "visualDemos": [
    {
      "gameId": "exact-gameId-from-digest",
      "opponent": "OpponentName",
      "moveNumber": 10,
      "ply": 19,
      "title": "Short title for this board slide",
      "caption": "1-2 short sentences explaining what the red/green arrows & circles show.",
      "showStage": "animate",
      "annotations": [
        {"type": "circle", "from": "c6", "color": "red"},
        {"type": "arrow", "from": "b5", "to": "c6", "color": "red"}
      ]
    }
  ]
}`;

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

        const lookaheadMoves =
          typeof body.lookaheadMoves === 'number' && Number.isFinite(body.lookaheadMoves)
            ? Math.max(1, Math.min(9, Math.round(body.lookaheadMoves)))
            : null;

        const cacheKey = `v6|${model}|h${lookaheadMoves ?? 'full'}|${beforeFen}|${playedUci}|${rating}|${betterLineSan ?? ''}|${refutationLineSan ?? ''}`;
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
          lookaheadMoves
            ? `Coaching mode: BEGINNER HORIZON (${lookaheadMoves} moves ahead = ${lookaheadMoves * 2} half-moves). Explain strictly based on concrete threats, captures, checks, and piece safety within ${lookaheadMoves} moves—do NOT talk about 10-move engine plans.`
            : null,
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
          const hallucinations = [
            ...findHallucinations(
              `${parsed.why} ${betterText}`,
              beforeFen,
              afterFen,
              betterLineSan,
              refutationLineSan,
            ),
            ...findIllegalMoveMentions(
              `${parsed.why} ${betterText}`,
              beforeFen,
              afterFen,
              betterLineSan,
              refutationLineSan,
            ),
          ];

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
        const lookaheadTag =
          typeof body.lookaheadMoves === 'number' ? `h${body.lookaheadMoves}` : 'full';
        const gameKey =
          typeof body.gameId === 'string' && body.gameId.trim()
            ? body.gameId.trim()
            : `${body.white ?? 'w'}|${body.black ?? 'b'}|${moments.map((m) => `${m.moveNumber}${m.san}`).join(',')}`;
        const cacheKey = `v6|review|${model}|${lookaheadTag}|${gameKey}`;
        const cached = reviewCache.get(cacheKey);
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const playedSide = body.playedAs === 'black' ? 'black' : 'white';
        let factBudget = 6;
        const momentsText = moments
          .map((m) => {
            const tag = `${m.moveNumber}${m.mover === 'black' ? '...' : '.'} ${m.san}`;
            const plyTag = typeof m.ply === 'number' ? ` (ply ${m.ply})` : '';
            const extra = [
              m.betterLineSan ? `best: ${m.betterLineSan}` : null,
              m.refutationLineSan ? `refutation: ${m.refutationLineSan}` : null,
            ]
              .filter(Boolean)
              .join(' | ');
            let headerLine = `- ${tag}${plyTag} [${m.rating}] (${m.evalBefore} -> ${m.evalAfter})${extra ? ` — ${extra}` : ''}`;

            if (
              factBudget > 0 &&
              m.beforeFen &&
              m.playedUci &&
              (m.mover === playedSide || factBudget > 3)
            ) {
              factBudget -= 1;
              const boardBefore = describeBoardPieces(m.beforeFen);
              const moveFact = describeMoveFact(m.beforeFen, m.playedUci);
              const betterFact = m.betterLineSan
                ? annotateSanLine(m.beforeFen, m.betterLineSan)
                : null;
              headerLine += `\n  [Board before ${tag}]:\n  ${boardBefore.replace(/\n/g, '\n  ')}\n  [Move details]:\n  ${moveFact.replace(/\n/g, '\n  ')}${
                betterFact ? `\n  [Better continuation]:\n  ${betterFact.replace(/\n/g, '\n  ')}` : ''
              }`;
            }
            return headerLine;
          })
          .join('\n\n');

        const parseSpecificLesson = (raw: unknown): SpecificGameLesson | null => {
          if (!raw || typeof raw !== 'object') return null;
          const obj = raw as Record<string, unknown>;
          const title = typeof obj.title === 'string' ? obj.title.trim() : '';
          const whatHappened =
            typeof obj.whatHappened === 'string' ? obj.whatHappened.trim() : '';
          const specificRule =
            typeof obj.specificRule === 'string' ? obj.specificRule.trim() : '';
          if (!title || !specificRule) return null;
          const moveNumber =
            typeof obj.moveNumber === 'number' && Number.isFinite(obj.moveNumber)
              ? Math.round(obj.moveNumber)
              : null;
          const ply =
            typeof obj.ply === 'number' && Number.isFinite(obj.ply)
              ? Math.round(obj.ply)
              : null;
          return {
            title,
            moveNumber,
            ply,
            whatHappened: whatHappened || specificRule,
            specificRule,
          };
        };

        const userPrompt = [
          `Players: White ${body.white ?? 'White'} vs Black ${body.black ?? 'Black'}`,
          `User played as: ${playedSide === 'black' ? 'Black' : 'White'} (teach lessons specifically from this player's perspective!)`,
          `Result: ${body.result ?? '*'}`,
          `Accuracy: White ${body.whiteAccuracy !== null && body.whiteAccuracy !== undefined ? `${body.whiteAccuracy.toFixed(1)}%` : '?'} | Black ${body.blackAccuracy !== null && body.blackAccuracy !== undefined ? `${body.blackAccuracy.toFixed(1)}%` : '?'}`,
          typeof body.estimatedElo === 'number'
            ? `Estimated Game Elo Performance for user: ~${body.estimatedElo} Elo`
            : null,
          typeof body.lookaheadMoves === 'number'
            ? `Grading Horizon: Beginner Mode (${body.lookaheadMoves} moves ahead)`
            : 'Grading Horizon: Full Stockfish d18',
          '',
          '=== VERIFIED KEY MOMENTS FROM THIS GAME ===',
          momentsText,
          '',
          '=== CORE CHESS COACH LESSONS ===',
          formatLessonsForPrompt(),
        ]
          .filter((x) => x !== null)
          .join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: GAME_REVIEW_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 4500,
          proMaxTokens: 8192,
        });

        if (!parsed || typeof parsed.summary !== 'string' || !parsed.summary.trim()) {
          sendJson(res, 502, { error: 'Game review unavailable' });
          return;
        }

        const mainLesson = parseSpecificLesson(parsed.mainLesson);
        const secondaryLessons = Array.isArray(parsed.secondaryLessons)
          ? parsed.secondaryLessons
              .map((item) => parseSpecificLesson(item))
              .filter((item): item is SpecificGameLesson => item !== null)
              .slice(0, 2)
          : [];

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
          mainLesson,
          secondaryLessons,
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

    server.middlewares.use('/api/coach-chat', async (req, res, next) => {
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
        const body = await readJsonBody<CoachChatRequestBody>(req);
        const fen = typeof body.fen === 'string' ? body.fen.trim() : '';
        const question =
          typeof body.question === 'string' ? body.question.trim().slice(0, 1200) : '';

        if (!fen || !question) {
          sendJson(res, 400, { error: 'Missing position FEN or question' });
          return;
        }

        const model = resolveModel(body.model);
        const sideToMove = body.sideToMove === 'black' ? 'Black' : 'White';
        const playedAs = body.playedAs === 'black' ? 'Black' : 'White';
        const bestMoveSan =
          typeof body.bestMoveSan === 'string' && body.bestMoveSan.trim()
            ? body.bestMoveSan.trim()
            : null;
        const bestLineSan =
          typeof body.bestLineSan === 'string' && body.bestLineSan.trim()
            ? body.bestLineSan.trim()
            : bestMoveSan;

        const beforeFen =
          typeof body.beforeFen === 'string' && body.beforeFen.trim()
            ? body.beforeFen.trim()
            : null;
        const playedUci =
          typeof body.playedUci === 'string' && body.playedUci.trim()
            ? body.playedUci.trim()
            : null;
        const playedFromSq = playedUci && playedUci.length >= 4 ? playedUci.slice(0, 2) : null;
        const betterMoveBeforeSan =
          typeof body.betterMoveBeforeSan === 'string' && body.betterMoveBeforeSan.trim()
            ? body.betterMoveBeforeSan.trim()
            : null;
        const betterLineBeforeSan =
          typeof body.betterLineBeforeSan === 'string' && body.betterLineBeforeSan.trim()
            ? body.betterLineBeforeSan.trim()
            : betterMoveBeforeSan;

        const boardFact = describeBoardPieces(fen);
        const afterLegalMoves = describeLegalMoves(fen);
        const annotatedBest = annotateSanLine(fen, bestLineSan);
        const beforeBoardFact = beforeFen ? describeBoardPieces(beforeFen) : null;
        const beforeMoveFact =
          beforeFen && playedUci ? describeMoveFact(beforeFen, playedUci) : null;
        const beforeLegalMoves = beforeFen
          ? describeLegalMoves(beforeFen, playedFromSq)
          : null;
        const annotatedBetterBefore =
          beforeFen && betterLineBeforeSan
            ? annotateSanLine(beforeFen, betterLineBeforeSan)
            : null;
        const priorTurns = Array.isArray(body.history)
          ? body.history
              .filter(
                (t): t is CoachChatTurn =>
                  Boolean(t) &&
                  (t.role === 'user' || t.role === 'assistant') &&
                  typeof t.content === 'string' &&
                  t.content.trim().length > 0,
              )
              .slice(-6)
          : [];

        const priorTranscript =
          priorTurns.length > 0
            ? priorTurns
                .map((t) => `${t.role === 'user' ? 'Student' : 'Coach'}: ${t.content.trim()}`)
                .join('\n\n')
            : null;

        const moveContextLabel =
          typeof body.ply === 'number' && body.ply > 0
            ? `After Move ${body.moveNumber ?? Math.ceil(body.ply / 2)}${
                body.ply % 2 === 0 ? '...' : '.'
              } ${body.lastMoveSan ?? ''}`
            : 'Starting / current board position';

        const userPrompt = [
          `Game: White ${body.whiteName ?? 'White'} vs Black ${body.blackName ?? 'Black'} (Result: ${body.result ?? '*'})`,
          `Student is playing / reviewing from: ${playedAs}'s perspective`,
          typeof body.estimatedElo === 'number'
            ? `Student's estimated Game Elo: ~${body.estimatedElo} Elo`
            : null,
          body.whiteAccuracy !== null && body.whiteAccuracy !== undefined
            ? `Accuracy: White ${body.whiteAccuracy.toFixed(1)}% | Black ${body.blackAccuracy !== null && body.blackAccuracy !== undefined ? `${body.blackAccuracy.toFixed(1)}%` : '?'}`
            : null,
          `Currently viewed turn on board: ${moveContextLabel} (${sideToMove} to move next)`,
          body.evalText ? `Eval at viewed turn (White perspective): ${body.evalText}` : null,
          typeof body.lookaheadMoves === 'number'
            ? `Student lookahead horizon: ${body.lookaheadMoves} moves ahead (explain plans simply within ${body.lookaheadMoves} moves)`
            : null,
          body.fullGameAnnotated
            ? `\n=== FULL ANNOTATED GAME (MOVE 1 TO END) ===\n${body.fullGameAnnotated.slice(0, 6500)}`
            : body.recentMovesSan
              ? `Recent moves leading here: ${body.recentMovesSan}`
              : null,
          beforeBoardFact
            ? `\n=== VERIFIED BOARD BEFORE ${moveContextLabel} (use this for "what could I have done instead?") ===\n${beforeBoardFact}`
            : null,
          beforeMoveFact ? `\nExact move just played:\n${beforeMoveFact}` : null,
          beforeLegalMoves
            ? `\nVERIFIED LEGAL MOVES BEFORE ${moveContextLabel} (ONLY suggest alternatives from this list!):\n${beforeLegalMoves}`
            : null,
          betterMoveBeforeSan
            ? `Stockfish best alternative BEFORE ${moveContextLabel}: ${betterMoveBeforeSan}`
            : null,
          annotatedBetterBefore
            ? `Stockfish best alternative line BEFORE ${moveContextLabel}:\n${annotatedBetterBefore}`
            : null,
          '',
          `=== VERIFIED BOARD AFTER ${moveContextLabel} (CURRENTLY ON SCREEN, ${sideToMove} to move next) ===`,
          boardFact,
          afterLegalMoves
            ? `\nVERIFIED LEGAL MOVES FOR ${sideToMove.toUpperCase()} NOW:\n${afterLegalMoves}`
            : null,
          bestMoveSan ? `Stockfish top move for ${sideToMove} now: ${bestMoveSan}` : null,
          annotatedBest ? `Stockfish short continuation now:\n${annotatedBest}` : null,
          '',
          '=== GOTHAMCHESS SLOWRUN LESSONS (EPISODES 1-10) ===',
          formatLessonsForPrompt(),
          priorTranscript ? `\n=== PRIOR CONVERSATION ===\n${priorTranscript}` : null,
          '',
          `=== STUDENT'S QUESTION ===\n${question}`,
        ]
          .filter((x) => x !== null)
          .join('\n');

        let parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: COACH_CHAT_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 3500,
          proMaxTokens: 7000,
        });

        if (parsed && typeof parsed.answer === 'string' && parsed.answer.trim()) {
          const checkBefore = beforeFen ?? fen;
          const hallucinations = [
            ...findHallucinations(
              parsed.answer,
              checkBefore,
              fen,
              betterLineBeforeSan ?? bestLineSan,
              bestLineSan,
            ),
            ...findIllegalMoveMentions(
              parsed.answer,
              checkBefore,
              fen,
              betterLineBeforeSan,
              bestLineSan,
              typeof body.fullGameAnnotated === 'string' ? body.fullGameAnnotated : '',
            ),
          ];
          if (hallucinations.length > 0) {
            console.warn(
              `[ai-coach-chat] Hallucination/illegal move detected, retrying: ${hallucinations.join(' | ')}`,
            );
            const retryPrompt = `${userPrompt}\n\n=== CORRECTION REQUIRED ===\nYour draft contained factual board or illegal-move errors:\n- ${hallucinations.join('\n- ')}\nRewrite strictly obeying the VERIFIED BOARD FACT SHEETS and VERIFIED LEGAL MOVES lists. NEVER suggest any move not present in VERIFIED LEGAL MOVES.`;
            const retried = await callDeepSeekJson({
              apiKey,
              model,
              systemPrompt: COACH_CHAT_SYSTEM_PROMPT,
              userPrompt: retryPrompt,
              flashMaxTokens: 3500,
              proMaxTokens: 7000,
            });
            if (retried && typeof retried.answer === 'string' && retried.answer.trim()) {
              parsed = retried;
            }
          }
        }

        if (!parsed || typeof parsed.answer !== 'string' || !parsed.answer.trim()) {
          sendJson(res, 502, { error: 'Coach chat unavailable' });
          return;
        }

        const visualDemos = sanitizeVisualDemos(parsed.visualDemos, 4);
        sendJson(res, 200, { answer: parsed.answer.trim(), visualDemos });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Coach chat error';
        console.warn(`[ai-coach-chat] ${msg}`);
        sendJson(res, 502, { error: 'Coach chat unavailable' });
      }
    });

    server.middlewares.use('/api/personal-coach', async (req, res, next) => {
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
        const body = await readJsonBody<PersonalCoachRequestBody>(req);
        const statsSummary =
          typeof body.statsSummary === 'string' ? body.statsSummary.trim() : '';
        const gamesDigest =
          typeof body.gamesDigest === 'string' ? body.gamesDigest.trim() : '';

        if (!statsSummary && !gamesDigest) {
          sendJson(res, 400, { error: 'Game history data is required' });
          return;
        }

        const model = resolveModel(body.model);
        const userPrompt = [
          '=== STUDENT CROSS-GAME PERFORMANCE SUMMARY ===',
          statsSummary,
          '',
          '=== DETAILED MISTAKES ACROSS ALL ANALYZED GAMES ===',
          gamesDigest.slice(0, 14000),
          '',
          '=== GOTHAMCHESS SLOWRUN CURRICULUM (EPISODES 1-10) ===',
          formatLessonsForPrompt(),
        ].join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: PERSONAL_COACH_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 5000,
          proMaxTokens: 8192,
        });

        if (
          !parsed ||
          typeof parsed.overallDiagnosis !== 'string' ||
          !parsed.overallDiagnosis.trim()
        ) {
          sendJson(res, 502, { error: 'Personal Coach report unavailable' });
          return;
        }

        const rawHabits = Array.isArray(parsed.recurringHabits)
          ? parsed.recurringHabits
          : [];
        const recurringHabits = rawHabits
          .map((item) => {
            if (!item || typeof item !== 'object') return null;
            const rec = item as Record<string, unknown>;
            const title = typeof rec.title === 'string' ? rec.title.trim() : '';
            const concreteFix =
              typeof rec.concreteFix === 'string' ? rec.concreteFix.trim() : '';
            if (!title || !concreteFix) return null;
            const lesson =
              typeof rec.slowrunLessonId === 'string'
                ? findLessonById(rec.slowrunLessonId)
                : null;
            return {
              title,
              frequency:
                typeof rec.frequency === 'string' ? rec.frequency.trim() : 'Recurring pattern',
              examples: Array.isArray(rec.examples)
                ? rec.examples
                    .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
                    .map((e) => e.trim())
                    .slice(0, 5)
                : [],
              whyItHurts:
                typeof rec.whyItHurts === 'string' ? rec.whyItHurts.trim() : '',
              concreteFix,
              slowrunLesson: lesson
                ? {
                    id: lesson.id,
                    episode: lesson.episode,
                    title: lesson.title,
                    sourceUrl: lesson.sourceUrl,
                  }
                : null,
              visualDemos: sanitizeVisualDemos(rec.visualDemos, 3),
            };
          })
          .filter((h) => h !== null)
          .slice(0, 5);

        const strengths = Array.isArray(parsed.strengths)
          ? parsed.strengths
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .map((s) => s.trim())
              .slice(0, 4)
          : [];

        const nextFiveGamesChecklist = Array.isArray(parsed.nextFiveGamesChecklist)
          ? parsed.nextFiveGamesChecklist
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .map((s) => s.trim())
              .slice(0, 5)
          : [];

        sendJson(res, 200, {
          overallDiagnosis: parsed.overallDiagnosis.trim(),
          recurringHabits,
          strengths,
          nextFiveGamesChecklist,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Personal Coach error';
        console.warn(`[ai-personal-coach] ${msg}`);
        sendJson(res, 502, { error: 'Personal Coach report unavailable' });
      }
    });

    server.middlewares.use('/api/personal-coach-chat', async (req, res, next) => {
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
        const body = await readJsonBody<PersonalCoachChatRequestBody>(req);
        const question =
          typeof body.question === 'string' ? body.question.trim().slice(0, 1200) : '';
        if (!question) {
          sendJson(res, 400, { error: 'Question is required' });
          return;
        }

        const model = resolveModel(body.model);
        const priorTurns = Array.isArray(body.history)
          ? body.history
              .filter(
                (t): t is CoachChatTurn =>
                  Boolean(t) &&
                  (t.role === 'user' || t.role === 'assistant') &&
                  typeof t.content === 'string' &&
                  t.content.trim().length > 0,
              )
              .slice(-6)
          : [];
        const priorTranscript =
          priorTurns.length > 0
            ? priorTurns
                .map((t) => `${t.role === 'user' ? 'Student' : 'Coach'}: ${t.content.trim()}`)
                .join('\n\n')
            : null;

        const userPrompt = [
          body.statsSummary
            ? `=== STUDENT OVERALL STATS ===\n${body.statsSummary}`
            : null,
          body.gamesDigest
            ? `\n=== STUDENT ANALYZED GAMES & MISTAKES ===\n${body.gamesDigest.slice(0, 12000)}`
            : null,
          body.reportSummary
            ? `\n=== LATEST PERSONAL COACH DIAGNOSIS ===\n${body.reportSummary}`
            : null,
          '',
          '=== GOTHAMCHESS SLOWRUN CURRICULUM (EPISODES 1-10) ===',
          formatLessonsForPrompt(),
          priorTranscript ? `\n=== PRIOR CONVERSATION ===\n${priorTranscript}` : null,
          '',
          `=== STUDENT'S QUESTION ===\n${question}`,
        ]
          .filter((x) => x !== null)
          .join('\n');

        const parsed = await callDeepSeekJson({
          apiKey,
          model,
          systemPrompt: PERSONAL_COACH_CHAT_SYSTEM_PROMPT,
          userPrompt,
          flashMaxTokens: 3500,
          proMaxTokens: 7000,
        });

        if (!parsed || typeof parsed.answer !== 'string' || !parsed.answer.trim()) {
          sendJson(res, 502, { error: 'Personal Coach chat unavailable' });
          return;
        }

        const visualDemos = sanitizeVisualDemos(parsed.visualDemos, 4);
        sendJson(res, 200, { answer: parsed.answer.trim(), visualDemos });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Personal Coach chat error';
        console.warn(`[ai-personal-coach-chat] ${msg}`);
        sendJson(res, 502, { error: 'Personal Coach chat unavailable' });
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
