import { Eye } from 'lucide-react';
import { RATING_META } from '../analysis/classify';
import type { MoveCommentary } from '../analysis/commentary';

interface CommentaryCardProps {
  commentary: MoveCommentary;
  viewingBeforeMove: boolean;
  onInspectBefore: () => void;
  onBackToAfter: () => void;
}

export function CommentaryCard({
  commentary,
  viewingBeforeMove,
  onInspectBefore,
  onBackToAfter,
}: CommentaryCardProps) {
  const meta = RATING_META[commentary.rating];

  return (
    <div
      className="commentary-card"
      style={{
        borderColor: meta.border,
        backgroundColor: meta.bg,
      }}
    >
      <div className="coach-feedback-top">
        <span className="coach-rating-badge" style={{ color: meta.color }}>
          {meta.label} {meta.symbol}
        </span>
        <span className="coach-move-tag">
          {commentary.moveNumber}
          {commentary.mover === 'white' ? '.' : '...'} {commentary.san}
        </span>
        <span className="coach-winloss">
          {commentary.evalBeforeText} → {commentary.evalAfterText}
        </span>
      </div>

      <p className="commentary-why">{commentary.why}</p>

      {commentary.betterMove && (
        <div className="commentary-better">
          <span className="commentary-better-title">Better:</span>{' '}
          <span>{commentary.betterMove}</span>
          {commentary.betterLineSan && (
            <code className="commentary-pv">{commentary.betterLineSan}</code>
          )}
        </div>
      )}

      {commentary.refutationLineSan &&
        (commentary.rating === 'inaccuracy' ||
          commentary.rating === 'mistake' ||
          commentary.rating === 'blunder') && (
          <div className="commentary-refutation">
            <span>Punishment:</span>{' '}
            <code className="commentary-pv">{commentary.refutationLineSan}</code>
          </div>
        )}

      {commentary.followUpNote && (
        <p className="commentary-followup">{commentary.followUpNote}</p>
      )}

      {commentary.betterMove && (
        <div className="commentary-footer">
          <button
            type="button"
            className="commentary-inspect-btn"
            onClick={viewingBeforeMove ? onBackToAfter : onInspectBefore}
          >
            <Eye size={13} />
            <span>
              {viewingBeforeMove
                ? 'Back to Current Position'
                : 'Preview Better Move on Board'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
