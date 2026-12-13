import { Chess } from 'chess.js';
import {
  buildWalkthroughFromUcis,
  type WalkthroughStep,
} from '../analysis/commentary';

const pvCache = new Map<string, string[]>();

class BranchExpanderWorker {
  private worker: Worker | null = null;
  private ready = false;
  private readyResolvers: Array<() => void> = [];
  private activeResolve: ((pv: string[]) => void) | null = null;
  private activePv: string[] = [];
  private queue: Array<{
    fen: string;
    depth: number;
    movetimeMs: number;
    resolve: (pv: string[]) => void;
  }> = [];

  private ensureWorker(): void {
    if (this.worker) return;
    const worker = new Worker('/stockfish/stockfish-19-lite-single.js');
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<string>) => {
      if (typeof event.data === 'string') {
        this.handleLine(event.data);
      }
    };
    worker.onerror = () => {
      this.finishActive([]);
    };
    worker.postMessage('uci');
  }

  private handleLine(line: string): void {
    if (line === 'uciok') {
      this.worker?.postMessage('setoption name Threads value 1');
      this.worker?.postMessage('setoption name Hash value 16');
      this.worker?.postMessage('isready');
      return;
    }

    if (line === 'readyok') {
      if (!this.ready) {
        this.ready = true;
        const waiters = this.readyResolvers.splice(0);
        waiters.forEach((fn) => fn());
        this.pumpQueue();
      }
      return;
    }

    if (line.startsWith('info ') && this.activeResolve) {
      if (line.includes('lowerbound') || line.includes('upperbound')) return;
      const pvMatch = line.match(/\bpv ([a-h1-8qrbn\s]+)$/);
      if (pvMatch) {
        const moves = pvMatch[1]
          .trim()
          .split(/\s+/)
          .filter((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))
          .slice(0, 16);
        if (moves.length > 0) {
          this.activePv = moves;
        }
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      const tokens = line.split(/\s+/);
      const bm = tokens[1] && tokens[1] !== '(none)' ? tokens[1] : null;
      const pv =
        this.activePv.length > 0
          ? this.activePv
          : bm
            ? [bm]
            : [];
      this.finishActive(pv);
    }
  }

  private finishActive(pv: string[]): void {
    const res = this.activeResolve;
    this.activeResolve = null;
    this.activePv = [];
    res?.(pv);
    this.pumpQueue();
  }

  private pumpQueue(): void {
    if (!this.ready || !this.worker || this.activeResolve) return;
    const next = this.queue.shift();
    if (!next) return;

    this.activeResolve = next.resolve;
    this.activePv = [];
    this.worker.postMessage(`position fen ${next.fen}`);
    this.worker.postMessage(`go depth ${next.depth} movetime ${next.movetimeMs}`);
  }

  getPv(fen: string, depth = 14, movetimeMs = 600): Promise<string[]> {
    const cacheKey = `${depth}|${fen}`;
    const cached = pvCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);

    this.ensureWorker();
    return new Promise<string[]>((resolve) => {
      const wrappedResolve = (pv: string[]) => {
        if (pv.length > 0) {
          if (pvCache.size > 200) {
            const firstKey = pvCache.keys().next().value;
            if (firstKey !== undefined) pvCache.delete(firstKey);
          }
          pvCache.set(cacheKey, pv);
        }
        resolve(pv);
      };

      this.queue.push({ fen, depth, movetimeMs, resolve: wrappedResolve });
      if (this.ready) {
        this.pumpQueue();
      } else {
        this.readyResolvers.push(() => this.pumpQueue());
      }
    });
  }
}

let sharedExpander: BranchExpanderWorker | null = null;

function getExpander(): BranchExpanderWorker {
  if (!sharedExpander) {
    sharedExpander = new BranchExpanderWorker();
  }
  return sharedExpander;
}

function isTerminalFen(fen: string): boolean {
  try {
    const chess = new Chess(fen);
    return chess.isGameOver();
  } catch {
    return true;
  }
}

/**
 * Ensures a walkthrough branch reaches its real tactical/positional crux even when
 * initial Stockfish grading ran at a shallow Beginner lookahead depth (e.g. depth 4).
 * Locks onto initialSteps[1] (the exact first move of the branch) and extends from there.
 */
export async function expandBranchToCrux(
  initialSteps: WalkthroughStep[],
  beneficiary: 'white' | 'black',
): Promise<WalkthroughStep[]> {
  if (initialSteps.length < 2) return initialSteps;

  const startFen = initialSteps[0].fen;
  const firstMoveUci = initialSteps[1].uci;
  const afterFirstFen = initialSteps[1].fen;
  const lastFen = initialSteps[initialSteps.length - 1].fen;

  if (!firstMoveUci || isTerminalFen(lastFen)) {
    return initialSteps;
  }

  // If the branch already has a clear crux marked and >= 6 plies, no need to re-search
  const alreadyHasCrux = initialSteps.some((s) => s.isCrux);
  if (alreadyHasCrux && initialSteps.length - 1 >= 6) {
    return initialSteps;
  }

  // Search from after the exact first move so we never drift onto a different branch
  const continuation = await getExpander().getPv(afterFirstFen, 14, 650);
  if (continuation.length === 0) return initialSteps;

  const fullUcis = [firstMoveUci, ...continuation];
  const expanded = buildWalkthroughFromUcis(startFen, fullUcis, beneficiary, {
    maxPlies: 14,
    useDynamicCrux: true,
  });

  return expanded.length > initialSteps.length ? expanded : initialSteps;
}

/**
 * Extends an active walkthrough further past its current final step on user request
 * ("+ Continue Line"), appending up to extraPlies more moves from Stockfish.
 */
export async function extendWalkthroughSteps(
  currentSteps: WalkthroughStep[],
  beneficiary: 'white' | 'black',
  extraPlies = 6,
): Promise<WalkthroughStep[]> {
  if (currentSteps.length === 0) return currentSteps;
  const lastStep = currentSteps[currentSteps.length - 1];
  if (!lastStep || isTerminalFen(lastStep.fen)) return currentSteps;

  const continuation = await getExpander().getPv(lastStep.fen, 14, 600);
  if (continuation.length === 0) return currentSteps;

  const existingUcis = currentSteps
    .slice(1)
    .map((s) => s.uci)
    .filter((u): u is string => Boolean(u));
  const combinedUcis = [...existingUcis, ...continuation.slice(0, extraPlies)];

  const extended = buildWalkthroughFromUcis(
    currentSteps[0].fen,
    combinedUcis,
    beneficiary,
    {
      maxPlies: Math.min(24, combinedUcis.length),
      useDynamicCrux: false,
    },
  );

  // Preserve any existing crux marker from the original branch
  const existingCruxIdx = currentSteps.findIndex((s) => s.isCrux);
  if (existingCruxIdx > 0 && extended[existingCruxIdx]) {
    extended[existingCruxIdx] = { ...extended[existingCruxIdx], isCrux: true };
  }
  return extended;
}
