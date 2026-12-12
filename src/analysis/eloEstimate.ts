import type { MoveClassification, MoveRating, PlyRecord } from '../types';

export interface PlayerGameGrade {
  elo: number;
  tier: string;
  accuracy: number;
  moveCount: number;
  counts: Record<MoveRating, number>;
}

export interface StoredGameGrade {
  elo: number;
  tier: string;
  accuracy: number;
  updatedAt: string;
}

const GAME_GRADES_STORAGE_KEY = 'lcc-game-grades';

export function getEloTierLabel(elo: number): string {
  if (elo < 500) return 'Beginner';
  if (elo < 800) return 'Novice';
  if (elo < 1100) return 'Casual';
  if (elo < 1400) return 'Intermediate';
  if (elo < 1700) return 'Club';
  if (elo < 2000) return 'Advanced';
  if (elo < 2300) return 'Expert';
  return 'Master';
}

export function getEloTierColor(elo: number): string {
  if (elo < 600) return '#94a3b8';
  if (elo < 1000) return '#38bdf8';
  if (elo < 1400) return '#4ade80';
  if (elo < 1800) return '#a3e635';
  if (elo < 2200) return '#f59e0b';
  return '#f43f5e';
}

/**
 * Estimates single-game performance Elo (rounded to nearest 50, clamped [250, 2650])
 * from per-move win% loss, move accuracy, blunder rate, and best-move rate.
 */
export function computePlayerGameGrade(params: {
  plies: PlyRecord[];
  classifications: Record<number, MoveClassification>;
  side: 'white' | 'black';
  targetDepthPlies?: number;
}): PlayerGameGrade | null {
  const { plies, classifications, side, targetDepthPlies = 18 } = params;

  const counts: Record<MoveRating, number> = {
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };

  let moveCount = 0;
  let accSum = 0;
  let winLossSum = 0;

  for (let i = 1; i < plies.length; i++) {
    const isWhite = i % 2 === 1;
    const mover: 'white' | 'black' = isWhite ? 'white' : 'black';
    if (mover !== side) continue;
    const cls = classifications[plies[i].ply];
    if (!cls) continue;

    moveCount += 1;
    accSum += cls.accuracy;
    // Cap single-move winLoss at 55% so one late desperation move doesn't distort the entire game
    winLossSum += Math.min(55, cls.winLoss);
    counts[cls.rating] += 1;
  }

  if (moveCount === 0) return null;

  const accuracy = accSum / moveCount;
  const avgWinLoss = winLossSum / moveCount;
  const blunderRate = counts.blunder / moveCount;
  const mistakeRate = counts.mistake / moveCount;
  const bestOrExcRate = (counts.best + counts.excellent) / moveCount;

  // Exponential decay curve mapping average win% loss per move to Chess.com-like game ratings
  let rawElo = 2500 * Math.exp(-0.115 * avgWinLoss);
  rawElo -= blunderRate * 360;
  rawElo -= mistakeRate * 110;
  rawElo += bestOrExcRate * 130;

  // Gentle depth normalization so shallow lookahead (e.g. 4 plies) doesn't over-inflate Elo to GM levels
  if (targetDepthPlies <= 4) {
    rawElo *= 0.9;
  } else if (targetDepthPlies <= 8) {
    rawElo *= 0.94;
  } else if (targetDepthPlies <= 12) {
    rawElo *= 0.97;
  }

  const clamped = Math.max(250, Math.min(2650, rawElo));
  const rounded = Math.round(clamped / 50) * 50;

  return {
    elo: rounded,
    tier: getEloTierLabel(rounded),
    accuracy,
    moveCount,
    counts,
  };
}

export function loadStoredGameGrades(): Record<string, StoredGameGrade> {
  try {
    const raw = window.localStorage.getItem(GAME_GRADES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredGameGrade>) : {};
  } catch {
    return {};
  }
}

export function saveStoredGameGrade(gameId: string, grade: PlayerGameGrade): Record<string, StoredGameGrade> {
  const existing = loadStoredGameGrades();
  const next: Record<string, StoredGameGrade> = {
    ...existing,
    [gameId]: {
      elo: grade.elo,
      tier: grade.tier,
      accuracy: Math.round(grade.accuracy * 10) / 10,
      updatedAt: new Date().toISOString(),
    },
  };
  try {
    window.localStorage.setItem(GAME_GRADES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}
