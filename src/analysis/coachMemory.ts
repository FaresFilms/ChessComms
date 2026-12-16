import { Chess, type Color, type Square } from 'chess.js';
import { uciMoveToSan, uciPvToSan } from './chessHelpers';
import { formatEval } from './classify';
import { computePlayerGameGrade } from './eloEstimate';
import type { RecordedGame } from './gamesClient';
import type {
  MoveClassification,
  MoveRating,
  PlyRecord,
  PositionAnalysis,
} from '../types';

export type MistakePatternTag =
  | 'hung-piece'
  | 'missed-free-piece'
  | 'king-uncastled'
  | 'early-queen'
  | 'f-pawn-weakness'
  | 'missed-check-or-mate'
  | 'bad-trade'
  | 'tactical-blunder';

export const PATTERN_TAG_LABELS: Record<MistakePatternTag, string> = {
  'hung-piece': 'Left a Piece Undefended / Hanging',
  'missed-free-piece': 'Missed Capturing an Opponent’s Piece',
  'king-uncastled': 'King Stuck Uncastled in the Center',
  'early-queen': 'Early Queen Move Before Developing Minor Pieces',
  'f-pawn-weakness': 'Weakened the f-Pawn / King Diagonal',
  'missed-check-or-mate': 'Missed a Forcing Check or Checkmate',
  'bad-trade': 'Unfavorable Material Trade',
  'tactical-blunder': 'Walked Into a Tactic (Fork / Pin / Attack)',
};

export interface RecordedMistakeDetail {
  ply: number;
  moveNumber: number;
  san: string;
  rating: 'inaccuracy' | 'mistake' | 'blunder';
  phase: 'opening' | 'middlegame' | 'endgame';
  winLoss: number;
  evalBefore: string;
  evalAfter: string;
  beforeFen?: string;
  afterFen?: string;
  playedUci?: string;
  betterMoveUci?: string | null;
  betterMoveSan: string | null;
  refutationUci?: string | null;
  refutationLineSan: string | null;
  tags: MistakePatternTag[];
}

export interface GameCoachProfile {
  gameId: string;
  accountUsername?: string;
  white: string;
  black: string;
  playedAs: 'white' | 'black';
  result: string;
  outcome: 'win' | 'loss' | 'draw';
  moveCount: number;
  playedAt: string;
  estimatedElo: number;
  accuracy: number;
  counts: Record<MoveRating, number>;
  phaseErrors: {
    opening: number;
    middlegame: number;
    endgame: number;
  };
  topMistakes: RecordedMistakeDetail[];
  analyzedAt: string;
}

const STORAGE_KEY = 'lcc-personal-coach-profiles';
const ACCOUNTS_KEY = 'lcc-coach-accounts';
const ACTIVE_ACCOUNT_KEY = 'lcc-coach-active-account';

export function normalizeAccountKey(username: string): string {
  return username.trim().toLowerCase();
}

export function loadCoachAccounts(): string[] {
  try {
    const raw = window.localStorage.getItem(ACCOUNTS_KEY);
    let list: string[] = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
      }
    }
    const legacyUser = window.localStorage.getItem('lcc-chesscom-user')?.trim();
    if (legacyUser && !list.some((u) => u.toLowerCase() === legacyUser.toLowerCase())) {
      list = [legacyUser, ...list];
    }
    return list;
  } catch {
    return [];
  }
}

export function persistCoachAccounts(accounts: string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of accounts) {
    const t = raw.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(t);
  }
  try {
    window.localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
  return clean;
}

export function getActiveCoachAccount(): string | null {
  try {
    const active = window.localStorage.getItem(ACTIVE_ACCOUNT_KEY)?.trim();
    if (active) return active;
    const accounts = loadCoachAccounts();
    return accounts[0] ?? null;
  } catch {
    return null;
  }
}

