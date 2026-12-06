import type { EvalScore, MoveClassification, MoveRating, PositionAnalysis } from '../types';

export interface RatingVisual {
  label: string;
  symbol: string;
  color: string;
  bg: string;
  border: string;
}

export const RATING_META: Record<MoveRating, RatingVisual> = {
  best: {
    label: 'Best',
    symbol: '★',
    color: '#10b981',
    bg: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.5)',
  },
  excellent: {
    label: 'Excellent',
    symbol: '!',
    color: '#38bdf8',
    bg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.5)',
  },
  good: {
    label: 'Good',
    symbol: '✓',
    color: '#a3e635',
    bg: 'rgba(163, 230, 53, 0.14)',
    border: 'rgba(163, 230, 53, 0.45)',
  },
  inaccuracy: {
    label: 'Inaccuracy',
    symbol: '?!',
    color: '#facc15',
    bg: 'rgba(250, 204, 21, 0.16)',
    border: 'rgba(250, 204, 21, 0.55)',
  },
  mistake: {
    label: 'Mistake',
    symbol: '?',
    color: '#fb923c',
    bg: 'rgba(251, 146, 60, 0.18)',
    border: 'rgba(251, 146, 60, 0.6)',
  },
  blunder: {
    label: 'Blunder',
    symbol: '??',
    color: '#ef4444',
    bg: 'rgba(239, 68, 68, 0.22)',
    border: 'rgba(239, 68, 68, 0.65)',
  },
};

/**
 * Convert White-perspective EvalScore to White's winning percentage [0, 100]
 * using Lichess's winning chances formula.
 */
export function evalToWhiteWinPct(evalScore: EvalScore): number {
  if (evalScore.type === 'mate') {
    if (evalScore.value > 0 || evalScore.mateWinner === 'white') return 100;
    if (evalScore.value < 0 || evalScore.mateWinner === 'black') return 0;
    return 50;
  }
  const cp = Math.max(-4000, Math.min(4000, evalScore.value));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/**
 * Format White-perspective EvalScore for display (+1.3, -0.8, 0.0, M3, -M2, #).
 */
export function formatEval(evalScore: EvalScore | undefined): string {
  if (!evalScore) return '0.0';
  if (evalScore.type === 'mate') {
    if (evalScore.value === 0) {
      return evalScore.mateWinner === 'black' ? '-#' : '#';
    }
    return evalScore.value > 0 ? `M${evalScore.value}` : `-M${Math.abs(evalScore.value)}`;
  }
  const pawns = evalScore.value / 100;
  if (Math.abs(pawns) < 0.05) return '0.0';
  return pawns > 0 ? `+${pawns.toFixed(1)}` : pawns.toFixed(1);
}

/**
 * Classify a move by comparing winning chances before and after the move.
 */
export function classifyMove(
  uci: string,
  mover: 'white' | 'black',
  before: PositionAnalysis,
  after: PositionAnalysis,
): MoveClassification {
  const winBeforeWhite = evalToWhiteWinPct(before.eval);
  const winAfterWhite = evalToWhiteWinPct(after.eval);

  const winBefore = mover === 'white' ? winBeforeWhite : 100 - winBeforeWhite;
  const winAfter = mover === 'white' ? winAfterWhite : 100 - winAfterWhite;
  const winLoss = Math.max(0, winBefore - winAfter);

  let rating: MoveRating;
  if (before.bestMove && uci === before.bestMove) {
    rating = 'best';
  } else if (winLoss < 2) {
    rating = 'excellent';
  } else if (winLoss < 5) {
    rating = 'good';
  } else if (winLoss < 10) {
    rating = 'inaccuracy';
  } else if (winLoss < 20) {
    rating = 'mistake';
  } else {
    rating = 'blunder';
  }

  // Lichess-style per-move accuracy curve derived from win% loss
  const accuracy = Math.max(
    0,
    Math.min(100, 103.1668 * Math.exp(-0.04354 * winLoss) - 3.1669),
  );

  return { rating, winLoss, accuracy };
}
