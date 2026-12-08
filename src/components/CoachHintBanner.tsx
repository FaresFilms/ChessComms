import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import {
  AI_MODEL_LABELS,
  fetchAiHint,
  getCachedAiHint,
  getHintCacheKey,
  type AiCoachModel,
  type AiHintParams,
} from '../analysis/aiCommentary';

interface CoachHintBannerProps {
  fen: string;
  sideToMove: 'white' | 'black';
  bestMoveSan: string | null;
  bestLineSan: string | null;
  evalText: string;
  aiModel: AiCoachModel;
  exactHintVisible: boolean;
  onShowExactHint: () => void;
}

export function CoachHintBanner({
  fen,
  sideToMove,
  bestMoveSan,
  bestLineSan,
  evalText,
  aiModel,
  exactHintVisible,
  onShowExactHint,
}: CoachHintBannerProps) {
  const hintParams: AiHintParams | null = bestMoveSan
    ? {
        model: aiModel,
        fen,
        sideToMove,
        bestMoveSan,
        bestLineSan,
        evalText,
      }
    : null;
  const cacheKey = hintParams ? getHintCacheKey(hintParams) : '';

  const latestParamsRef = useRef<AiHintParams | null>(hintParams);
  latestParamsRef.current = hintParams;

  const [retryCount, setRetryCount] = useState(0);
  const [state, setState] = useState<{
    key: string;
    text: string | null;
    loading: boolean;
  }>(() => {
    if (!hintParams) return { key: '', text: null, loading: true };
    const cached = getCachedAiHint(hintParams);
    return { key: cacheKey, text: cached, loading: !cached };
  });

  useEffect(() => {
    const params = latestParamsRef.current;
    if (!params || !cacheKey) {
      setState({ key: '', text: null, loading: true });
      return;
    }

    const cached = getCachedAiHint(params);
    if (cached) {
      setState({ key: cacheKey, text: cached, loading: false });
      return;
    }

    const controller = new AbortController();
    setState({ key: cacheKey, text: null, loading: true });

    void fetchAiHint(params, controller.signal).then((text) => {
      if (controller.signal.aborted) return;
      setState({ key: cacheKey, text, loading: false });
    });

    return () => {
      controller.abort();
    };
  }, [cacheKey, retryCount]);

  const activeText = state.key === cacheKey ? state.text : null;
  const isLoading = !bestMoveSan || (state.key === cacheKey ? state.loading : true);

  return (
    <div className="practice-coach-hint-banner">
      <div className="coach-hint-header">
        <span className="coach-hint-title">
          <Sparkles size={14} />
          <span>Coach Hint ({AI_MODEL_LABELS[aiModel]})</span>
        </span>
        {!exactHintVisible && (
          <button
            type="button"
            className="coach-hint-reveal-btn"
            onClick={onShowExactHint}
          >
            Show exact move
          </button>
        )}
      </div>
      {isLoading ? (
        <p className="coach-hint-body">Coach is looking at the board...</p>
      ) : activeText ? (
        <p className="coach-hint-body">{activeText}</p>
      ) : (
        <div className="walkthrough-header">
          <p className="coach-hint-body">Coach hint unavailable right now.</p>
          <button
            type="button"
            className="coach-hint-reveal-btn"
            onClick={() => setRetryCount((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
