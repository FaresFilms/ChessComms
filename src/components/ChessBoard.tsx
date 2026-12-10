import { useEffect, useRef } from 'react';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import '../chesscom-theme.css';
import { RATING_META } from '../analysis/classify';
import type { MoveRating } from '../types';
import { BoardFrame } from './BoardFrame';

export interface BoardBadge {
  key: string;
  rating: MoveRating;
  san: string | null;
}

interface ChessBoardProps {
  fen: string;
  orientation: 'white' | 'black';
  lastMoveUci: string | null;
  bestMoveUci: string | null;
  showBestMoveArrow: boolean;
  badge: BoardBadge | null;
  enableBoardInput?: boolean;
  movableColor?: 'white' | 'black' | 'both';
  dests?: Map<Key, Key[]>;
  checkColor?: 'white' | 'black' | boolean;
  hintMoveUci?: string | null;
  commentaryShapes?: DrawShape[];
  onMove?: (from: string, to: string) => void;
  pendingPromotion?: { from: string; to: string } | null;
  onSelectPromotion?: (piece: 'q' | 'r' | 'b' | 'n') => void;
}

function uciToKeys(uci: string | null): [Key, Key] | undefined {
  if (!uci || uci.length < 4) return undefined;
  return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
}

export function ChessBoard({
  fen,
  orientation,
  lastMoveUci,
  bestMoveUci,
  showBestMoveArrow,
  badge,
  enableBoardInput = false,
  movableColor,
  dests,
  checkColor = false,
  hintMoveUci = null,
  commentaryShapes,
  onMove,
  pendingPromotion = null,
  onSelectPromotion,
}: ChessBoardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);
  const prevFenRef = useRef<string>(fen);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  useEffect(() => {
    if (!containerRef.current) return;
    const api = Chessground(containerRef.current, {
      fen,
      orientation,
      viewOnly: false,
      coordinates: false,
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
      movable: {
        free: false,
        color: enableBoardInput ? movableColor : undefined,
        dests: enableBoardInput ? (dests ?? new Map()) : new Map(),
        showDests: true,
        events: {
          after: (orig, dest) => {
            onMoveRef.current?.(orig, dest);
          },
        },
      },
      drawable: {
        enabled: true,
        visible: true,
        eraseOnClick: true,
        autoShapes: [],
        brushes: {
          green: { key: 'g', color: '#15781B', opacity: 1, lineWidth: 10 },
          red: { key: 'r', color: '#dc2626', opacity: 0.95, lineWidth: 9 },
          blue: { key: 'b', color: '#003088', opacity: 1, lineWidth: 10 },
          yellow: { key: 'y', color: '#e68f00', opacity: 1, lineWidth: 10 },
          orange: { key: 'o', color: '#f97316', opacity: 0.95, lineWidth: 9 },
        },
      },
    });
    apiRef.current = api;

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        api.redrawAll();
      });
    });
    ro.observe(containerRef.current);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      api.destroy();
      apiRef.current = null;
    };
  }, [enableBoardInput]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;

    const lastMove = uciToKeys(lastMoveUci);
    const autoShapes: DrawShape[] = commentaryShapes ? [...commentaryShapes] : [];
    if (hintMoveUci && hintMoveUci.length >= 4) {
      autoShapes.push({
        orig: hintMoveUci.slice(0, 2) as Key,
        dest: hintMoveUci.slice(2, 4) as Key,
        brush: 'blue',
      });
    }
    if (
      showBestMoveArrow &&
      bestMoveUci &&
      bestMoveUci.length >= 4 &&
      bestMoveUci !== hintMoveUci
    ) {
      autoShapes.push({
        orig: bestMoveUci.slice(0, 2) as Key,
        dest: bestMoveUci.slice(2, 4) as Key,
        brush: 'green',
      });
    }

    const turn = fen.split(' ')[1] === 'b' ? 'black' : 'white';

    api.set({
      fen,
      orientation,
      viewOnly: false,
      turnColor: turn,
      check: checkColor,
      lastMove,
      movable: {
        free: false,
        color: enableBoardInput ? movableColor : undefined,
        dests: enableBoardInput ? (dests ?? new Map()) : new Map(),
        showDests: true,
        events: {
          after: (orig, dest) => {
            onMoveRef.current?.(orig, dest);
          },
        },
      },
      drawable: {
        enabled: true,
        visible: true,
        eraseOnClick: true,
        autoShapes,
      },
    });
    if (prevFenRef.current !== fen) {
      prevFenRef.current = fen;
      api.setShapes([]);
    }
  }, [
    fen,
    orientation,
    lastMoveUci,
    bestMoveUci,
    showBestMoveArrow,
    enableBoardInput,
    movableColor,
    dests,
    checkColor,
    hintMoveUci,
    commentaryShapes,
  ]);

  const badgeMeta = badge ? RATING_META[badge.rating] : null;

  return (
    <BoardFrame orientation={orientation}>
      <div className="board-shell">
        <div ref={containerRef} className="cg-wrap board-canvas" />
        {badge && badgeMeta && (
          <div
            key={badge.key}
            className="board-rating-toast"
            style={{
              backgroundColor: '#121620',
              borderColor: badgeMeta.border,
              boxShadow: `0 12px 32px rgba(0,0,0,0.55), 0 0 20px ${badgeMeta.bg}`,
            }}
          >
            <span
              className="board-rating-symbol"
              style={{ backgroundColor: badgeMeta.color, color: '#0b0e14' }}
            >
              {badgeMeta.symbol}
            </span>
            <div className="board-rating-text">
              <span className="board-rating-label" style={{ color: badgeMeta.color }}>
                {badgeMeta.label} {badgeMeta.symbol}
              </span>
              {badge.san && <span className="board-rating-san">{badge.san}</span>}
            </div>
          </div>
        )}

        {pendingPromotion && onSelectPromotion && (
          <div className="promo-overlay">
            <div className="promo-card">
              <span className="promo-title">Promote to:</span>
              <div className="promo-options">
                {(
                  [
                    ['q', 'Queen', '♕'],
                    ['r', 'Rook', '♖'],
                    ['b', 'Bishop', '♗'],
                    ['n', 'Knight', '♘'],
                  ] as const
                ).map(([code, label, icon]) => (
                  <button
                    key={code}
                    type="button"
                    className="promo-btn"
                    onClick={() => onSelectPromotion(code)}
                  >
                    <span className="promo-glyph">{icon}</span>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </BoardFrame>
  );
}