export function setActiveCoachAccount(username: string | null): void {
  try {
    if (username && username.trim()) {
      window.localStorage.setItem(ACTIVE_ACCOUNT_KEY, username.trim());
    } else {
      window.localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getGamePerspectiveForAccount(
  game: RecordedGame,
  accountUsername: string | null,
): 'white' | 'black' | null {
  if (!accountUsername) return game.playedAs;
  const target = normalizeAccountKey(accountUsername);
  if (game.white.trim().toLowerCase() === target) return 'white';
  if (game.black.trim().toLowerCase() === target) return 'black';
  return null;
}

export function getProfileStorageKey(gameId: string, accountUsername?: string | null): string {
  const acc = accountUsername ? normalizeAccountKey(accountUsername) : 'default';
  return `${acc}::${gameId}`;
}

const PIECE_VAL: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

function detectMistakeTags(params: {
  beforeFen: string;
  afterFen: string;
  playedUci: string;
  moveNumber: number;
  mover: 'white' | 'black';
  betterMoveSan: string | null;
}): MistakePatternTag[] {
  const { beforeFen, afterFen, playedUci, moveNumber, mover, betterMoveSan } = params;
  const tags = new Set<MistakePatternTag>();
  const myColor: Color = mover === 'white' ? 'w' : 'b';
  const oppColor: Color = mover === 'white' ? 'b' : 'w';

  try {
    const before = new Chess(beforeFen);
    const after = new Chess(afterFen);
    const fromSq = playedUci.slice(0, 2) as Square;
    const toSq = playedUci.slice(2, 4) as Square;
    const movedPiece = before.get(fromSq);
    const capturedPiece = before.get(toSq);

    // 1. Check if moved piece landed attacked & undefended (or attacked by lower-value piece)
    const afterPiece = after.get(toSq);
    if (afterPiece && afterPiece.type !== 'k') {
      const attackers = after.attackers(toSq, oppColor);
      const defenders = after.attackers(toSq, myColor);
      if (attackers.length > 0 && defenders.length === 0) {
        tags.add('hung-piece');
      } else if (
        attackers.some((sq) => {
          const att = after.get(sq);
          return att && PIECE_VAL[att.type] < PIECE_VAL[afterPiece.type];
        })
      ) {
        tags.add('hung-piece');
      }
    }

    // 2. Check if any OTHER friendly non-pawn piece is now undefended and attacked
    for (const row of after.board()) {
      for (const cell of row) {
        if (!cell || cell.color !== myColor || cell.type === 'p' || cell.type === 'k') {
          continue;
        }
        const att = after.attackers(cell.square, oppColor);
        const def = after.attackers(cell.square, myColor);
        if (att.length > 0 && def.length === 0) {
          tags.add('hung-piece');
        }
      }
    }

    // 3. Bad trade (captured a lower-value piece on a defended square)
    if (
      movedPiece &&
      capturedPiece &&
      PIECE_VAL[movedPiece.type] > PIECE_VAL[capturedPiece.type] &&
      after.attackers(toSq, oppColor).length > 0
    ) {
      tags.add('bad-trade');
    }

    // 4. Missed free piece / capture or missed check / checkmate
    if (betterMoveSan) {
      if (betterMoveSan.includes('#') || betterMoveSan.includes('+')) {
        tags.add('missed-check-or-mate');
      }
      if (betterMoveSan.includes('x')) {
        tags.add('missed-free-piece');
      }
    }

    // 5. Early queen move (before move 8)
    if (movedPiece?.type === 'q' && moveNumber <= 8) {
      tags.add('early-queen');
    }

    // 6. Early f-pawn push weakening the king diagonal
    if (
      movedPiece?.type === 'p' &&
      fromSq.startsWith('f') &&
      moveNumber <= 12
    ) {
      tags.add('f-pawn-weakness');
    }

    // 7. King still uncastled in center past move 10
    if (moveNumber >= 10 && moveNumber <= 22) {
      const homeKingSq: Square = mover === 'white' ? 'e1' : 'e8';
      const k = after.get(homeKingSq);
      if (k && k.type === 'k' && k.color === myColor) {
        tags.add('king-uncastled');
      }
    }
  } catch {
    // ignore invalid fen
  }

  if (tags.size === 0) {
    tags.add('tactical-blunder');
  }

  return Array.from(tags);
}

function getGamePhase(moveNumber: number): 'opening' | 'middlegame' | 'endgame' {
  if (moveNumber <= 10) return 'opening';
  if (moveNumber <= 25) return 'middlegame';
  return 'endgame';
}

export function buildGameCoachProfile(params: {
  game: RecordedGame;
  plies: PlyRecord[];
  analyses: Record<number, PositionAnalysis>;
  classifications: Record<number, MoveClassification>;
  targetDepthPlies: number;
  accountUsername?: string | null;
}): GameCoachProfile | null {
  const { game, plies, analyses, classifications, targetDepthPlies, accountUsername } = params;
  const effectiveSide =
    (accountUsername && getGamePerspectiveForAccount(game, accountUsername)) ||
    game.playedAs;
  const grade = computePlayerGameGrade({
    plies,
    classifications,
    side: effectiveSide,
    targetDepthPlies,
  });
  if (!grade || grade.moveCount < 2) return null;

  const won =
    (game.result === '1-0' && effectiveSide === 'white') ||
    (game.result === '0-1' && effectiveSide === 'black');
  const lost =
    (game.result === '1-0' && effectiveSide === 'black') ||
    (game.result === '0-1' && effectiveSide === 'white');
  const outcome: 'win' | 'loss' | 'draw' = won ? 'win' : lost ? 'loss' : 'draw';

  const phaseErrors = { opening: 0, middlegame: 0, endgame: 0 };
  const candidateMistakes: RecordedMistakeDetail[] = [];

  for (let i = 1; i < plies.length; i++) {
    const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
    if (mover !== effectiveSide) continue;
    const curr = plies[i];
    const before = plies[i - 1];
    const beforeA = analyses[i - 1];
    const afterA = analyses[i];
    const cls = classifications[curr.ply];
    if (!curr.uci || !before || !beforeA?.final || !afterA?.final || !cls) continue;

    if (
      cls.rating === 'blunder' ||
      cls.rating === 'mistake' ||
      cls.rating === 'inaccuracy'
    ) {
      const moveNumber = Math.floor((i - 1) / 2) + 1;
      const phase = getGamePhase(moveNumber);
      if (cls.rating === 'blunder' || cls.rating === 'mistake') {
        phaseErrors[phase] += 1;
      }

      const betterMoveUci = beforeA.bestMove ?? null;
      const betterMoveSan = betterMoveUci
        ? uciMoveToSan(before.fen, betterMoveUci)
        : null;
      const refutationUci = afterA.pv?.[0] ?? afterA.bestMove ?? null;
      const refutationLineSan = uciPvToSan(curr.fen, afterA.pv, 4);
      const tags = detectMistakeTags({
        beforeFen: before.fen,
        afterFen: curr.fen,
        playedUci: curr.uci,
        moveNumber,
        mover,
        betterMoveSan,
      });

      candidateMistakes.push({
        ply: curr.ply,
        moveNumber,
        san: curr.san ?? curr.uci,
        rating: cls.rating,
        phase,
        winLoss: Math.round(cls.winLoss * 10) / 10,
        evalBefore: formatEval(beforeA.eval),
        evalAfter: formatEval(afterA.eval),
        beforeFen: before.fen,
        afterFen: curr.fen,
        playedUci: curr.uci,
        betterMoveUci,
        betterMoveSan,
        refutationUci,
        refutationLineSan,
        tags,
      });
    }
  }

  candidateMistakes.sort((a, b) => {
    const rank = (r: string) => (r === 'blunder' ? 3 : r === 'mistake' ? 2 : 1);
    return rank(b.rating) - rank(a.rating) || b.winLoss - a.winLoss;
  });

  return {
    gameId: game.id,
    accountUsername: accountUsername?.trim() || (effectiveSide === 'white' ? game.white : game.black),
    white: game.white,
    black: game.black,
    playedAs: effectiveSide,
    result: game.result,
    outcome,
    moveCount: game.moveCount,
    playedAt: game.playedAt || game.recordedAt,
    estimatedElo: grade.elo,
    accuracy: Math.round(grade.accuracy * 10) / 10,
    counts: grade.counts,
    phaseErrors,
    topMistakes: candidateMistakes.slice(0, 7),
    analyzedAt: new Date().toISOString(),
  };
}

export function loadCoachProfiles(): Record<string, GameCoachProfile> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, GameCoachProfile>)
      : {};
  } catch {
    return {};
  }
}

