import { Chess } from 'chess.js';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { formatEval, RATING_META } from './classify';
import type {
  EvalScore,
  MoveClassification,
  MoveRating,
  PlyRecord,
  PositionAnalysis,
} from '../types';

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
  evalBeforeText: string;
  evalAfterText: string;
  afterShapes: DrawShape[];
  previewShapes: DrawShape[];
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
  const targetColor = perspective === 'white' ? 'w' : 'b';
  for (const row of board) {
    for (const sq of row) {
      if (!sq) continue;
      const val = PIECE_VALUES[sq.type] ?? 0;
      score += sq.color === targetColor ? val : -val;
    }
  }
  return score;
}

interface PvSummary {
  sans: string[];
  firstMoveDetails: {
    san: string;
    piece: string;
    captured?: string;
    to: string;
    givesCheck: boolean;
    givesMate: boolean;
    isCastle: boolean;
  } | null;
  materialDelta: number;
  endsInMateForSideToMoveStart: boolean;
}

function simulatePv(fen: string, pv: string[], perspective: 'white' | 'black', maxPlies = 4): PvSummary {
  const sans: string[] = [];
  let firstMoveDetails: PvSummary['firstMoveDetails'] = null;
  let endsInMateForSideToMoveStart = false;

  try {
    const chess = new Chess(fen);
    const startMat = getMaterialDiff(chess, perspective);
    const startTurn = chess.turn();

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
      sans.push(move.san);
      if (i === 0) {
        firstMoveDetails = {
          san: move.san,
          piece: PIECE_NAMES[move.piece] ?? 'piece',
          captured: move.captured ? PIECE_NAMES[move.captured] : undefined,
          to: move.to,
          givesCheck: chess.inCheck(),
          givesMate: chess.isCheckmate(),
          isCastle: move.flags.includes('k') || move.flags.includes('q'),
        };
      }
      if (chess.isCheckmate() && move.color === startTurn) {
        endsInMateForSideToMoveStart = true;
        break;
      }
    }

    const endMat = getMaterialDiff(chess, perspective);
    return {
      sans,
      firstMoveDetails,
      materialDelta: endMat - startMat,
      endsInMateForSideToMoveStart,
    };
  } catch {
    return {
      sans: [],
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

function describePlayedMove(beforeFen: string, uci: string) {
  try {
    const chess = new Chess(beforeFen);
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
    return {
      san: move.san,
      piece: PIECE_NAMES[move.piece] ?? 'piece',
      from: move.from,
      to: move.to,
      captured: move.captured ? PIECE_NAMES[move.captured] : undefined,
      givesCheck: chess.inCheck(),
      givesMate: chess.isCheckmate(),
      isCastle: move.flags.includes('k') || move.flags.includes('q'),
      isDevelopingMinor,
      targetsCenter: CENTER_SQUARES.has(move.to),
    };
  } catch {
    return null;
  }
}

function describeRecommendedMove(
  bestSim: PvSummary,
  rating: MoveRating,
): string | null {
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
  if (rating === 'inaccuracy' || rating === 'mistake' || rating === 'blunder') {
    return `${first.san} keeps your pieces active and avoids giving away counterplay.`;
  }
  return `${first.san} was the engine's top choice here.`;
}

export function generateMoveCommentary(params: {
  movePly: number;
  moveRecord: PlyRecord;
  beforeRecord: PlyRecord;
  beforeAnalysis: PositionAnalysis;
  afterAnalysis: PositionAnalysis;
  classification: MoveClassification;
  mover: 'white' | 'black';
}): MoveCommentary | null {
  const {
    movePly,
    moveRecord,
    beforeRecord,
    beforeAnalysis,
    afterAnalysis,
    classification,
    mover,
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

  const bestSim = simulatePv(beforeRecord.fen, beforePv, mover, 3);
  const replySim = simulatePv(moveRecord.fen, afterPv, mover, 4);

  const evalBeforeText = formatEval(beforeAnalysis.eval);
  const evalAfterText = formatEval(afterAnalysis.eval);
  const isGoodTier = rating === 'best' || rating === 'excellent' || rating === 'good';

  let why = '';
  let betterMove: string | null = null;
  let betterLineSan: string | null = null;
  let refutationLineSan: string | null = null;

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

    if (rating !== 'best' && bestSim.sans.length > 0) {
      betterMove = describeRecommendedMove(bestSim, rating);
      if (bestSim.sans.length > 1) {
        betterLineSan = bestSim.sans.join(' ');
      }
    }
  } else {
    // Inaccuracy, Mistake, or Blunder
    const oppReply = replySim.firstMoveDetails;
    if (afterPv.length > 0 && replySim.sans.length > 0) {
      refutationLineSan = replySim.sans.slice(0, 3).join(' ');
    }

    if (isOpponentWinningMate(afterAnalysis.eval, mover)) {
      const mateNum = Math.abs(afterAnalysis.eval.value);
      why = oppReply
        ? `${san} walks into a forced mate${mateNum ? ` in ${mateNum}` : ''} starting with ${oppReply.san}!`
        : `${san} allows a forced checkmate.`;
    } else if (isMoverWinningMate(beforeAnalysis.eval, mover)) {
      why = `${san} misses a forced checkmate you had available on the board.`;
    } else if (oppReply?.captured && replySim.materialDelta <= -1) {
      const lostAmt = Math.abs(replySim.materialDelta);
      const onMovedSquare = oppReply.to === played?.to;
      if (onMovedSquare) {
        why = `${san} puts your ${played?.piece ?? 'piece'} on an unsafe square — ${oppReply.san} captures it for free (losing ~${lostAmt} point${lostAmt === 1 ? '' : 's'}).`;
      } else {
        why = `${san} leaves your ${oppReply.captured} on ${oppReply.to} undefended, allowing ${oppReply.san} to win material.`;
      }
    } else if (replySim.materialDelta <= -1.5 && oppReply) {
      why = `${san} runs into tactical trouble after ${oppReply.san}, costing material (${evalBeforeText} → ${evalAfterText}).`;
    } else if (bestSim.firstMoveDetails?.captured && bestSim.materialDelta >= 1) {
      why = `${san} misses a chance to win a ${bestSim.firstMoveDetails.captured} with ${bestSim.firstMoveDetails.san}.`;
    } else if (oppReply?.givesCheck) {
      why = `${san} weakens your king and lets the opponent seize the initiative with ${oppReply.san} (${evalBeforeText} → ${evalAfterText}).`;
    } else if (oppReply) {
      why = `${san} drops ${classification.winLoss.toFixed(1)}% winning chances (${evalBeforeText} → ${evalAfterText}) and gives the opponent active play with ${oppReply.san}.`;
    } else {
      why = `${san} drops ${classification.winLoss.toFixed(1)}% winning chances (${evalBeforeText} → ${evalAfterText}).`;
    }

    betterMove = describeRecommendedMove(bestSim, rating);
    if (bestSim.sans.length > 0) {
      betterLineSan = bestSim.sans.join(' ');
    }
  }

  // Board highlights scoped strictly to the position they belong to:
  // - previewShapes: shown on ply - 1 (exact board before your move -> green better arrow)
  // - afterShapes: shown on ply (exact board right after your move -> circle + red punishment arrow)
  const afterShapes: DrawShape[] = [];
  const previewShapes: DrawShape[] = [];
  const toSq = moveRecord.uci.slice(2, 4) as Key;
  const circleBrush = isGoodTier
    ? 'green'
    : rating === 'inaccuracy'
      ? 'yellow'
      : 'red';

  afterShapes.push({ orig: toSq, brush: circleBrush });

  if (beforeAnalysis.bestMove && beforeAnalysis.bestMove.length >= 4) {
    previewShapes.push({
      orig: beforeAnalysis.bestMove.slice(0, 2) as Key,
      dest: beforeAnalysis.bestMove.slice(2, 4) as Key,
      brush: 'green',
    });
  }

  if (!isGoodTier && afterPv[0] && afterPv[0].length >= 4) {
    afterShapes.push({
      orig: afterPv[0].slice(0, 2) as Key,
      dest: afterPv[0].slice(2, 4) as Key,
      brush: 'red',
    });
  }

  // Ensure rating exists in RATING_META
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
    evalBeforeText,
    evalAfterText,
    afterShapes,
    previewShapes,
  };
}

export function pickPracticeCommentary(params: {
  plies: PlyRecord[];
  analyses: Record<number, PositionAnalysis>;
  classifications: Record<number, MoveClassification>;
  playerColor: 'white' | 'black';
  viewPly: number;
  followingLive: boolean;
  previewTargetPly: number | null;
}): MoveCommentary | null {
  const {
    plies,
    analyses,
    classifications,
    playerColor,
    viewPly,
    followingLive,
    previewTargetPly,
  } = params;

  let targetPly: number | null = null;

  if (
    previewTargetPly !== null &&
    viewPly === previewTargetPly - 1 &&
    classifications[previewTargetPly]
  ) {
    targetPly = previewTargetPly;
  } else if (!followingLive && viewPly >= 1 && classifications[viewPly]) {
    targetPly = viewPly;
  } else {
    for (let i = plies.length - 1; i >= 1; i--) {
      const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
      if (mover !== playerColor) continue;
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
  });
}
