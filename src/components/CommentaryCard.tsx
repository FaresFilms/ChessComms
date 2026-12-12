import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Eye,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AI_MODEL_LABELS,
  fetchAiCommentary,
  getCachedAiCommentary,
  getCommentaryCacheKey,
  type AiCoachModel,
  type AiCommentaryResult,
} from '../analysis/aiCommentary';
import { RATING_META } from '../analysis/classify';
import type {
  ActiveWalkthrough,
  MoveCommentary,
  WalkthroughStep,
} from '../analysis/commentary';

interface CommentaryCardProps {
  commentary: MoveCommentary;
  aiModel: AiCoachModel;
  lookaheadMoves?: number | null;
  walkthrough: ActiveWalkthrough | null;
  onStartWalkthrough: (
    kind: 'better' | 'punishment',
    steps: WalkthroughStep[],
  ) => void;
  onStepWalkthrough: (stepIndex: number) => void;
  onExitWalkthrough: () => void;
}

export function CommentaryCard({
  commentary,
  aiModel,
  lookaheadMoves = null,
  walkthrough,
  onStartWalkthrough,
  onStepWalkthrough,
  onExitWalkthrough,
}: CommentaryCardProps) {
  const meta = RATING_META[commentary.rating];
  const cacheKey = getCommentaryCacheKey(commentary, aiModel, lookaheadMoves);
  const latestCommentaryRef = useRef(commentary);
  latestCommentaryRef.current = commentary;

  const [retryCount, setRetryCount] = useState(0);
  const [aiState, setAiState] = useState<{
    key: string;
    result: AiCommentaryResult | null;
    loading: boolean;
  }>(() => {
    const cached = getCachedAiCommentary(commentary, aiModel, lookaheadMoves);
    return { key: cacheKey, result: cached, loading: !cached };
  });

  useEffect(() => {
    const current = latestCommentaryRef.current;
    const cached = getCachedAiCommentary(current, aiModel, lookaheadMoves);
    if (cached) {
      setAiState({ key: cacheKey, result: cached, loading: false });
      return;
    }

    const controller = new AbortController();
    setAiState({ key: cacheKey, result: null, loading: true });

    void fetchAiCommentary(
      current,
      aiModel,
      controller.signal,
      lookaheadMoves,
    ).then((res) => {
      if (controller.signal.aborted) return;
      setAiState({ key: cacheKey, result: res, loading: false });
    });

    return () => {
      controller.abort();
    };
  }, [cacheKey, aiModel, lookaheadMoves, retryCount]);

  const activeAi = aiState.key === cacheKey ? aiState.result : null;
  const aiLoading = aiState.key === cacheKey ? aiState.loading : true;
  const modelLabel = AI_MODEL_LABELS[aiModel];
  const isErrorTier =
    commentary.rating === 'inaccuracy' ||
    commentary.rating === 'mistake' ||
    commentary.rating === 'blunder';
  const showBetter =
    commentary.rating !== 'best' && Boolean(activeAi?.betterMove);

  const hasPunishmentWalkthrough =
    isErrorTier && commentary.punishmentWalkthrough.length > 1;
  const hasBetterWalkthrough =
    commentary.rating !== 'best' && commentary.betterWalkthrough.length > 1;
  const isWalkthroughActive = walkthrough?.targetPly === commentary.ply;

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
        <div className="walkthrough-header">
          <p className="commentary-error">AI commentary unavailable right now.</p>
          <button
            type="button"
            className="coach-hint-reveal-btn"
            onClick={() => setRetryCount((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}

      {activeAi?.lesson && (
        <a
          href={activeAi.lesson.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="commentary-lesson-pill"
          title={`${activeAi.lesson.sourceTitle} — Click to watch video`}
        >
          <BookOpen size={12} />
          <span>
            Lesson #{activeAi.lesson.number}: {activeAi.lesson.title}
          </span>
        </a>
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

      {commentary.refutationLineSan && isErrorTier && (
        <div className="commentary-refutation">
          <span>Punishment:</span>{' '}
          <code className="commentary-pv">{commentary.refutationLineSan}</code>
        </div>
      )}

      {commentary.followUpNote && (
        <p className="commentary-followup">{commentary.followUpNote}</p>
      )}

      {isWalkthroughActive && walkthrough ? (
        <div
          className={`commentary-walkthrough-box ${
            walkthrough.kind === 'punishment'
              ? 'walkthrough-kind-punishment'
              : 'walkthrough-kind-better'
          }`}
        >
          <div className="walkthrough-header">
            <span className="walkthrough-title">
              {walkthrough.kind === 'punishment'
                ? 'Punishment Walkthrough'
                : 'Better Line Walkthrough'}
            </span>
            <span className="walkthrough-counter">
              Step {walkthrough.stepIndex} / {walkthrough.steps.length - 1}
            </span>
            <button
              type="button"
              className="walkthrough-exit-btn"
              onClick={onExitWalkthrough}
            >
              <X size={12} />
              <span>Back to Game</span>
            </button>
          </div>

          <div className="walkthrough-chips">
            {walkthrough.steps.map((step, idx) => (
              <button
                key={`${idx}-${step.san ?? 'start'}`}
                type="button"
                className={`walkthrough-chip ${
                  walkthrough.stepIndex === idx ? 'walkthrough-chip-active' : ''
                }`}
                onClick={() => onStepWalkthrough(idx)}
              >
                {idx === 0 ? 'Start' : `${idx}. ${step.san}`}
              </button>
            ))}
          </div>

          <div className="walkthrough-controls">
            <button
              type="button"
              className="walkthrough-nav-btn"
              disabled={walkthrough.stepIndex <= 0}
              onClick={() => onStepWalkthrough(walkthrough.stepIndex - 1)}
            >
              <ChevronLeft size={14} />
              <span>Prev</span>
            </button>
            <button
              type="button"
              className="walkthrough-nav-btn"
              disabled={walkthrough.stepIndex >= walkthrough.steps.length - 1}
              onClick={() => onStepWalkthrough(walkthrough.stepIndex + 1)}
            >
              <span>Next</span>
              <ChevronRight size={14} />
            </button>

            {walkthrough.kind === 'punishment' && hasBetterWalkthrough && (
              <button
                type="button"
                className="walkthrough-switch-btn"
                onClick={() =>
                  onStartWalkthrough('better', commentary.betterWalkthrough)
                }
              >
                <ArrowLeftRight size={12} />
                <span>Switch to Better Line</span>
              </button>
            )}

            {walkthrough.kind === 'better' && hasPunishmentWalkthrough && (
              <button
                type="button"
                className="walkthrough-switch-btn"
                onClick={() =>
                  onStartWalkthrough('punishment', commentary.punishmentWalkthrough)
                }
              >
                <ArrowLeftRight size={12} />
                <span>Switch to Punishment</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        (hasPunishmentWalkthrough || hasBetterWalkthrough) && (
          <div className="commentary-footer">
            {hasPunishmentWalkthrough && (
              <button
                type="button"
                className="commentary-inspect-btn commentary-btn-punishment"
                onClick={() =>
                  onStartWalkthrough('punishment', commentary.punishmentWalkthrough)
                }
              >
                <Play size={13} />
                <span>Play Out Punishment</span>
              </button>
            )}
            {hasBetterWalkthrough && (
              <button
                type="button"
                className="commentary-inspect-btn commentary-btn-better"
                onClick={() =>
                  onStartWalkthrough('better', commentary.betterWalkthrough)
                }
              >
                <Eye size={13} />
                <span>Play Out Better Line</span>
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
}
