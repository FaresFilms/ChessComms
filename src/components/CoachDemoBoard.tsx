import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Play,
  RotateCcw,
  Sparkles,
  Swords,
} from 'lucide-react';
import type { CoachVisualDemo } from '../analysis/aiCommentary';
import {
  findProfileForAccountGame,
  getGamePerspectiveForAccount,
  type GameCoachProfile,
} from '../analysis/coachMemory';
import { parsePgnToPlies, type RecordedGame } from '../analysis/gamesClient';
import { playMoveSound } from '../analysis/sounds';
import type { MoveRating } from '../types';
import { ChessBoard, type BoardBadge } from './ChessBoard';

type DemoStage = 'before' | 'after' | 'better' | 'punish';

interface ResolvedDemoPosition {
  game: RecordedGame;
  ply: number;
  moveNumber: number;
  opponent: string;
  orientation: 'white' | 'black';
  beforeFen: string;
  afterFen: string;
  playedUci: string | null;
  playedSan: string | null;
  betterMoveUci: string | null;
  betterMoveSan: string | null;
  betterAfterFen: string | null;
  refutationUci: string | null;
  refutationSan: string | null;
  punishAfterFen: string | null;
  rating: MoveRating | null;
}

function applyUciToFen(fen: string, uci: string | null | undefined): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length >= 5 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
    });
    return move ? chess.fen() : null;
  } catch {
    return null;
  }
}

function uciToShape(uci: string, brush: string): DrawShape | null {
  if (!uci || uci.length < 4) return null;
  const orig = uci.slice(0, 2) as Key;
  const dest = uci.slice(2, 4) as Key;
  if (orig === dest) return null;
  return { orig, dest, brush };
}

interface CoachDemoBoardProps {
  demos: CoachVisualDemo[];
  activeIndex: number;
  onChangeIndex: (index: number) => void;
  games: RecordedGame[];
  profilesMap: Record<string, GameCoachProfile>;
  accountUsername: string | null;
  onOpenGameAtPly: (gameId: string, ply: number) => void;
}