export function saveCoachProfile(
  profile: GameCoachProfile,
): Record<string, GameCoachProfile> {
  const existing = loadCoachProfiles();
  const key = getProfileStorageKey(profile.gameId, profile.accountUsername);
  const next = { ...existing, [key]: profile };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function findProfileForAccountGame(
  profilesMap: Record<string, GameCoachProfile>,
  gameId: string,
  accountUsername: string | null,
): GameCoachProfile | undefined {
  if (accountUsername) {
    const keyed = profilesMap[getProfileStorageKey(gameId, accountUsername)];
    if (keyed) return keyed;
  }
  // Fallback for legacy unkeyed profiles if account matches
  const legacy = profilesMap[gameId];
  if (legacy) {
    if (!accountUsername) return legacy;
    const target = normalizeAccountKey(accountUsername);
    const owner = legacy.playedAs === 'white' ? legacy.white : legacy.black;
    if (owner.trim().toLowerCase() === target) return legacy;
  }
  return undefined;
}

export interface AggregatedCoachStats {
  totalGames: number;
  wins: number;
  losses: number;
  draws: number;
  avgElo: number | null;
  avgAccuracy: number | null;
  blundersPerGame: number;
  mistakesPerGame: number;
  phaseTotals: { opening: number; middlegame: number; endgame: number };
  topPatterns: Array<{
    tag: MistakePatternTag;
    label: string;
    occurrences: number;
    gameCount: number;
  }>;
}

export function aggregateCoachStats(
  profiles: GameCoachProfile[],
): AggregatedCoachStats {
  const totalGames = profiles.length;
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let eloSum = 0;
  let accSum = 0;
  let blunders = 0;
  let mistakes = 0;
  const phaseTotals = { opening: 0, middlegame: 0, endgame: 0 };
  const patternOcc = new Map<MistakePatternTag, number>();
  const patternGames = new Map<MistakePatternTag, Set<string>>();

  for (const p of profiles) {
    if (p.outcome === 'win') wins += 1;
    else if (p.outcome === 'loss') losses += 1;
    else draws += 1;

    eloSum += p.estimatedElo;
    accSum += p.accuracy;
    blunders += p.counts.blunder ?? 0;
    mistakes += p.counts.mistake ?? 0;
    phaseTotals.opening += p.phaseErrors.opening;
    phaseTotals.middlegame += p.phaseErrors.middlegame;
    phaseTotals.endgame += p.phaseErrors.endgame;

    for (const m of p.topMistakes) {
      for (const tag of m.tags) {
        patternOcc.set(tag, (patternOcc.get(tag) ?? 0) + 1);
        let set = patternGames.get(tag);
        if (!set) {
          set = new Set();
          patternGames.set(tag, set);
        }
        set.add(p.gameId);
      }
    }
  }

  const topPatterns = Array.from(patternOcc.entries())
    .map(([tag, occurrences]) => ({
      tag,
      label: PATTERN_TAG_LABELS[tag],
      occurrences,
      gameCount: patternGames.get(tag)?.size ?? 0,
    }))
    .sort((a, b) => b.gameCount - a.gameCount || b.occurrences - a.occurrences);

  return {
    totalGames,
    wins,
    losses,
    draws,
    avgElo: totalGames > 0 ? Math.round(eloSum / totalGames / 50) * 50 : null,
    avgAccuracy: totalGames > 0 ? Math.round((accSum / totalGames) * 10) / 10 : null,
    blundersPerGame: totalGames > 0 ? Math.round((blunders / totalGames) * 10) / 10 : 0,
    mistakesPerGame: totalGames > 0 ? Math.round((mistakes / totalGames) * 10) / 10 : 0,
    phaseTotals,
    topPatterns,
  };
}
