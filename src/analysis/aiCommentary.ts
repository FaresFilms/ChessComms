import type { MoveCommentary } from './commentary';

export interface AiCommentaryResult {
  why: string;
  betterMove: string | null;
}

const aiCache = new Map<string, AiCommentaryResult>();
const inFlight = new Map<string, Promise<AiCommentaryResult | null>>();

export function getCommentaryCacheKey(c: MoveCommentary): string {
  return `${c.beforeFen}|${c.playedUci}|${c.rating}|${c.betterLineSan ?? ''}|${c.refutationLineSan ?? ''}`;
}

export function getCachedAiCommentary(c: MoveCommentary): AiCommentaryResult | null {
  return aiCache.get(getCommentaryCacheKey(c)) ?? null;
}

export async function fetchAiCommentary(
  c: MoveCommentary,
  signal?: AbortSignal,
): Promise<AiCommentaryResult | null> {
  const key = getCommentaryCacheKey(c);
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
