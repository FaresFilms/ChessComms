import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import type { GameMeta } from '../types';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const ELO_PRESETS = [
  { label: 'Beginner', elo: 600 },
  { label: 'Casual', elo: 1000 },
  { label: 'Club', elo: 1400 },
  { label: 'Strong', elo: 1800 },
  { label: 'Master', elo: 2300 },
] as const;

export function computeDests(fen: string): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  try {
    const chess = new Chess(fen);
    for (const m of chess.moves({ verbose: true })) {
      const from = m.from as Key;
      const to = m.to as Key;
      const existing = dests.get(from);
      if (existing) {
        if (!existing.includes(to)) existing.push(to);
      } else {
        dests.set(from, [to]);
      }
    }
  } catch {
    // ignore invalid fen
  }
  return dests;
}

export function isPromotionMove(fen: string, from: string, to: string): boolean {
  try {
    const chess = new Chess(fen);
    const piece = chess.get(from as Parameters<Chess['get']>[0]);
    if (!piece || piece.type !== 'p') return false;
    return (piece.color === 'w' && to[1] === '8') || (piece.color === 'b' && to[1] === '1');
  } catch {
    return false;
  }
}

export function uciMoveToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return move ? move.san : uci;
  } catch {
    return uci;
  }
}

export function uciPvToSan(
  fen: string,
  pv: string[] | undefined,
  maxPlies = 4,
): string | null {
  if (!pv || pv.length === 0) return null;
  try {
    const chess = new Chess(fen);
    const sans: string[] = [];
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
    }
    return sans.length > 0 ? sans.join(' ') : null;
  } catch {
    return null;
  }
}

export function evalTerminalState(
  chess: Chess,
  mover: 'white' | 'black',
): { status: { id: number; name: string }; winner?: 'white' | 'black' } | undefined {
  if (chess.isCheckmate()) {
    return { status: { id: 30, name: 'mate' }, winner: mover };
  }
  if (chess.isStalemate()) {
    return { status: { id: 32, name: 'stalemate' } };
  }
  if (chess.isDraw()) {
    return { status: { id: 34, name: 'draw' } };
  }
  return undefined;
}

export function formatGameResult(meta: Pick<GameMeta, 'status' | 'winner'>): string {
  const statusName = meta.status?.name ?? 'finished';
  const winnerLabel =
    meta.winner === 'white'
      ? 'White wins'
      : meta.winner === 'black'
        ? 'Black wins'
        : 'Draw';

  switch (statusName) {
    case 'mate':
      return `Checkmate • ${winnerLabel}`;
    case 'resign':
      return `Resignation • ${winnerLabel}`;
    case 'outoftime':
      return `Flagged • ${winnerLabel}`;
    case 'stalemate':
      return 'Stalemate • Draw';
    case 'draw':
      return 'Draw agreed';
    case 'aborted':
      return 'Game aborted';
    default:
      return `${statusName} • ${winnerLabel}`;
  }
}
