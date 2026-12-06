export type EvalScore =
  | { type: 'cp'; value: number }
  | { type: 'mate'; value: number; mateWinner?: 'white' | 'black' };

export interface PositionAnalysis {
  ply: number;
  fen: string;
  eval: EvalScore;
  bestMove: string | null;
  pv?: string[];
  depth: number;
  final: boolean;
}

export type MoveRating =
  | 'best'
  | 'excellent'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

export interface MoveClassification {
  rating: MoveRating;
  winLoss: number;
  accuracy: number;
}

export interface PlyRecord {
  ply: number;
  fen: string;
  uci: string | null;
  san: string | null;
  wc?: number;
  bc?: number;
}

export interface PlayerInfo {
  name: string;
  title?: string;
  rating?: number;
  ratingDiff?: number;
}

export interface GameMeta {
  id: string;
  speed?: string;
  perf?: string;
  variant?: string;
  rated?: boolean;
  white: PlayerInfo;
  black: PlayerInfo;
  status?: { id: number; name: string };
  winner?: 'white' | 'black';
}

export type StreamState =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'finished'
  | 'error';
