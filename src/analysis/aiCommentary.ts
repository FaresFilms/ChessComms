import type { MoveCommentary } from './commentary';

export type AiCoachModel = 'deepseek-flash' | 'deepseek-v4-pro';

export const AI_MODEL_LABELS: Record<AiCoachModel, string> = {
  'deepseek-flash': 'V4.1 Flash',
  'deepseek-v4-pro': 'V4 Pro',
};

export interface RecalledLesson {
  id: string;
  number: number;
  title: string;
  sourceTitle: string;
  sourceUrl: string;
}

export interface AiCommentaryResult {
  why: string;
  betterMove: string | null;
  lesson?: RecalledLesson | null;
}

export interface GameReviewKeyMoment {
  moveNumber: number;
  mover: 'white' | 'black';
  san: string;
  rating: string;
  evalBefore: string;
  evalAfter: string;
  betterLineSan?: string | null;
  refutationLineSan?: string | null;
}

export interface AiGameReviewResult {
  summary: string;
  turningPoints: string[];
  lessonsApplied: Array<{
    id: string;
    number: number;
    title: string;
    sourceUrl: string;
    takeaway: string;
  }>;
}

const aiCache = new Map<string, AiCommentaryResult>();
const inFlight = new Map<string, Promise<AiCommentaryResult | null>>();
const hintCache = new Map<string, string>();
const hintInFlight = new Map<string, Promise<string | null>>();
const reviewCache = new Map<string, AiGameReviewResult>();

export interface AiHintParams {
  model: AiCoachModel;
  fen: string;
  sideToMove: 'white' | 'black';
  bestMoveSan: string;
  bestLineSan?: string | null;
  evalText?: string;
}

export function getHintCacheKey(params: AiHintParams): string {
  return `hint|${params.model}|${params.fen}|${params.bestMoveSan}`;
}

export function getCachedAiHint(params: AiHintParams): string | null {
  return hintCache.get(getHintCacheKey(params)) ?? null;
}

export async function fetchAiHint(
  params: AiHintParams,
  signal?: AbortSignal,
): Promise<string | null> {
  const key = getHintCacheKey(params);
  const cached = hintCache.get(key);
  if (cached) return cached;

  let pending = hintInFlight.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch('/api/hint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: params.model,
            fen: params.fen,
            sideToMove: params.sideToMove,
            bestMoveSan: params.bestMoveSan,
            bestLineSan: params.bestLineSan ?? null,
            evalText: params.evalText,
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { hint?: unknown };
        if (typeof data.hint !== 'string' || !data.hint.trim()) return null;
        const hint = data.hint.trim();
        hintCache.set(key, hint);
        return hint;
      } catch {
        return null;
      } finally {
        hintInFlight.delete(key);
      }
    })();
    hintInFlight.set(key, pending);
  }

  if (!signal) return pending;

  return new Promise<string | null>((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.then((val) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? null : val);
    });
  });
}

export function getStoredAiModel(): AiCoachModel {
  try {
    const raw = window.localStorage.getItem('lcc-ai-model');
    return raw === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : 'deepseek-flash';
  } catch {
    return 'deepseek-flash';
  }
}

export function getCommentaryCacheKey(c: MoveCommentary, model: AiCoachModel): string {
  return `${model}|${c.beforeFen}|${c.playedUci}|${c.rating}|${c.betterLineSan ?? ''}|${c.refutationLineSan ?? ''}`;
}

export function getCachedAiCommentary(
  c: MoveCommentary,
  model: AiCoachModel,
): AiCommentaryResult | null {
  return aiCache.get(getCommentaryCacheKey(c, model)) ?? null;
}

export async function fetchAiCommentary(
  c: MoveCommentary,
  model: AiCoachModel,
  signal?: AbortSignal,
): Promise<AiCommentaryResult | null> {
  const key = getCommentaryCacheKey(c, model);
  const cached = aiCache.get(key);
  if (cached) return cached;

  let pending = inFlight.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch('/api/commentary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            mover: c.mover,
            moveNumber: c.moveNumber,
            san: c.san,
            playedUci: c.playedUci,
            rating: c.rating,
            winLoss: c.winLoss,
            evalBeforeText: c.evalBeforeText,
            evalAfterText: c.evalAfterText,
            beforeFen: c.beforeFen,
            afterFen: c.afterFen,
            betterLineSan: c.betterLineSan,
            refutationLineSan: c.refutationLineSan,
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as Partial<AiCommentaryResult>;
        if (typeof data.why !== 'string' || !data.why.trim()) return null;
        const parsed: AiCommentaryResult = {
          why: data.why.trim(),
          betterMove:
            typeof data.betterMove === 'string' && data.betterMove.trim()
              ? data.betterMove.trim()
              : null,
          lesson: data.lesson ?? null,
        };
        aiCache.set(key, parsed);
        return parsed;
      } catch {
        return null;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, pending);
  }

  if (!signal) return pending;

  return new Promise<AiCommentaryResult | null>((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.then((val) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? null : val);
    });
  });
}

export async function fetchAiGameReview(params: {
  model: AiCoachModel;
  gameId: string;
  white: string;
  black: string;
  result: string;
  playedAs: 'white' | 'black';
  whiteAccuracy: number | null;
  blackAccuracy: number | null;
  keyMoments: GameReviewKeyMoment[];
}): Promise<AiGameReviewResult | null> {
  const key = `${params.model}|${params.gameId}|${params.keyMoments.length}`;
  const cached = reviewCache.get(key);
  if (cached) return cached;

  try {
    const res = await fetch('/api/game-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<AiGameReviewResult>;
    if (typeof data.summary !== 'string' || !data.summary.trim()) return null;
    const parsed: AiGameReviewResult = {
      summary: data.summary.trim(),
      turningPoints: Array.isArray(data.turningPoints) ? data.turningPoints : [],
      lessonsApplied: Array.isArray(data.lessonsApplied) ? data.lessonsApplied : [],
    };
    reviewCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}
