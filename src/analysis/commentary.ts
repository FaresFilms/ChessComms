import { Chess, type Color, type Square } from 'chess.js';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { evalToWhiteWinPct, formatEval, RATING_META } from './classify';
import type {
  EvalScore,
  MoveClassification,
  MoveRating,
  PlyRecord,
  PositionAnalysis,
} from '../types';

export interface WalkthroughStep {
  fen: string;
  uci: string | null;
  san: string | null;
  mover: 'white' | 'black' | null;
  isCrux?: boolean;
}

export interface ActiveWalkthrough {
  kind: 'better' | 'punishment';
  targetPly: number;
  stepIndex: number;
  steps: WalkthroughStep[];
}

export interface MoveCommentary {
  ply: number;
  moveNumber: number;
  mover: 'white' | 'black';
  san: string;
  rating: MoveRating;
  winLoss: number;
  why: string;
  betterMove: string | null;
  betterLineSan: string | null;
  refutationLineSan: string | null;
  followUpNote: string | null;
  evalBeforeText: string;
  evalAfterText: string;
  beforeFen: string;
  afterFen: string;
  playedUci: string;
  afterShapes: DrawShape[];
  previewShapes: DrawShape[];
  previewLineSans: string[];
  betterWalkthrough: WalkthroughStep[];
  punishmentWalkthrough: WalkthroughStep[];
}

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

const CENTER_SQUARES = new Set(['d4', 'e4', 'd5', 'e5', 'c4', 'c5', 'f4', 'f5']);

function getMaterialDiff(chess: Chess, perspective: 'white' | 'black'): number {
  const board = chess.board();
  let score = 0;
  const targetColor: Color = perspective === 'white' ? 'w' : 'b';
  for (const row of board) {
    for (const sq of row) {
      if (!sq) continue;
      const val = PIECE_VALUES[sq.type] ?? 0;
      score += sq.color === targetColor ? val : -val;
    }
  }
  return score;
}

function isSquareDefended(fen: string, square: string, color: Color): boolean {
  try {
    const chess = new Chess(fen);
    return chess.isAttacked(square as Square, color);
  } catch {
    return false;
  }
}

interface PieceTarget {
  square: string;
  piece: string;
  pieceChar: string;
  value: number;
}

function getAttackedEnemyPieces(
  fen: string,
  fromSq: string,
  moverColor: Color,
): PieceTarget[] {
  const targets: PieceTarget[] = [];
  try {
    const chess = new Chess(fen);
    const enemyColor: Color = moverColor === 'w' ? 'b' : 'w';
    for (const row of chess.board()) {
      for (const sq of row) {
        if (!sq || sq.color !== enemyColor || sq.type === 'p' || sq.type === 'k') continue;
        const attackers = chess.attackers(sq.square, moverColor);
        if (attackers.includes(fromSq as Square)) {
          targets.push({
            square: sq.square,
            piece: PIECE_NAMES[sq.type] ?? 'piece',
            pieceChar: sq.type,
            value: PIECE_VALUES[sq.type] ?? 0,
          });
        }
      }
    }
    targets.sort((a, b) => b.value - a.value);
  } catch {
    // ignore invalid fen
  }
  return targets;
}

function getThreatenedFriendlyPieces(fen: string, friendlyColor: Color): PieceTarget[] {
  const threatened: PieceTarget[] = [];
  try {
    const chess = new Chess(fen);
    const oppColor: Color = friendlyColor === 'w' ? 'b' : 'w';
    for (const row of chess.board()) {
      for (const sq of row) {
        if (!sq || sq.color !== friendlyColor || sq.type === 'p' || sq.type === 'k') continue;
        if (chess.isAttacked(sq.square, oppColor)) {
          threatened.push({
            square: sq.square,
            piece: PIECE_NAMES[sq.type] ?? 'piece',
            pieceChar: sq.type,
            value: PIECE_VALUES[sq.type] ?? 0,
          });
        }
      }
    }
    threatened.sort((a, b) => b.value - a.value);
  } catch {
    // ignore invalid fen
  }
  return threatened;
}

interface PvMoveStep {
  san: string;
  uci: string;
  color: Color;
  piece: string;
  pieceChar: string;
  from: string;
  to: string;
  captured?: string;
  capturedChar?: string;
  promotion?: string;
  givesCheck: boolean;
  givesMate: boolean;
  isCastle: boolean;
  beneficiaryMatDelta: number;
}

