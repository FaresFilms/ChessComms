export interface GradingSettings {
  beginnerMode: boolean;
  lookaheadMoves: number; // 1..8 full moves ahead (default: 2 => 4 plies)
}

const BEGINNER_MODE_KEY = 'lcc-beginner-mode';
const LOOKAHEAD_MOVES_KEY = 'lcc-lookahead-moves';

export const DEFAULT_LOOKAHEAD_MOVES = 2;
export const MIN_LOOKAHEAD_MOVES = 1;
export const MAX_LOOKAHEAD_MOVES = 8;
export const FULL_ENGINE_DEPTH = 18;

export function clampLookaheadMoves(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_LOOKAHEAD_MOVES;
  return Math.max(MIN_LOOKAHEAD_MOVES, Math.min(MAX_LOOKAHEAD_MOVES, Math.round(val)));
}

export function loadGradingSettings(): GradingSettings {
  try {
    const rawBeginner = window.localStorage.getItem(BEGINNER_MODE_KEY);
    // Default Beginner Mode to ON (true) unless user explicitly turned it off
    const beginnerMode = rawBeginner === null ? true : rawBeginner !== 'false';
    const rawMoves = Number(window.localStorage.getItem(LOOKAHEAD_MOVES_KEY));
    const lookaheadMoves = rawMoves
      ? clampLookaheadMoves(rawMoves)
      : DEFAULT_LOOKAHEAD_MOVES;
    return { beginnerMode, lookaheadMoves };
  } catch {
    return {
      beginnerMode: true,
      lookaheadMoves: DEFAULT_LOOKAHEAD_MOVES,
    };
  }
}

export function persistGradingSettings(settings: GradingSettings): void {
  try {
    window.localStorage.setItem(BEGINNER_MODE_KEY, String(settings.beginnerMode));
    window.localStorage.setItem(
      LOOKAHEAD_MOVES_KEY,
      String(clampLookaheadMoves(settings.lookaheadMoves)),
    );
  } catch {
    // ignore storage errors
  }
}

/**
 * Converts user-facing "moves ahead" setting into Stockfish search depth in plies (half-moves).
 * Example (Default = 2 moves ahead => 4 plies):
 *   1. Player's move
 *   2. Opponent's response
 *   3. Player's follow-up response
 *   4. Opponent's response to that follow-up
 */
export function getTargetPliesDepth(settings: GradingSettings): number {
  if (!settings.beginnerMode) {
    return FULL_ENGINE_DEPTH;
  }
  return clampLookaheadMoves(settings.lookaheadMoves) * 2;
}

export function describeLookaheadHorizon(settings: GradingSettings): string {
  if (!settings.beginnerMode) {
    return `Full Master Engine (depth ${FULL_ENGINE_DEPTH}, ~9 moves ahead)`;
  }
  const m = clampLookaheadMoves(settings.lookaheadMoves);
  if (m === 1) {
    return 'Your move + opponent’s immediate reply (2 half-moves)';
  }
  return `Your move + ${m} responses ahead (${m * 2} half-moves)`;
}
