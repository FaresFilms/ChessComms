import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Play,
  RotateCcw,
  Sparkles,
  Swords,
  Target,
  Trophy,
  X,
  Zap,
} from 'lucide-react';
import { computeDests, uciMoveToSan } from '../analysis/chessHelpers';
import { formatEval } from '../analysis/classify';
import type { RecordedGame } from '../analysis/gamesClient';
import { playMoveSound, playSound } from '../analysis/sounds';
import type { MoveClassification, PlyRecord, PositionAnalysis } from '../types';
import { ChessBoard, type BoardBadge } from './ChessBoard';

type ReelBoardMode = 'try' | 'blunder' | 'punish' | 'better' | 'solved';

interface ReelMistakeItem {
  ply: number;
  moveNumber: number;
  playedSan: string;
  playedUci: string;
  rating: 'blunder' | 'mistake';
  winLoss: number;
  beforeFen: string;
  afterFen: string;
  evalBefore: string;
  evalAfter: string;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  betterAfterFen: string | null;
  punishUci: string | null;
  punishSan: string | null;
  punishAfterFen: string | null;
}

function applyUci(fen: string, uci: string | null | undefined): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const m = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
    });
    return m ? chess.fen() : null;
  } catch {
    return null;
  }
}

interface BlunderReelModalProps {
  open: boolean;
  onClose: () => void;
  game: RecordedGame;
  plies: PlyRecord[];
  analyses: Record<number, PositionAnalysis>;
  classifications: Record<number, MoveClassification>;
  onJumpToPly: (ply: number) => void;
}