interface PvSummary {
  sans: string[];
  steps: PvMoveStep[];
  walkthroughSteps: WalkthroughStep[];
  firstMoveDetails: PvMoveStep | null;
  materialDelta: number;
  endsInMateForSideToMoveStart: boolean;
}

const MAX_DYNAMIC_BRANCH_PLIES = 14;
const QUIET_BRANCH_DEFAULT_PLIES = 6;

/**
 * Dynamically chooses where a tactical or positional branch reaches its "crux"
 * (checkmate, promotion, material payoff + recapture settlement, or end of forcing sequence),
 * instead of chopping blindly at a fixed 5 plies.
 */
export function selectDynamicCruxLength(
  steps: PvMoveStep[],
  maxPlies = MAX_DYNAMIC_BRANCH_PLIES,
): { length: number; cruxIndex: number | null } {
  const limit = Math.min(steps.length, maxPlies);
  if (limit === 0) return { length: 0, cruxIndex: null };

  // 1. If checkmate occurs in the line, always play all the way to checkmate.
  for (let i = 0; i < limit; i++) {
    if (steps[i].givesMate) {
      return { length: i + 1, cruxIndex: i };
    }
  }

  let peakMat = 0;
  let peakMatIdx = -1;
  let lastPromoIdx = -1;
  let lastForcingIdx = -1;
  let quietStreak = 0;
  let sawAnyTactic = false;

  for (let i = 0; i < limit; i++) {
    const s = steps[i];
    const isTactical = Boolean(s.captured || s.promotion || s.givesCheck);

    if (s.beneficiaryMatDelta > peakMat) {
      peakMat = s.beneficiaryMatDelta;
      peakMatIdx = i;
    }
    if (s.promotion) {
      lastPromoIdx = i;
    }

    if (isTactical) {
      sawAnyTactic = true;
      lastForcingIdx = i;
      quietStreak = 0;
    } else if (sawAnyTactic) {
      quietStreak += 1;
      // Allow up to 2 quiet bridge/setup moves (e.g., king evasion + quiet fork setup)
      // before considering the forcing sequence settled, unless a later move wins material.
      if (quietStreak >= 3 && peakMat >= 1) {
        // Check if any later move in the PV still improves peak material or promotes
        let laterPayoff = false;
        for (let j = i + 1; j < limit; j++) {
          if (steps[j].beneficiaryMatDelta > peakMat || steps[j].promotion || steps[j].givesMate) {
            laterPayoff = true;
            break;
          }
        }
        if (!laterPayoff) break;
      }
    }
  }

  if (!sawAnyTactic && peakMat <= 0) {
    // Purely positional branch: show up to 6 plies (3 full moves) so the plan is clear
    return { length: Math.min(limit, QUIET_BRANCH_DEFAULT_PLIES), cruxIndex: null };
  }

  let endIdx = Math.max(peakMatIdx, lastPromoIdx, lastForcingIdx);
  if (endIdx < 0) {
    return { length: Math.min(limit, QUIET_BRANCH_DEFAULT_PLIES), cruxIndex: null };
  }

  // Never stop mid-exchange or while the opponent is still in check:
  // if the very next ply is an immediate recapture on the same square or a check response, include it.
  while (endIdx + 1 < limit) {
    const curr = steps[endIdx];
    const next = steps[endIdx + 1];
    const isImmediateRecapture = Boolean(next.captured && next.to === curr.to);
    const isCheckResponse = curr.givesCheck;
    if (isImmediateRecapture || isCheckResponse) {
      endIdx += 1;
    } else {
      break;
    }
  }

  // Ensure at least 3 plies when available so the move + reply + follow-up context is clear
  const finalLen = Math.max(Math.min(limit, 3), Math.min(limit, endIdx + 1));
  const cruxIndex =
    peakMatIdx >= 0 && peakMatIdx < finalLen
      ? peakMatIdx
      : lastPromoIdx >= 0 && lastPromoIdx < finalLen
        ? lastPromoIdx
        : lastForcingIdx >= 0 && lastForcingIdx < finalLen
          ? lastForcingIdx
          : null;

  return { length: finalLen, cruxIndex };
}

