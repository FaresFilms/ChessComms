import { Chess } from 'chess.js';
import type { EvalScore, PlyRecord, PositionAnalysis } from '../types';

const DEFAULT_TARGET_DEPTH = 4;
const MAX_MOVETIME_MS = 2500;

type AnalysisListener = (analyses: Record<number, PositionAnalysis>, analyzingPly: number | null) => void;

function getSideToMove(fen: string): 'w' | 'b' {
  const parts = fen.split(' ');
  return parts[1] === 'b' ? 'b' : 'w';
}

function validateLegalMove(fen: string, uci: string | null): boolean {
  if (!uci || uci.length < 4) return false;
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    // Non-standard variant FEN: cannot validate with standard chess.js
    return true;
  }
  try {
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return Boolean(move);
  } catch {
    return false;
  }
}

function checkTerminalPosition(
  ply: number,
  fen: string,
  targetDepth: number,
): PositionAnalysis | null {
  try {
    const chess = new Chess(fen);
    if (chess.isCheckmate()) {
      const loser = chess.turn();
      const winner: 'white' | 'black' = loser === 'w' ? 'black' : 'white';
      return {
        ply,
        fen,
        eval: { type: 'mate', value: 0, mateWinner: winner },
        bestMove: null,
        pv: [],
        depth: targetDepth,
        final: true,
      };
    }
    if (chess.isDraw()) {
      return {
        ply,
        fen,
        eval: { type: 'cp', value: 0 },
        bestMove: null,
        pv: [],
        depth: targetDepth,
        final: true,
      };
    }
  } catch {
    // Non-standard variant FEN or invalid FEN; let Stockfish try if possible
  }
  return null;
}

export class StockfishManager {
  private worker: Worker | null = null;
  private ready = false;
  private knownPlies: PlyRecord[] = [];
  private analyses: Record<number, PositionAnalysis> = {};
  private listener: AnalysisListener;

  private activePly: number | null = null;
  private activeFen: string | null = null;
  private activeEval: EvalScore = { type: 'cp', value: 0 };
  private activeDepth = 0;
  private activeBestMove: string | null = null;
  private activePv: string[] = [];
  private stopping = false;
  private awaitingReadyForGo = false;
  private pendingSearch: PlyRecord | null = null;
  private needNewGame = false;
  private lastEmitTime = 0;
  private generation = 0;
  private targetDepth: number;

  constructor(listener: AnalysisListener, initialTargetDepth = DEFAULT_TARGET_DEPTH) {
    this.listener = listener;
    this.targetDepth = Math.max(2, Math.min(22, Math.round(initialTargetDepth)));
    this.initWorker();
  }

  getTargetDepth(): number {
    return this.targetDepth;
  }

  setTargetDepth(nextDepthPlies: number): void {
    const clamped = Math.max(2, Math.min(22, Math.round(nextDepthPlies)));
    if (clamped === this.targetDepth) return;
    this.targetDepth = clamped;
    this.analyses = {};
    this.pendingSearch = null;

    for (const p of this.knownPlies) {
      const terminal = checkTerminalPosition(p.ply, p.fen, this.targetDepth);
      if (terminal) {
        this.analyses[p.ply] = terminal;
      }
    }

    if (this.activePly !== null && !this.stopping) {
      this.stopping = true;
      this.send('stop');
    }

    this.emit();
    this.scheduleNext();
  }