export function BlunderReelModal({
  open,
  onClose,
  game,
  plies,
  analyses,
  classifications,
  onJumpToPly,
}: BlunderReelModalProps) {
  const [index, setIndex] = useState(0);
  const [boardMode, setBoardMode] = useState<ReelBoardMode>('try');
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'warn' | 'info';
    text: string;
  } | null>(null);
  const [solvedPlies, setSolvedPlies] = useState<Set<number>>(() => new Set());
  const [finished, setFinished] = useState(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const items = useMemo<ReelMistakeItem[]>(() => {
    const list: ReelMistakeItem[] = [];
    for (let i = 1; i < plies.length; i++) {
      const curr = plies[i];
      const prev = plies[i - 1];
      if (!curr.uci || !prev) continue;
      const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
      if (mover !== game.playedAs) continue;
      const cls = classifications[curr.ply];
      if (!cls || (cls.rating !== 'blunder' && cls.rating !== 'mistake')) continue;

      const beforeAnalysis = analyses[i - 1];
      const afterAnalysis = analyses[i];
      const bestMoveUci = beforeAnalysis?.bestMove ?? null;
      const bestMoveSan = bestMoveUci ? uciMoveToSan(prev.fen, bestMoveUci) : null;
      const punishUci = afterAnalysis?.bestMove ?? afterAnalysis?.pv?.[0] ?? null;
      const punishSan = punishUci ? uciMoveToSan(curr.fen, punishUci) : null;

      list.push({
        ply: curr.ply,
        moveNumber: Math.ceil(curr.ply / 2),
        playedSan: curr.san ?? curr.uci,
        playedUci: curr.uci,
        rating: cls.rating,
        winLoss: cls.winLoss,
        beforeFen: prev.fen,
        afterFen: curr.fen,
        evalBefore: formatEval(beforeAnalysis?.eval),
        evalAfter: formatEval(afterAnalysis?.eval),
        bestMoveUci,
        bestMoveSan,
        betterAfterFen: applyUci(prev.fen, bestMoveUci),
        punishUci,
        punishSan,
        punishAfterFen: applyUci(curr.fen, punishUci),
      });
    }
    return list;
  }, [plies, analyses, classifications, game.playedAs]);

  // Reset reel when opened or game changes
  useEffect(() => {
    if (!open) return;
    clearTimer();
    setIndex(0);
    setBoardMode('try');
    setFeedback(null);
    setSolvedPlies(new Set());
    setFinished(false);
  }, [open, game.id, clearTimer]);

  const current = items[index] ?? null;

  const goToIndex = useCallback(
    (nextIdx: number) => {
      clearTimer();
      if (nextIdx >= items.length) {
        setFinished(true);
        playSound('notify', { volume: 0.85 });
        return;
      }
      const clamped = Math.max(0, Math.min(items.length - 1, nextIdx));
      setFinished(false);
      setIndex(clamped);
      setBoardMode('try');
      setFeedback(null);
    },
    [items.length, clearTimer],
  );

  const handleUserRetryMove = useCallback(
    (from: string, to: string) => {
      if (!current || boardMode !== 'try') return;
      clearTimer();

      let moveResult: ReturnType<Chess['move']> | null = null;
      try {
        const chess = new Chess(current.beforeFen);
        moveResult = chess.move({ from, to, promotion: 'q' });
      } catch {
        return;
      }
      if (!moveResult) return;

      const playedUci = `${moveResult.from}${moveResult.to}${moveResult.promotion ?? ''}`;
      const isExactBest =
        current.bestMoveUci !== null &&
        playedUci.slice(0, 4) === current.bestMoveUci.slice(0, 4);
      const isCheckmate = moveResult.san.includes('#');
      const isSameBlunder = playedUci.slice(0, 4) === current.playedUci.slice(0, 4);

      if (isExactBest || isCheckmate) {
        playMoveSound({ san: moveResult.san });
        playSound('notify', { volume: 0.8, playbackRate: 1.15 });
        setBoardMode('solved');
        setSolvedPlies((prev) => new Set(prev).add(current.ply));
        setFeedback({
          kind: 'success',
          text: `Nailed it! ${moveResult.san} was Stockfish’s #1 move instead of ${current.playedSan}.`,
        });
        return;
      }

      if (isSameBlunder) {
        playSound('error', { volume: 0.7 });
        setBoardMode('blunder');
        setFeedback({
          kind: 'warn',
          text: `That’s the exact ${current.rating} you played (${current.playedSan})! Click "Watch Punishment" to see why it loses, or try another move.`,
        });
        return;
      }

      playMoveSound({ san: moveResult.san });
      setFeedback({
        kind: 'info',
        text: `${moveResult.san} is a different move — keep looking for Stockfish’s strongest reply, or click "Show Better Move" (${current.bestMoveSan ?? '?'}).`,
      });
    },
    [current, boardMode, clearTimer],
  );

  const replayBlunder = useCallback(() => {
    if (!current) return;
    clearTimer();
    setBoardMode('try');
    timerRef.current = window.setTimeout(() => {
      setBoardMode('blunder');
      playMoveSound({ san: current.playedSan });
    }, 450);
  }, [current, clearTimer]);

  const boardState = useMemo(() => {
    if (!current) {
      return {
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        lastMoveUci: null as string | null,
        badge: null as BoardBadge | null,
        shapes: [] as DrawShape[],
        canMove: false,
        dests: undefined as Map<Key, Key[]> | undefined,
      };
    }

    if (boardMode === 'blunder') {
      const shapes: DrawShape[] = [];
      if (current.playedUci.length >= 4) {
        shapes.push({
          orig: current.playedUci.slice(2, 4) as Key,
          brush: 'red',
        });
      }
      if (current.punishUci && current.punishUci.length >= 4) {
        shapes.push({
          orig: current.punishUci.slice(0, 2) as Key,
          dest: current.punishUci.slice(2, 4) as Key,
          brush: 'red',
        });
      }
      return {
        fen: current.afterFen,
        lastMoveUci: current.playedUci,
        badge: {
          key: current.playedUci.slice(2, 4),
          rating: current.rating,
          san: current.playedSan,
        },
        shapes,
        canMove: false,
        dests: undefined,
      };
    }

    if (boardMode === 'punish' && current.punishAfterFen) {
      const shapes: DrawShape[] =
        current.punishUci && current.punishUci.length >= 4
          ? [
              {
                orig: current.punishUci.slice(0, 2) as Key,
                dest: current.punishUci.slice(2, 4) as Key,
                brush: 'red',
              },
            ]
          : [];
      return {
        fen: current.punishAfterFen,
        lastMoveUci: current.punishUci,
        badge: null,
        shapes,
        canMove: false,
        dests: undefined,
      };
    }

    if ((boardMode === 'better' || boardMode === 'solved') && current.betterAfterFen) {
      const shapes: DrawShape[] =
        current.bestMoveUci && current.bestMoveUci.length >= 4
          ? [
              {
                orig: current.bestMoveUci.slice(0, 2) as Key,
                dest: current.bestMoveUci.slice(2, 4) as Key,
                brush: 'green',
              },
            ]
          : [];
      return {
        fen: current.betterAfterFen,
        lastMoveUci: current.bestMoveUci,
        badge:
          current.bestMoveUci && current.bestMoveUci.length >= 4
            ? ({
                key: current.bestMoveUci.slice(2, 4),
                rating: 'best',
                san: current.bestMoveSan,
              } as BoardBadge)
            : null,
        shapes,
        canMove: false,
        dests: undefined,
      };
    }

    // Default: 'try' mode (position BEFORE blunder, interactive drag & drop enabled!)
    return {
      fen: current.beforeFen,
      lastMoveUci: null,
      badge: null,
      shapes: [],
      canMove: true,
      dests: computeDests(current.beforeFen),
    };
  }, [current, boardMode]);

  if (!open) return null;

  const opponent = game.playedAs === 'white' ? game.black : game.white;

  return (
    <div className="blunder-reel-backdrop" role="dialog" aria-modal="true">
      <div className="blunder-reel-modal">
        <div className="blunder-reel-header">
          <div className="blunder-reel-title">
            <Zap size={18} className="reel-icon" />
            <div>
              <strong>Blunder Reel vs {opponent}</strong>
              <span className="blunder-reel-sub">
                {items.length === 0
                  ? 'No blunders or mistakes found in this game!'
                  : finished
                    ? `Completed all ${items.length} mistakes`
                    : `Mistake ${index + 1} of ${items.length} • Fixed ${solvedPlies.size}/${items.length}`}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="btn-ghost-sm"
            onClick={onClose}
            aria-label="Close Blunder Reel"
          >
            <X size={18} />
          </button>
        </div>

        {items.length === 0 ? (
          <div className="blunder-reel-done">
            <Trophy size={36} className="reel-trophy" />
            <h3>Clean Game!</h3>
            <p>
              Stockfish found zero blunders or mistakes for you in this game. Keep playing like
              this!
            </p>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Back to Analysis
            </button>
          </div>
        ) : finished ? (
          <div className="blunder-reel-done">
            <Trophy size={38} className="reel-trophy" />
            <h3>Blunder Reel Complete!</h3>
            <p>
              You reviewed all <strong>{items.length}</strong> mistakes from this game and solved{' '}
              <strong>
                {solvedPlies.size} / {items.length}
              </strong>{' '}
              on the board.
            </p>
            <div className="blunder-reel-done-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setSolvedPlies(new Set());
                  goToIndex(0);
                }}
              >
                <RotateCcw size={14} />
                <span>Replay Reel</span>
              </button>
              <button type="button" className="btn btn-primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : current ? (
          <div className="blunder-reel-body">
            {/* Progress Bar */}
            <div className="blunder-reel-progress">
              <div
                className="blunder-reel-progress-fill"
                style={{ width: `${Math.round(((index + 1) / items.length) * 100)}%` }}
              />
            </div>

            <div className="blunder-reel-grid">
              <div className="blunder-reel-board-col">
                <ChessBoard
                  fen={boardState.fen}
                  orientation={game.playedAs}
                  lastMoveUci={boardState.lastMoveUci}
                  bestMoveUci={null}
                  showBestMoveArrow={false}
                  badge={boardState.badge}
                  commentaryShapes={boardState.shapes}
                  enableBoardInput={boardState.canMove}
                  movableColor={boardState.canMove ? game.playedAs : undefined}
                  dests={boardState.dests}
                  onMove={handleUserRetryMove}
                />
              </div>

              <div className="blunder-reel-info-col">
                <div className="reel-prompt-card">
                  <div className="reel-prompt-badges">
                    <span className={`reel-rating-pill ${current.rating}`}>
                      {current.rating === 'blunder' ? 'BLUNDER' : 'MISTAKE'} (-
                      {Math.round(current.winLoss)}%)
                    </span>
                    <span className="reel-move-pill">
                      Move {current.moveNumber} ({current.evalBefore} → {current.evalAfter})
                    </span>
                  </div>

                  <h4 className="reel-prompt-heading">
                    You played <strong>{current.playedSan}</strong> here. Find a better move!
                  </h4>
                  <p className="reel-prompt-hint">
                    Drag a piece on the board to fix this mistake, or watch what went wrong below.
                  </p>
                </div>

                {feedback && (
                  <div className={`reel-feedback reel-feedback-${feedback.kind}`}>
                    {feedback.kind === 'success' && <CheckCircle2 size={15} />}
                    <span>{feedback.text}</span>
                  </div>
                )}

                <div className="reel-action-grid">
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${boardMode === 'try' ? 'btn-active' : ''}`}
                    onClick={() => {
                      clearTimer();
                      setBoardMode('try');
                      setFeedback(null);
                    }}
                  >
                    <Target size={14} />
                    <span>Try on Board</span>
                  </button>

                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${boardMode === 'blunder' ? 'btn-active' : ''}`}
                    onClick={replayBlunder}
                  >
                    <Play size={14} />
                    <span>My Blunder ({current.playedSan})</span>
                  </button>

                  {current.punishAfterFen && (
                    <button
                      type="button"
                      className={`btn btn-secondary btn-sm ${boardMode === 'punish' ? 'btn-active' : ''}`}
                      onClick={() => {
                        clearTimer();
                        setBoardMode('punish');
                        playMoveSound({ san: current.punishSan, isOpponent: true });
                      }}
                    >
                      <Swords size={14} />
                      <span>Punish ({current.punishSan})</span>
                    </button>
                  )}

                  {current.betterAfterFen && (
                    <button
                      type="button"
                      className={`btn btn-secondary btn-sm ${boardMode === 'better' ? 'btn-active' : ''}`}
                      onClick={() => {
                        clearTimer();
                        setBoardMode('better');
                        playMoveSound({ san: current.bestMoveSan });
                      }}
                    >
                      <Sparkles size={14} />
                      <span>Better ({current.bestMoveSan})</span>
                    </button>
                  )}
                </div>

                <div className="reel-nav-footer">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={index <= 0}
                    onClick={() => goToIndex(index - 1)}
                  >
                    <ChevronLeft size={15} />
                    <span>Prev</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      onClose();
                      onJumpToPly(current.ply);
                    }}
                  >
                    <ExternalLink size={13} />
                    <span>Full Analysis</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => goToIndex(index + 1)}
                  >
                    <span>{index === items.length - 1 ? 'Finish' : 'Next Mistake'}</span>
                    <ChevronRight size={15} />
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
