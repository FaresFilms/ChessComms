import { useEffect, useRef } from 'react';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from 'lucide-react';
import { RATING_META } from '../analysis/classify';
import type { MoveClassification, PlyRecord } from '../types';

interface MoveListProps {
  plies: PlyRecord[];
  classifications: Record<number, MoveClassification>;
  viewPly: number;
  followingLive: boolean;
  onSelectPly: (ply: number) => void;
}

interface MoveRow {
  moveNumber: number;
  white?: PlyRecord;
  black?: PlyRecord;
}

export function MoveList({
  plies,
  classifications,
  viewPly,
  followingLive,
  onSelectPly,
}: MoveListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  // Build rows from plies[1..N] (ply 0 is starting position)
  const rows: MoveRow[] = [];
  for (let i = 1; i < plies.length; i += 2) {
    rows.push({
      moveNumber: Math.floor((i - 1) / 2) + 1,
      white: plies[i],
      black: plies[i + 1],
    });
  }

  const maxPly = Math.max(0, plies.length - 1);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    if (followingLive) {
      container.scrollTop = container.scrollHeight;
      return;
    }
    const el = activeRef.current;
    if (el) {
      const elTop = el.offsetTop;
      const elBottom = elTop + el.offsetHeight;
      if (elTop < container.scrollTop) {
        container.scrollTop = elTop;
      } else if (elBottom > container.scrollTop + container.clientHeight) {
        container.scrollTop = elBottom - container.clientHeight;
      }
    }
  }, [plies.length, viewPly, followingLive]);

  const renderMoveCell = (record?: PlyRecord) => {
    if (!record) return <div className="move-cell move-empty" />;
    const cls = classifications[record.ply];
    const meta = cls ? RATING_META[cls.rating] : null;
    const isActive = viewPly === record.ply;

    return (
      <button
        type="button"
        ref={isActive ? activeRef : undefined}
        className={`move-cell ${isActive ? 'move-active' : ''}`}
        onClick={() => onSelectPly(record.ply)}
        title={
          meta
            ? `${record.san ?? record.uci ?? ''} — ${meta.label} (${cls.winLoss.toFixed(1)}% win loss)`
            : record.san ?? record.uci ?? ''
        }
      >
        <span className="move-san">{record.san ?? record.uci ?? '...'}</span>
        {meta && (
          <span
            className="move-rating-pill"
            style={{
              color: meta.color,
              backgroundColor: meta.bg,
              borderColor: meta.border,
            }}
          >
            {meta.symbol}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="movelist-card">
      <div className="movelist-header">
        <span>Moves</span>
        <div className="nav-controls">
          <button
            type="button"
            className="nav-btn"
            onClick={() => onSelectPly(0)}
            disabled={viewPly <= 0}
            title="Start (Home)"
          >
            <ChevronFirst size={18} />
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => onSelectPly(Math.max(0, viewPly - 1))}
            disabled={viewPly <= 0}
            title="Previous move (Left Arrow)"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => onSelectPly(Math.min(maxPly, viewPly + 1))}
            disabled={viewPly >= maxPly}
            title="Next move (Right Arrow)"
          >
            <ChevronRight size={18} />
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => onSelectPly(maxPly)}
            disabled={viewPly >= maxPly}
            title="Latest move (End)"
          >
            <ChevronLast size={18} />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="movelist-scroll">
        {rows.length === 0 ? (
          <div className="movelist-empty">Waiting for first move...</div>
        ) : (
          rows.map((row) => (
            <div key={row.moveNumber} className="move-row">
              <span className="move-num">{row.moveNumber}.</span>
              {renderMoveCell(row.white)}
              {renderMoveCell(row.black)}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