export function buildWalkthroughFromUcis(
  startFen: string,
  uciMoves: string[],
  beneficiary: 'white' | 'black',
  options?: {
    maxPlies?: number;
    useDynamicCrux?: boolean;
  },
): WalkthroughStep[] {
  const maxPlies = options?.maxPlies ?? MAX_DYNAMIC_BRANCH_PLIES;
  const useDynamicCrux = options?.useDynamicCrux ?? true;
  const allSteps: PvMoveStep[] = [];
  const allWalkthrough: WalkthroughStep[] = [
    { fen: startFen, uci: null, san: null, mover: null },
  ];

  try {
    const chess = new Chess(startFen);
    const startBenMat = getMaterialDiff(chess, beneficiary);
    const limit = Math.min(uciMoves.length, maxPlies);

    for (let i = 0; i < limit; i++) {
      const uci = uciMoves[i];
      if (!uci || uci.length < 4) break;
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!move) break;

      const benMatNow = getMaterialDiff(chess, beneficiary);
      allSteps.push({
        san: move.san,
        uci,
        color: move.color,
        piece: PIECE_NAMES[move.piece] ?? 'piece',
        pieceChar: move.piece,
        from: move.from,
        to: move.to,
        captured: move.captured ? PIECE_NAMES[move.captured] : undefined,
        capturedChar: move.captured,
        promotion: move.promotion,
        givesCheck: chess.inCheck(),
        givesMate: chess.isCheckmate(),
        isCastle: move.flags.includes('k') || move.flags.includes('q'),
        beneficiaryMatDelta: benMatNow - startBenMat,
      });
      allWalkthrough.push({
        fen: chess.fen(),
        uci,
        san: move.san,
        mover: move.color === 'w' ? 'white' : 'black',
      });
      if (chess.isCheckmate()) break;
    }

    if (!useDynamicCrux) {
      return allWalkthrough;
    }

    const { length, cruxIndex } = selectDynamicCruxLength(allSteps, maxPlies);
    const trimmed = allWalkthrough.slice(0, length + 1);
    if (cruxIndex !== null && trimmed[cruxIndex + 1]) {
      trimmed[cruxIndex + 1] = { ...trimmed[cruxIndex + 1], isCrux: true };
    }
    return trimmed;
  } catch {
    return allWalkthrough;
  }
}

function simulatePv(
  fen: string,
  pv: string[],
  perspective: 'white' | 'black',
  beneficiary: 'white' | 'black' = perspective,
  maxPlies = MAX_DYNAMIC_BRANCH_PLIES,
): PvSummary {
  const allSteps: PvMoveStep[] = [];
  const allWalkthrough: WalkthroughStep[] = [
    { fen, uci: null, san: null, mover: null },
  ];
  let endsInMateForSideToMoveStart = false;

  try {
    const chess = new Chess(fen);
    const startMat = getMaterialDiff(chess, perspective);
    const startBenMat = getMaterialDiff(chess, beneficiary);
    const startTurn = chess.turn();
    const matHistory: number[] = [];

    const limit = Math.min(pv.length, maxPlies);
    for (let i = 0; i < limit; i++) {
      const uci = pv[i];
      if (!uci || uci.length < 4) break;
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!move) break;

      const curMat = getMaterialDiff(chess, perspective);
      const benMatNow = getMaterialDiff(chess, beneficiary);
      matHistory.push(curMat);

      const step: PvMoveStep = {
        san: move.san,
        uci,
        color: move.color,
        piece: PIECE_NAMES[move.piece] ?? 'piece',
        pieceChar: move.piece,
        from: move.from,
        to: move.to,
        captured: move.captured ? PIECE_NAMES[move.captured] : undefined,
        capturedChar: move.captured,
        promotion: move.promotion,
        givesCheck: chess.inCheck(),
        givesMate: chess.isCheckmate(),
        isCastle: move.flags.includes('k') || move.flags.includes('q'),
        beneficiaryMatDelta: benMatNow - startBenMat,
      };
      allSteps.push(step);
      allWalkthrough.push({
        fen: chess.fen(),
        uci,
        san: move.san,
        mover: move.color === 'w' ? 'white' : 'black',
      });
      if (chess.isCheckmate()) {
        if (move.color === startTurn) {
          endsInMateForSideToMoveStart = true;
        }
        break;
      }
    }

    const { length, cruxIndex } = selectDynamicCruxLength(allSteps, maxPlies);
    const steps = allSteps.slice(0, length);
    const sans = steps.map((s) => s.san);
    const walkthroughSteps = allWalkthrough.slice(0, length + 1);
    if (cruxIndex !== null && walkthroughSteps[cruxIndex + 1]) {
      walkthroughSteps[cruxIndex + 1] = {
        ...walkthroughSteps[cruxIndex + 1],
        isCrux: true,
      };
    }

    const endMat = length > 0 ? matHistory[length - 1] : startMat;
    return {
      sans,
      steps,
      walkthroughSteps,
      firstMoveDetails: steps[0] ?? null,
      materialDelta: endMat - startMat,
      endsInMateForSideToMoveStart,
    };
  } catch {
    return {
      sans: [],
      steps: [],
      walkthroughSteps: [],
      firstMoveDetails: null,
      materialDelta: 0,
      endsInMateForSideToMoveStart: false,
    };
  }
}