export function CoachDemoBoard({
  demos,
  activeIndex,
  onChangeIndex,
  games,
  profilesMap,
  accountUsername,
  onOpenGameAtPly,
}: CoachDemoBoardProps) {
  const safeIndex = demos.length > 0 ? Math.max(0, Math.min(activeIndex, demos.length - 1)) : 0;
  const activeDemo = demos[safeIndex] ?? null;

  const [stage, setStage] = useState<DemoStage>('after');
  const [isAnimating, setIsAnimating] = useState(false);
  const animTimerRef = useRef<number | null>(null);

  const clearAnimTimer = useCallback(() => {
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    setIsAnimating(false);
  }, []);

  useEffect(() => {
    return () => clearAnimTimer();
  }, [clearAnimTimer]);

  // Resolve real grounded board positions from local PGN / profile (never trusting LLM FENs)
  const resolved = useMemo<ResolvedDemoPosition | null>(() => {
    if (!activeDemo) return null;
    const game = games.find((g) => g.id === activeDemo.gameId);
    if (!game) return null;

    const profile = findProfileForAccountGame(profilesMap, game.id, accountUsername);
    const perspective = getGamePerspectiveForAccount(game, accountUsername);
    const orientation: 'white' | 'black' =
      perspective ?? profile?.playedAs ?? game.playedAs ?? 'white';
    const profileOpponent = profile
      ? profile.playedAs === 'white'
        ? profile.black
        : profile.white
      : null;
    const gameOpponent = orientation === 'white' ? game.black : game.white;
    const opponent =
      gameOpponent || activeDemo.opponent || profileOpponent || 'Opponent';

    const mistake =
      profile?.topMistakes.find((m) => m.ply === activeDemo.ply) ??
      profile?.topMistakes.find((m) => m.moveNumber === activeDemo.moveNumber) ??
      null;

    let beforeFen = mistake?.beforeFen ?? null;
    let afterFen = mistake?.afterFen ?? null;
    let playedUci = mistake?.playedUci ?? null;
    let playedSan = mistake?.san ?? null;
    let ply = mistake?.ply ?? activeDemo.ply;

    if (!beforeFen || !afterFen) {
      try {
        const { plies } = parsePgnToPlies(game.pgn);
        if (plies.length > 1) {
          const clampedPly = Math.max(1, Math.min(ply, plies.length - 1));
          ply = clampedPly;
          beforeFen = plies[clampedPly - 1]?.fen ?? plies[0].fen;
          afterFen = plies[clampedPly]?.fen ?? beforeFen;
          playedUci = playedUci ?? plies[clampedPly]?.uci ?? null;
          playedSan = playedSan ?? plies[clampedPly]?.san ?? null;
        }
      } catch {
        // Ignore malformed PGN
      }
    }

    if (!beforeFen || !afterFen) return null;

    const betterMoveUci = mistake?.betterMoveUci ?? null;
    const betterMoveSan = mistake?.betterMoveSan ?? null;
    const refutationUci = mistake?.refutationUci ?? null;
    const refutationSan = mistake?.refutationLineSan
      ? mistake.refutationLineSan.split(/\s+/)[0] ?? null
      : null;

    const betterAfterFen = applyUciToFen(beforeFen, betterMoveUci);
    const punishAfterFen = applyUciToFen(afterFen, refutationUci);

    return {
      game,
      ply,
      moveNumber: mistake?.moveNumber ?? activeDemo.moveNumber ?? Math.ceil(ply / 2),
      opponent,
      orientation,
      beforeFen,
      afterFen,
      playedUci,
      playedSan,
      betterMoveUci,
      betterMoveSan,
      betterAfterFen,
      refutationUci,
      refutationSan,
      punishAfterFen,
      rating: mistake?.rating ?? null,
    };
  }, [activeDemo, games, profilesMap, accountUsername]);

  const triggerReplay = useCallback(
    (playSoundEffect = true) => {
      clearAnimTimer();
      if (!resolved) return;
      setStage('before');
      setIsAnimating(true);
      animTimerRef.current = window.setTimeout(() => {
        setStage('after');
        setIsAnimating(false);
        if (playSoundEffect) {
          playMoveSound({ san: resolved.playedSan });
        }
      }, 550);
    },
    [clearAnimTimer, resolved],
  );

  // Auto-animate whenever the selected demo changes
  useEffect(() => {
    clearAnimTimer();
    if (!activeDemo || !resolved) return;
    if (activeDemo.showStage === 'before') {
      setStage('before');
      return;
    }
    if (activeDemo.showStage === 'after') {
      setStage('after');
      return;
    }
    // Default 'animate': show before -> play user's move -> show arrows & circles
    setStage('before');
    setIsAnimating(true);
    animTimerRef.current = window.setTimeout(() => {
      setStage('after');
      setIsAnimating(false);
    }, 520);
  }, [activeDemo, resolved, clearAnimTimer]);

  // Compute current board FEN, last move highlight, badge, and commentary shapes
  const boardView = useMemo(() => {
    if (!resolved || !activeDemo) {
      return {
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        orientation: 'white' as const,
        lastMoveUci: null as string | null,
        badge: null as BoardBadge | null,
        shapes: [] as DrawShape[],
      };
    }

    const aiShapes: DrawShape[] = activeDemo.annotations.map((ann) =>
      ann.type === 'circle'
        ? { orig: ann.from as Key, brush: ann.color }
        : { orig: ann.from as Key, dest: ann.to as Key, brush: ann.color },
    );

    if (stage === 'before') {
      const shapes: DrawShape[] = [];
      if (resolved.betterMoveUci) {
        const s = uciToShape(resolved.betterMoveUci, 'green');
        if (s) shapes.push(s);
      }
      return {
        fen: resolved.beforeFen,
        orientation: resolved.orientation,
        lastMoveUci: null,
        badge: null,
        shapes,
      };
    }

    if (stage === 'better' && resolved.betterAfterFen) {
      const shapes: DrawShape[] = [];
      if (resolved.betterMoveUci) {
        const s = uciToShape(resolved.betterMoveUci, 'green');
        if (s) shapes.push(s);
      }
      return {
        fen: resolved.betterAfterFen,
        orientation: resolved.orientation,
        lastMoveUci: resolved.betterMoveUci,
        badge:
          resolved.betterMoveUci && resolved.betterMoveUci.length >= 4
            ? ({
                key: resolved.betterMoveUci.slice(2, 4),
                rating: 'best',
                san: resolved.betterMoveSan,
              } as BoardBadge)
            : null,
        shapes,
      };
    }

    if (stage === 'punish' && resolved.punishAfterFen) {
      const shapes: DrawShape[] = [];
      if (resolved.refutationUci) {
        const s = uciToShape(resolved.refutationUci, 'red');
        if (s) shapes.push(s);
      }
      return {
        fen: resolved.punishAfterFen,
        orientation: resolved.orientation,
        lastMoveUci: resolved.refutationUci,
        badge: null,
        shapes,
      };
    }

    // Default stage === 'after' (user's move played + DeepSeek's circles & arrows)
    const fallbackShapes: DrawShape[] = [];
    if (aiShapes.length === 0) {
      if (resolved.refutationUci) {
        const s = uciToShape(resolved.refutationUci, 'red');
        if (s) fallbackShapes.push(s);
      }
      if (resolved.betterMoveUci) {
        const s = uciToShape(resolved.betterMoveUci, 'green');
        if (s) fallbackShapes.push(s);
      }
      if (resolved.playedUci && resolved.playedUci.length >= 4) {
        fallbackShapes.push({
          orig: resolved.playedUci.slice(2, 4) as Key,
          brush: 'red',
        });
      }
    }

    const badge: BoardBadge | null =
      resolved.rating && resolved.playedUci && resolved.playedUci.length >= 4
        ? {
            key: resolved.playedUci.slice(2, 4),
            rating: resolved.rating,
            san: resolved.playedSan,
          }
        : null;

    return {
      fen: resolved.afterFen,
      orientation: resolved.orientation,
      lastMoveUci: resolved.playedUci,
      badge,
      shapes: aiShapes.length > 0 ? aiShapes : fallbackShapes,
    };
  }, [resolved, activeDemo, stage]);

  if (!activeDemo || !resolved) {
    return (
      <div className="coach-demo-card coach-demo-empty">
        <div className="coach-demo-header">
          <div className="coach-demo-title-group">
            <Sparkles size={15} />
            <strong>Interactive Coach Board</strong>
          </div>
          <span className="coach-demo-sub">Visual Proof Mode</span>
        </div>
        <div className="coach-demo-board-shell">
          <ChessBoard
            fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
            orientation="white"
            lastMoveUci={null}
            bestMoveUci={null}
            showBestMoveArrow={false}
            badge={null}
          />
        </div>
        <p className="coach-demo-empty-hint">
          Ask your coach to <strong>&ldquo;Prove it — show me where I hang pieces&rdquo;</strong> or
          click <strong>Show on Board</strong> on any habit below. Your coach will replay the exact
          move with arrows &amp; circles!
        </p>
      </div>
    );
  }

  return (
    <div className="coach-demo-card">
      <div className="coach-demo-header">
        <div className="coach-demo-title-group">
          <span className="coach-demo-pill">
            Move {resolved.moveNumber} vs {resolved.opponent}
          </span>
          <strong className="coach-demo-title">{activeDemo.title}</strong>
        </div>

        {demos.length > 1 && (
          <div className="coach-demo-pager">
            <button
              type="button"
              className="btn-ghost-sm"
              disabled={safeIndex <= 0}
              onClick={() => onChangeIndex(safeIndex - 1)}
              title="Previous example"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="coach-demo-page-num">
              {safeIndex + 1} / {demos.length}
            </span>
            <button
              type="button"
              className="btn-ghost-sm"
              disabled={safeIndex >= demos.length - 1}
              onClick={() => onChangeIndex(safeIndex + 1)}
              title="Next example"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>

      <div className="coach-demo-board-shell">
        <ChessBoard
          fen={boardView.fen}
          orientation={boardView.orientation}
          lastMoveUci={boardView.lastMoveUci}
          bestMoveUci={null}
          showBestMoveArrow={false}
          badge={boardView.badge}
          commentaryShapes={boardView.shapes}
        />
      </div>

      {/* Interactive playback & comparison controls */}
      <div className="coach-demo-controls">
        <button
          type="button"
          className="btn-secondary coach-demo-ctrl-btn"
          onClick={() => triggerReplay(true)}
          disabled={isAnimating}
          title="Replay your move from before to after"
        >
          <Play size={13} />
          {isAnimating ? 'Playing...' : 'Replay'}
        </button>

        <button
          type="button"
          className={`coach-demo-stage-btn ${stage === 'before' ? 'active' : ''}`}
          onClick={() => {
            clearAnimTimer();
            setStage('before');
          }}
        >
          <RotateCcw size={12} />
          Before
        </button>

        <button
          type="button"
          className={`coach-demo-stage-btn ${stage === 'after' ? 'active' : ''}`}
          onClick={() => {
            clearAnimTimer();
            setStage('after');
          }}
        >
          Your Move{resolved.playedSan ? ` (${resolved.playedSan})` : ''}
        </button>

        {resolved.betterAfterFen && (
          <button
            type="button"
            className={`coach-demo-stage-btn better ${stage === 'better' ? 'active' : ''}`}
            onClick={() => {
              clearAnimTimer();
              setStage('better');
              playMoveSound({ san: resolved.betterMoveSan });
            }}
          >
            <Sparkles size={12} />
            Better{resolved.betterMoveSan ? ` (${resolved.betterMoveSan})` : ''}
          </button>
        )}

        {resolved.punishAfterFen && (
          <button
            type="button"
            className={`coach-demo-stage-btn punish ${stage === 'punish' ? 'active' : ''}`}
            onClick={() => {
              clearAnimTimer();
              setStage('punish');
              playMoveSound({ san: resolved.refutationSan, isOpponent: true });
            }}
          >
            <Swords size={12} />
            Punish{resolved.refutationSan ? ` (${resolved.refutationSan})` : ''}
          </button>
        )}
      </div>

      {/* Caption & direct link into ChessComms Analyze Games */}
      <div className="coach-demo-footer">
        {activeDemo.caption && <p className="coach-demo-caption">{activeDemo.caption}</p>}

        <div className="coach-demo-legend-row">
          <div className="coach-demo-legend">
            <span className="legend-dot red" /> Danger / Blunder
            <span className="legend-dot green" /> Better Move
            <span className="legend-dot yellow" /> Key Square
          </div>
          <button
            type="button"
            className="btn-primary coach-demo-open-btn"
            onClick={() => onOpenGameAtPly(resolved.game.id, resolved.ply)}
          >
            <ExternalLink size={13} />
            Open Full Game (Move {resolved.moveNumber})
          </button>
        </div>
      </div>
    </div>
  );
}
