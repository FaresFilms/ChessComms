import { useEffect, useState } from 'react';
import { Eye, Sparkles } from 'lucide-react';
import {
  AI_MODEL_LABELS,
  fetchAiCommentary,
  getCachedAiCommentary,
  getCommentaryCacheKey,
  type AiCoachModel,
  type AiCommentaryResult,
} from '../analysis/aiCommentary';
import { RATING_META } from '../analysis/classify';
import type { MoveCommentary } from '../analysis/commentary';

interface CommentaryCardProps {
  commentary: MoveCommentary;
  aiModel: AiCoachModel;
  viewingBeforeMove: boolean;
  onInspectBefore: () => void;
  onBackToAfter: () => void;
}

export function CommentaryCard({
  commentary,
  aiModel,
  viewingBeforeMove,
  onInspectBefore,
  onBackToAfter,
}: CommentaryCardProps) {
  const meta = RATING_META[commentary.rating];
  const cacheKey = getCommentaryCacheKey(commentary, aiModel);
  const [aiState, setAiState] = useState<{
    key: string;
    result: AiCommentaryResult | null;
    loading: boolean;
  }>(() => {
    const cached = getCachedAiCommentary(commentary, aiModel);
    return { key: cacheKey, result: cached, loading: !cached };
  });

  useEffect(() => {
    const cached = getCachedAiCommentary(commentary, aiModel);
    if (cached) {
      setAiState({ key: cacheKey, result: cached, loading: false });
      return;
    }

    const controller = new AbortController();
    setAiState({ key: cacheKey, result: null, loading: true });

    void fetchAiCommentary(commentary, aiModel, controller.signal).then((res) => {
      if (controller.signal.aborted) return;
      setAiState({ key: cacheKey, result: res, loading: false });
    });

    return () => {
      controller.abort();
    };
  }, [cacheKey, commentary, aiModel]);

  const activeAi = aiState.key === cacheKey ? aiState.result : null;
  const aiLoading = aiState.key === cacheKey ? aiState.loading : true;
  const modelLabel = AI_MODEL_LABELS[aiModel];
  const showBetter =
    commentary.rating !== 'best' && Boolean(activeAi?.betterMove);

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
        <span
          className={`coach-ai-badge ${activeAi ? 'coach-ai-ready' : 'coach-ai-loading'}`}
        >
          <Sparkles size={11} />
          <span>{modelLabel}</span>
        </span>
        <span className="coach-winloss">
          {commentary.evalBeforeText} → {commentary.evalAfterText}
        </span>
      </div>

      {aiLoading ? (
        <p className="commentary-loading">
          DeepSeek {modelLabel} is analyzing this move...
        </p>
      ) : activeAi ? (
        <p className="commentary-why">{activeAi.why}</p>
      ) : (
        <p className="commentary-error">AI commentary unavailable right now.</p>
      )}

      {showBetter && activeAi?.betterMove && (
        <div className="commentary-better">
          <span className="commentary-better-title">Better:</span>{' '}
          <span>{activeAi.betterMove}</span>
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

      {viewingBeforeMove && commentary.previewLineSans.length > 0 && (
        <div className="commentary-preview-legend">
          {commentary.previewLineSans.map((san, idx) => (
            <span key={`${idx}-${san}`} className={`preview-step-chip preview-step-${idx + 1}`}>
              <span className="preview-step-dot" />
              <span>
                {idx + 1}. {san}
              </span>
            </span>
          ))}
        </div>
      )}

      {commentary.rating !== 'best' && Boolean(commentary.betterLineSan || activeAi?.betterMove) && (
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