function isMoverWinningMate(evalScore: EvalScore, mover: 'white' | 'black'): boolean {
  if (evalScore.type !== 'mate') return false;
  if (evalScore.mateWinner) return evalScore.mateWinner === mover;
  return mover === 'white' ? evalScore.value > 0 : evalScore.value < 0;
}

function isOpponentWinningMate(evalScore: EvalScore, mover: 'white' | 'black'): boolean {
  if (evalScore.type !== 'mate') return false;
  const opp = mover === 'white' ? 'black' : 'white';
  if (evalScore.mateWinner) return evalScore.mateWinner === opp;
  return mover === 'white' ? evalScore.value < 0 : evalScore.value > 0;
}

interface PlayedMoveInfo {
  san: string;
  piece: string;
  pieceChar: string;
  from: string;
  to: string;
  captured?: string;
  givesCheck: boolean;
  givesMate: boolean;
  isCastle: boolean;
  isDevelopingMinor: boolean;
  targetsCenter: boolean;
  wasInCheck: boolean;
  movedPieceDefendedAfter: boolean;
}

function describePlayedMove(beforeFen: string, uci: string): PlayedMoveInfo | null {
  try {
    const chess = new Chess(beforeFen);
    const wasInCheck = chess.inCheck();
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    if (!move) return null;
    const isDevelopingMinor =
      (move.piece === 'n' || move.piece === 'b') &&
      ((move.color === 'w' && move.from[1] === '1') ||
        (move.color === 'b' && move.from[1] === '8'));
    const movedPieceDefendedAfter = chess.isAttacked(move.to as Square, move.color);
    return {
      san: move.san,
      piece: PIECE_NAMES[move.piece] ?? 'piece',
      pieceChar: move.piece,
      from: move.from,
      to: move.to,
      captured: move.captured ? PIECE_NAMES[move.captured] : undefined,
      givesCheck: chess.inCheck(),
      givesMate: chess.isCheckmate(),
      isCastle: move.flags.includes('k') || move.flags.includes('q'),
      isDevelopingMinor,
      targetsCenter: CENTER_SQUARES.has(move.to),
      wasInCheck,
      movedPieceDefendedAfter,
    };
  } catch {
    return null;
  }
}