  private initWorker(): void {
    const worker = new Worker('/stockfish/stockfish-19-lite-single.js');
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<string>) => {
      if (typeof event.data === 'string') {
        this.handleEngineLine(event.data);
      }
    };
    worker.onerror = (err) => {
      console.error('[Stockfish] Worker error:', err);
    };
    this.send('uci');
  }

  private send(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  syncPositions(plies: PlyRecord[]): void {
    this.knownPlies = plies;
    let changed = false;

    const fenByPly = new Map<number, string>();
    for (const p of plies) {
      fenByPly.set(p.ply, p.fen);
    }

    // Prune stale analyses (e.g. after a takeback + different move)
    for (const key of Object.keys(this.analyses)) {
      const plyNum = Number(key);
      const expectedFen = fenByPly.get(plyNum);
      if (!expectedFen || this.analyses[plyNum].fen !== expectedFen) {
        delete this.analyses[plyNum];
        changed = true;
      }
    }

    // Abort in-flight search if its ply was removed or its FEN changed
    if (
      this.activePly !== null &&
      !this.stopping &&
      fenByPly.get(this.activePly) !== this.activeFen
    ) {
      this.stopping = true;
      this.send('stop');
    }

    for (const p of plies) {
      if (!this.analyses[p.ply]) {
        const terminal = checkTerminalPosition(p.ply, p.fen, this.targetDepth);
        if (terminal) {
          this.analyses[p.ply] = terminal;
          changed = true;
        }
      }
    }

    if (changed) {
      this.analyses = { ...this.analyses };
      this.emit();
    }

    this.scheduleNext();
  }

  reset(): void {
    this.generation += 1;
    this.knownPlies = [];
    this.analyses = {};
    this.pendingSearch = null;
    if (this.activePly !== null) {
      this.needNewGame = true;
      if (!this.stopping) {
        this.stopping = true;
        this.send('stop');
      }
    } else if (this.ready && !this.awaitingReadyForGo) {
      this.send('ucinewgame');
    } else {
      this.needNewGame = true;
    }
    this.emit();
  }

  destroy(): void {
    this.knownPlies = [];
    this.analyses = {};
    this.worker?.terminate();
    this.worker = null;
  }

  private pickNextPly(): PlyRecord | null {
    const len = this.knownPlies.length;
    if (len === 0) return null;

    // 1. Highest priority: latest position for live eval bar
    const latest = this.knownPlies[len - 1];
    if (!this.analyses[latest.ply]?.final) {
      return latest;
    }

    // 2. Second priority: position before the latest move so its rating appears immediately
    if (len >= 2) {
      const prev = this.knownPlies[len - 2];
      if (!this.analyses[prev.ply]?.final) {
        return prev;
      }
    }

    // 3. Backfill earlier positions from start to finish
    for (let i = 0; i < len - 2; i++) {
      const p = this.knownPlies[i];
      if (!this.analyses[p.ply]?.final) {
        return p;
      }
    }

    return null;
  }

  private getPriorityRank(ply: number): number {
    const len = this.knownPlies.length;
    if (len === 0) return 999999;
    const latestPly = this.knownPlies[len - 1].ply;
    if (ply === latestPly) return 0;
    if (len >= 2 && ply === this.knownPlies[len - 2].ply) return 1;
    return 2 + ply;
  }

  private scheduleNext(): void {
    if (!this.ready || !this.worker) return;

    if (this.awaitingReadyForGo) return;

    const next = this.pickNextPly();
    if (!next) {
      if (this.activePly === null) {
        this.emit();
      }
      return;
    }

    // If a search is already running:
    if (this.activePly !== null) {
      const activeRank = this.getPriorityRank(this.activePly);
      const nextRank = this.getPriorityRank(next.ply);
      // Preempt if a higher-priority ply (e.g. a new live move) arrived
      if (next.ply !== this.activePly && nextRank < activeRank && !this.stopping) {
        this.stopping = true;
        this.send('stop');
      }
      return;
    }

    this.pendingSearch = next;
    this.awaitingReadyForGo = true;
    if (this.needNewGame) {
      this.needNewGame = false;
      this.send('ucinewgame');
    }
    this.send('isready');
  }

  private startSearch(record: PlyRecord): void {
    this.activePly = record.ply;
    this.activeFen = record.fen;
    this.activeEval = { type: 'cp', value: 0 };
    this.activeDepth = 0;
    this.activeBestMove = null;
    this.activePv = [];
    this.stopping = false;
    this.lastEmitTime = 0;

    this.send(`position fen ${record.fen}`);
    this.send(`go depth ${this.targetDepth} movetime ${MAX_MOVETIME_MS}`);
    this.emit();
  }

  private handleEngineLine(line: string): void {
    if (line === 'uciok') {
      this.send('setoption name Threads value 1');
      this.send('setoption name Hash value 32');
      this.send('isready');
      return;
    }

    if (line === 'readyok') {
      if (!this.ready) {
        this.ready = true;
        this.scheduleNext();
        return;
      }

      if (this.awaitingReadyForGo) {
        this.awaitingReadyForGo = false;
        const record = this.pendingSearch;
        this.pendingSearch = null;
        if (
          record &&
          this.knownPlies.some((p) => p.ply === record.ply && p.fen === record.fen)
        ) {
          this.startSearch(record);
        } else {
          this.scheduleNext();
        }
      }
      return;
    }

    if (line.startsWith('info ') && this.activePly !== null && this.activeFen !== null) {
      this.parseInfoLine(line);
      return;
    }

    if (line.startsWith('bestmove ')) {
      this.handleBestMove(line);
    }
  }

  private parseInfoLine(line: string): void {
    if (this.stopping) return;
    if (line.includes('lowerbound') || line.includes('upperbound')) return;

    const depthMatch = line.match(/\bdepth (\d+)/);
    const scoreMatch = line.match(/\bscore (cp|mate) (-?\d+)/);
    const pvSectionMatch = line.match(/\bpv ([a-h1-8qrbn\s]+)$/);

    if (!scoreMatch) return;

    const depth = depthMatch ? Number(depthMatch[1]) : this.activeDepth;
    const scoreType = scoreMatch[1] as 'cp' | 'mate';
    let rawVal = Number(scoreMatch[2]);

    // Convert from side-to-move perspective to White's perspective
    if (this.activeFen && getSideToMove(this.activeFen) === 'b') {
      rawVal = -rawVal;
    }

    const evalScore: EvalScore =
      scoreType === 'mate'
        ? {
            type: 'mate',
            value: rawVal,
            mateWinner: rawVal > 0 ? 'white' : rawVal < 0 ? 'black' : undefined,
          }
        : { type: 'cp', value: rawVal };

    this.activeEval = evalScore;
    this.activeDepth = depth;
    if (pvSectionMatch) {
      const maxPvLen = Math.max(2, Math.min(8, this.targetDepth));
      const moves = pvSectionMatch[1]
        .trim()
        .split(/\s+/)
        .filter((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))
        .slice(0, maxPvLen);
      if (moves.length > 0) {
        this.activePv = moves;
        this.activeBestMove = moves[0];
      }
    }

    // Stream live intermediate updates for the latest ply so the eval bar responds immediately
    const latestPly = this.knownPlies[this.knownPlies.length - 1]?.ply;
    const now = performance.now();
    if (
      this.activePly !== null &&
      this.activePly === latestPly &&
      (depth >= Math.min(8, this.targetDepth) || now - this.lastEmitTime >= 150)
    ) {
      this.lastEmitTime = now;
      this.analyses = {
        ...this.analyses,
        [this.activePly]: {
          ply: this.activePly,
          fen: this.activeFen!,
          eval: this.activeEval,
          bestMove: validateLegalMove(this.activeFen!, this.activeBestMove)
            ? this.activeBestMove
            : null,
          pv: this.activePv,
          depth: this.activeDepth,
          final: false,
        },
      };
      this.emit();
    }
  }

  private handleBestMove(line: string): void {
    const tokens = line.split(/\s+/);
    const rawBm = tokens[1] && tokens[1] !== '(none)' ? tokens[1] : this.activeBestMove;

    const finishedPly = this.activePly;
    const finishedFen = this.activeFen;
    const wasStopped = this.stopping;

    this.activePly = null;
    this.activeFen = null;
    this.stopping = false;

    // Only save finalized analysis if not preempted/reset and ply still exists
    if (
      !wasStopped &&
      finishedPly !== null &&
      finishedFen !== null &&
      this.knownPlies.some((p) => p.ply === finishedPly && p.fen === finishedFen)
    ) {
      const validBm = validateLegalMove(finishedFen, rawBm)
        ? rawBm
        : validateLegalMove(finishedFen, this.activeBestMove)
          ? this.activeBestMove
          : null;

      const consistentPv =
        validBm && this.activePv[0] === validBm
          ? this.activePv
          : validBm
            ? [validBm]
            : [];

      this.analyses = {
        ...this.analyses,
        [finishedPly]: {
          ply: finishedPly,
          fen: finishedFen,
          eval: this.activeEval,
          bestMove: validBm,
          pv: consistentPv,
          depth: this.activeDepth,
          final: true,
        },
      };
      this.emit();
    }

    this.scheduleNext();
  }

  private emit(): void {
    this.listener(this.analyses, this.activePly);
  }
}