function describeRecommendedMove(params: {
  beforeFen: string;
  bestSim: PvSummary;
  rating: MoveRating;
  mover: 'white' | 'black';
  played: PlayedMoveInfo | null;
}): string | null {
  const { beforeFen, bestSim, rating, mover, played } = params;
  const first = bestSim.firstMoveDetails;
  if (!first) return null;

  if (first.givesMate) {
    return `${first.san} delivered immediate checkmate.`;
  }
  if (first.isCastle) {
    return `${first.san} gets your king to safety and connects your rooks.`;
  }
  if (first.captured && bestSim.materialDelta >= 1) {
    return `${first.san} wins a ${first.captured} and keeps the material advantage.`;
  }
  if (first.captured) {
    return `${first.san} captures the ${first.captured} on ${first.to} cleanly.`;
  }
  if (first.givesCheck && bestSim.materialDelta >= 1) {
    return `${first.san} checks the king and wins material.`;
  }
  if (first.givesCheck) {
    return `${first.san} creates an immediate check and keeps the initiative.`;
  }

  const moverColor: Color = mover === 'white' ? 'w' : 'b';
  const wasInCheck = played?.wasInCheck ?? false;
  let attackedEnemy: PieceTarget[] = [];
  let rescuedPiece: PieceTarget | null = null;
  let defendedPiece: PieceTarget | null = null;

  try {
    const threatenedBefore = getThreatenedFriendlyPieces(beforeFen, moverColor);
    const chessAfter = new Chess(beforeFen);
    const move = chessAfter.move({
      from: first.from,
      to: first.to,
      promotion: first.uci.length > 4 ? first.uci[4] : undefined,
    });
    if (move) {
      const afterFen = chessAfter.fen();
      attackedEnemy = getAttackedEnemyPieces(afterFen, first.to, moverColor);
      const threatenedAfter = getThreatenedFriendlyPieces(afterFen, moverColor);
      const stillThreatenedSquares = new Set(threatenedAfter.map((t) => t.square));

      for (const prev of threatenedBefore) {
        if (prev.square === first.from && !stillThreatenedSquares.has(first.to)) {
          rescuedPiece = prev;
          break;
        }
      }

      if (!rescuedPiece) {
        const attackersByMoved = new Set(
          threatenedBefore
            .filter((t) =>
              chessAfter.attackers(t.square as Square, moverColor).includes(first.to as Square),
            )
            .map((t) => t.square),
        );
        for (const prev of threatenedBefore) {
          if (
            attackersByMoved.has(prev.square) &&
            !isSquareDefended(beforeFen, prev.square, moverColor)
          ) {
            defendedPiece = prev;
            break;
          }
        }
      }
    }
  } catch {
    // ignore tactical lookup errors
  }

  const topTarget = attackedEnemy[0];
  const isErrorTier = rating === 'inaccuracy' || rating === 'mistake' || rating === 'blunder';

  if (wasInCheck && topTarget) {
    return first.pieceChar === 'k'
      ? `${first.san} steps out of check while attacking the ${topTarget.piece} on ${topTarget.square}.`
      : `${first.san} blocks the check while attacking the ${topTarget.piece} on ${topTarget.square}, avoiding the material loss.`;
  }
  if (wasInCheck) {
    return first.pieceChar === 'k'
      ? `${first.san} moves your king safely out of check${isErrorTier ? ' without dropping material' : ''}.`
      : `${first.san} blocks the check cleanly${isErrorTier ? ' and avoids the tactical loss' : ''}.`;
  }
  if (rescuedPiece && topTarget) {
    return `${first.san} moves your ${rescuedPiece.piece} to safety while counterattacking the ${topTarget.piece} on ${topTarget.square}.`;
  }
  if (rescuedPiece) {
    return `${first.san} moves your threatened ${rescuedPiece.piece} out of danger.`;
  }
  if (defendedPiece) {
    return `${first.san} defends your exposed ${defendedPiece.piece} on ${defendedPiece.square} and holds the position.`;
  }
  if (topTarget) {
    return `${first.san} puts immediate pressure on the ${topTarget.piece} on ${topTarget.square}${isErrorTier ? ' and avoids giving away material' : ''}.`;
  }
  if (isErrorTier) {
    return `${first.san} keeps your pieces coordinated and avoids tactical trouble.`;
  }
  return `${first.san} was the engine's top choice here.`;
}

function buildErrorExplanation(params: {
  san: string;
  mover: 'white' | 'black';
  played: PlayedMoveInfo | null;
  beforeAnalysis: PositionAnalysis;
  afterAnalysis: PositionAnalysis;
  classification: MoveClassification;
  bestSim: PvSummary;
  replySim: PvSummary;
  refutationLineSan: string | null;
  evalBeforeText: string;
  evalAfterText: string;
}): string {
  const {
    san,
    mover,
    played,
    beforeAnalysis,
    afterAnalysis,
    classification,
    bestSim,
    replySim,
    refutationLineSan,
    evalBeforeText,
    evalAfterText,
  } = params;

  const oppReply = replySim.firstMoveDetails;
  const moverColor: Color = mover === 'white' ? 'w' : 'b';
  const oppCaptures = replySim.steps.filter((s) => s.color !== moverColor && s.captured);

  if (isOpponentWinningMate(afterAnalysis.eval, mover)) {
    const mateNum = Math.abs(afterAnalysis.eval.value);
    return oppReply
      ? `${san} walks into a forced mate${mateNum ? ` in ${mateNum}` : ''} starting with ${oppReply.san}!`
      : `${san} allows a forced checkmate.`;
  }

  if (isMoverWinningMate(beforeAnalysis.eval, mover)) {
    return `${san} misses a forced checkmate you had available on the board.`;
  }

  if (oppReply?.captured && replySim.materialDelta <= -1) {
    const lostAmt = Math.abs(replySim.materialDelta);
    const pointWord = lostAmt === 1 ? 'point' : 'points';

    if (oppReply.to === played?.to) {
      const secondCap = oppCaptures.find((s, idx) => idx > 0 && s.to !== oppReply.to);
      if (played.movedPieceDefendedAfter && secondCap) {
        return `${san} walks into a tactical sequence: after ${oppReply.san}, even though ${played.to} is defended, you can't save everything — ${secondCap.san} wins your ${secondCap.captured} on ${secondCap.to} (losing ~${lostAmt} ${pointWord}).`;
      }
      if (
        played.movedPieceDefendedAfter &&
        oppReply.pieceChar &&
        (PIECE_VALUES[played.pieceChar] ?? 0) > (PIECE_VALUES[oppReply.pieceChar] ?? 0)
      ) {
        return `${san} puts your ${played.piece} on ${played.to} where a lower-value ${oppReply.piece} captures it (${oppReply.san}), costing ~${lostAmt} ${pointWord}.`;
      }
      if (!played.movedPieceDefendedAfter) {
        return `${san} leaves your ${played.piece} on ${played.to} undefended — ${oppReply.san} captures it for free (losing ~${lostAmt} ${pointWord}).`;
      }
      return `${san} runs into ${oppReply.san}, which wins ~${lostAmt} ${pointWord} of material along ${refutationLineSan ?? oppReply.san} (${evalBeforeText} → ${evalAfterText}).`;
    }

    return `${san} leaves your ${oppReply.captured} on ${oppReply.to} exposed — ${oppReply.san} wins it (losing ~${lostAmt} ${pointWord}).`;
  }

  if (!oppReply?.captured && replySim.materialDelta <= -1 && oppReply) {
    const laterCap = oppCaptures[0];
    if (laterCap) {
      return `${san} runs into ${oppReply.san}${oppReply.givesCheck ? ' with check' : ''}, leading to the loss of your ${laterCap.captured} on ${laterCap.to} (${evalBeforeText} → ${evalAfterText}).`;
    }
    return `${san} runs into tactical trouble after ${oppReply.san}, losing ~${Math.abs(replySim.materialDelta)} points (${evalBeforeText} → ${evalAfterText}).`;
  }

  if (bestSim.firstMoveDetails?.captured && bestSim.materialDelta >= 1) {
    return `${san} misses a chance to win a ${bestSim.firstMoveDetails.captured} with ${bestSim.firstMoveDetails.san}.`;
  }

  if (oppReply?.givesCheck) {
    return `${san} weakens your king and lets the opponent seize the initiative with ${oppReply.san} (${evalBeforeText} → ${evalAfterText}).`;
  }

  if (oppReply) {
    return `${san} drops ${classification.winLoss.toFixed(1)}% winning chances (${evalBeforeText} → ${evalAfterText}) and gives the opponent active play with ${oppReply.san}.`;
  }

  return `${san} drops ${classification.winLoss.toFixed(1)}% winning chances (${evalBeforeText} → ${evalAfterText}).`;
}

export function generateMoveCommentary(params: {
  movePly: number;
  moveRecord: PlyRecord;
  beforeRecord: PlyRecord;
  beforeAnalysis: PositionAnalysis;
  afterAnalysis: PositionAnalysis;
  classification: MoveClassification;
  mover: 'white' | 'black';
  nextRecord?: PlyRecord;
  nextAnalysis?: PositionAnalysis;
}): MoveCommentary | null {
  const {
    movePly,
    moveRecord,
    beforeRecord,
    beforeAnalysis,
    afterAnalysis,
    classification,
    mover,
    nextRecord,
    nextAnalysis,
  } = params;

  if (!moveRecord.uci) return null;

  const moveNumber = Math.floor((movePly - 1) / 2) + 1;
  const san = moveRecord.san ?? moveRecord.uci;
  const rating = classification.rating;
  const played = describePlayedMove(beforeRecord.fen, moveRecord.uci);

  const beforePv =
    beforeAnalysis.pv && beforeAnalysis.pv.length > 0
      ? beforeAnalysis.pv
      : beforeAnalysis.bestMove
        ? [beforeAnalysis.bestMove]
        : [];
  const afterPv =
    afterAnalysis.pv && afterAnalysis.pv.length > 0
      ? afterAnalysis.pv
      : afterAnalysis.bestMove
        ? [afterAnalysis.bestMove]
        : [];

  const opponentColor: 'white' | 'black' = mover === 'white' ? 'black' : 'white';
  const bestSim = simulatePv(beforeRecord.fen, beforePv, mover, mover);
  const replySim = simulatePv(moveRecord.fen, afterPv, mover, opponentColor);

  const evalBeforeText = formatEval(beforeAnalysis.eval);
  const evalAfterText = formatEval(afterAnalysis.eval);
  const isGoodTier = rating === 'best' || rating === 'excellent' || rating === 'good';

  let why = '';
  let betterMove: string | null = null;
  let betterLineSan: string | null = null;
  let refutationLineSan: string | null = null;
  let followUpNote: string | null = null;

  if (isGoodTier) {
    if (played?.givesMate) {
      why = `${san} delivers checkmate and wins the game immediately.`;
    } else if (isMoverWinningMate(afterAnalysis.eval, mover)) {
      why = `${san} sets up a forced checkmate sequence.`;
    } else if (played?.isCastle) {
      why = `${san} tucks your king safely away and brings the rook into play.`;
    } else if (played?.captured && replySim.materialDelta >= 0) {
      why = `${san} wins the ${played.captured} on ${played.to} without allowing counterplay.`;
    } else if (played?.givesCheck) {
      why = `${san} puts the opponent's king under pressure while keeping your position solid.`;
    } else if (played?.isDevelopingMinor && played.targetsCenter) {
      why = `${san} develops your ${played.piece} toward the center and activates your pieces.`;
    } else if (played?.isDevelopingMinor) {
      why = `${san} develops your ${played.piece} to an active square.`;
    } else if (played?.targetsCenter) {
      why = `${san} fights for central control and keeps your position healthy.`;
    } else if (rating === 'best') {
      why = `${san} is Stockfish's #1 choice, maintaining the strongest continuation (${evalAfterText}).`;
    } else {
      why = `${san} is a solid move that holds the position cleanly (${evalAfterText}).`;
    }

    if (bestSim.sans.length > 0) {
      betterLineSan = bestSim.sans.join(' ');
    }

    if (rating !== 'best' && bestSim.sans.length > 0) {
      betterMove = describeRecommendedMove({
        beforeFen: beforeRecord.fen,
        bestSim,
        rating,
        mover,
        played,
      });
    }
  } else {
    const oppReply = replySim.firstMoveDetails;
    if (afterPv.length > 0 && replySim.sans.length > 0) {
      refutationLineSan = replySim.sans.slice(0, 8).join(' ');
    }

    why = buildErrorExplanation({
      san,
      mover,
      played,
      beforeAnalysis,
      afterAnalysis,
      classification,
      bestSim,
      replySim,
      refutationLineSan,
      evalBeforeText,
      evalAfterText,
    });

    betterMove = describeRecommendedMove({
      beforeFen: beforeRecord.fen,
      bestSim,
      rating,
      mover,
      played,
    });
    if (bestSim.sans.length > 0) {
      betterLineSan = bestSim.sans.join(' ');
    }

    if (nextRecord?.uci && nextAnalysis?.final && afterPv[0] && nextRecord.uci !== afterPv[0]) {
      const winAfterYourMoveWhite = evalToWhiteWinPct(afterAnalysis.eval);
      const winAfterOppReplyWhite = evalToWhiteWinPct(nextAnalysis.eval);
      const winAfterYourMove =
        mover === 'white' ? winAfterYourMoveWhite : 100 - winAfterYourMoveWhite;
      const winAfterOppReply =
        mover === 'white' ? winAfterOppReplyWhite : 100 - winAfterOppReplyWhite;

      if (winAfterOppReply - winAfterYourMove >= 10) {
        followUpNote = `Your opponent played ${nextRecord.san ?? nextRecord.uci} and missed ${oppReply?.san ?? afterPv[0]} — the eval recovered to ${formatEval(nextAnalysis.eval)}.`;
      }
    }
  }

  // Board highlights scoped strictly to the position they belong to:
  // - previewShapes: shown on ply - 1 (exact board before your move -> Green 1st, Orange 2nd, Red 3rd)
  // - afterShapes: shown on ply (exact board right after your move -> circle + red punishment arrow)
  const afterShapes: DrawShape[] = [];
  const previewShapes: DrawShape[] = [];
  const previewBrushes = ['green', 'orange', 'red'] as const;
  const previewSteps = bestSim.steps.slice(0, 3);
  const previewLineSans = previewSteps.map((s) => s.san);
  const toSq = moveRecord.uci.slice(2, 4) as Key;
  const circleBrush = isGoodTier
    ? 'green'
    : rating === 'inaccuracy'
      ? 'yellow'
      : 'red';

  afterShapes.push({ orig: toSq, brush: circleBrush });

  if (previewSteps.length > 0) {
    for (let i = 0; i < previewSteps.length; i++) {
      const step = previewSteps[i];
      if (step.from.length >= 2 && step.to.length >= 2) {
        previewShapes.push({
          orig: step.from as Key,
          dest: step.to as Key,
          brush: previewBrushes[i],
          label: { text: String(i + 1) },
        });
      }
    }
  } else if (beforeAnalysis.bestMove && beforeAnalysis.bestMove.length >= 4) {
    previewShapes.push({
      orig: beforeAnalysis.bestMove.slice(0, 2) as Key,
      dest: beforeAnalysis.bestMove.slice(2, 4) as Key,
      brush: 'green',
      label: { text: '1' },
    });
  }

  if (!isGoodTier && afterPv[0] && afterPv[0].length >= 4) {
    afterShapes.push({
      orig: afterPv[0].slice(0, 2) as Key,
      dest: afterPv[0].slice(2, 4) as Key,
      brush: 'red',
    });
  }

  void RATING_META[rating];

  return {
    ply: movePly,
    moveNumber,
    mover,
    san,
    rating,
    winLoss: classification.winLoss,
    why,
    betterMove,
    betterLineSan,
    refutationLineSan,
    followUpNote,
    evalBeforeText,
    evalAfterText,
    beforeFen: beforeRecord.fen,
    afterFen: moveRecord.fen,
    playedUci: moveRecord.uci,
    afterShapes,
    previewShapes,
    previewLineSans,
    betterWalkthrough: bestSim.walkthroughSteps,
    punishmentWalkthrough: replySim.walkthroughSteps,
  };
}

export function pickPracticeCommentary(params: {
  plies: PlyRecord[];
  analyses: Record<number, PositionAnalysis>;
  classifications: Record<number, MoveClassification>;
  playerColor: 'white' | 'black';
  anySide?: boolean;
  viewPly: number;
  followingLive: boolean;
  previewTargetPly: number | null;
}): MoveCommentary | null {
  const {
    plies,
    analyses,
    classifications,
    playerColor,
    anySide = false,
    viewPly,
    followingLive,
    previewTargetPly,
  } = params;

  let targetPly: number | null = null;

  if (previewTargetPly !== null && classifications[previewTargetPly]) {
    targetPly = previewTargetPly;
  } else if (!followingLive && viewPly >= 1 && classifications[viewPly]) {
    targetPly = viewPly;
  } else {
    for (let i = plies.length - 1; i >= 1; i--) {
      const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
      if (!anySide && mover !== playerColor) continue;
      if (classifications[plies[i].ply]) {
        targetPly = plies[i].ply;
        break;
      }
    }
  }

  if (targetPly === null || targetPly < 1) return null;
  const moveRecord = plies[targetPly];
  const beforeRecord = plies[targetPly - 1];
  const beforeAnalysis = analyses[targetPly - 1];
  const afterAnalysis = analyses[targetPly];
  const classification = classifications[targetPly];

  if (
    !moveRecord ||
    !beforeRecord ||
    !beforeAnalysis?.final ||
    !afterAnalysis?.final ||
    !classification
  ) {
    return null;
  }

  const mover: 'white' | 'black' = targetPly % 2 === 1 ? 'white' : 'black';
  return generateMoveCommentary({
    movePly: targetPly,
    moveRecord,
    beforeRecord,
    beforeAnalysis,
    afterAnalysis,
    classification,
    mover,
    nextRecord: plies[targetPly + 1],
    nextAnalysis: analyses[targetPly + 1],
  });
}

export function getWalkthroughBoardState(
  walkthrough: ActiveWalkthrough | null,
  fallbackFen: string,
  fallbackLastMoveUci: string | null,
  fallbackShapes: DrawShape[] | undefined,
): {
  fen: string;
  lastMoveUci: string | null;
  sideToMove: 'white' | 'black';
  checkColor: 'white' | 'black' | false;
  shapes: DrawShape[] | undefined;
} {
  const step = walkthrough ? walkthrough.steps[walkthrough.stepIndex] : null;
  const fen = step?.fen ?? fallbackFen;
  const lastMoveUci = walkthrough ? (step?.uci ?? null) : fallbackLastMoveUci;
  const sideToMove: 'white' | 'black' = fen.split(' ')[1] === 'b' ? 'black' : 'white';

  let checkColor: 'white' | 'black' | false = false;
  try {
    const chess = new Chess(fen);
    checkColor = chess.inCheck() ? sideToMove : false;
  } catch {
    checkColor = false;
  }

  let shapes = fallbackShapes;
  if (walkthrough) {
    const nextStep = walkthrough.steps[walkthrough.stepIndex + 1];
    if (nextStep?.uci && nextStep.uci.length >= 4) {
      shapes = [
        {
          orig: nextStep.uci.slice(0, 2) as Key,
          dest: nextStep.uci.slice(2, 4) as Key,
          brush: walkthrough.kind === 'better' ? 'green' : 'red',
        },
      ];
    } else {
      shapes = [];
    }
  }

  return { fen, lastMoveUci, sideToMove, checkColor, shapes };
}
