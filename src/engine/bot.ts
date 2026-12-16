import { Chess } from 'chess.js';

export type BotPlayStyle = 'human' | 'standard';

interface BotRequest {
  id: number;
  fen: string;
  elo: number;
  style: BotPlayStyle;
  resolve: (move: string | null) => void;
}

export class StockfishBot {
  private worker: Worker | null = null;
  private uciReady = false;
  private searching = false;
  private awaitingReadyForGo = false;
  private nextId = 1;

  private activeReq: BotRequest | null = null;
  private pendingReq: BotRequest | null = null;
  private pvCandidates = new Map<number, string>();
  private abortedActive = false;

  constructor() {
    const worker = new Worker('/stockfish/stockfish-19-lite-single.js');
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<string>) => {
      if (typeof event.data === 'string') {
        this.handleLine(event.data);
      }
    };
    worker.onerror = (err) => {
      console.error('[StockfishBot] Worker error:', err);
    };
    this.send('uci');
  }

  private send(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  getMove(fen: string, elo: number, style: BotPlayStyle = 'human'): Promise<string | null> {
    if (!this.worker) return Promise.resolve(null);

    if (this.pendingReq) {
      this.pendingReq.resolve(null);
      this.pendingReq = null;
    }

    return new Promise((resolve) => {
      const req: BotRequest = {
        id: this.nextId++,
        fen,
        elo,
        style,
        resolve,
      };
      this.pendingReq = req;

      if (this.searching && !this.abortedActive) {
        this.abortedActive = true;
        this.send('stop');
      } else if (this.uciReady && !this.searching && !this.awaitingReadyForGo) {
        this.dispatchNext();
      }
    });
  }

  cancelPending(): void {
    if (this.pendingReq) {
      this.pendingReq.resolve(null);
      this.pendingReq = null;
    }
    if (this.searching && !this.abortedActive) {
      this.abortedActive = true;
      this.send('stop');
    }
  }

  destroy(): void {
    this.cancelPending();
    if (this.activeReq) {
      this.activeReq.resolve(null);
      this.activeReq = null;
    }
    this.worker?.terminate();
    this.worker = null;
  }

  private dispatchNext(): void {
    if (!this.uciReady || this.searching || this.awaitingReadyForGo || !this.pendingReq) {
      return;
    }

    const req = this.pendingReq;
    this.pendingReq = null;
    this.activeReq = req;
    this.abortedActive = false;
    this.pvCandidates.clear();
    this.awaitingReadyForGo = true;

    const clampedElo = Math.max(400, Math.min(2800, Math.round(req.elo)));
    const useMultiPv = req.style === 'human' ? clampedElo < 1500 : clampedElo < 1350;
    if (!useMultiPv) {
      const sfElo = Math.min(3190, Math.max(1320, clampedElo));
      this.send('setoption name MultiPV value 1');
      this.send('setoption name UCI_LimitStrength value true');
      this.send(`setoption name UCI_Elo value ${sfElo}`);
    } else {
      this.send('setoption name UCI_LimitStrength value false');
      this.send('setoption name Skill Level value 0');
      this.send(`setoption name MultiPV value ${req.style === 'human' ? 6 : 5}`);
    }
    this.send('isready');
  }

  private pickLowEloMove(
    fen: string,
    elo: number,
    style: BotPlayStyle,
    fallback: string | null,
  ): string | null {
    const maxCandidates = style === 'human' ? 6 : 5;
    const ordered: string[] = [];
    for (let i = 1; i <= maxCandidates; i++) {
      const m = this.pvCandidates.get(i);
      if (m && !ordered.includes(m)) ordered.push(m);
    }
    if (ordered.length === 0) return fallback;
    if (ordered.length === 1) return ordered[0];

    // Skill factor t in [0, 1] across Elo 400..1499
    const t = Math.max(0, Math.min(1, (elo - 400) / 1050));
    const weights = ordered.map((uci, idx) => {
      let base: number;
      if (idx === 0) base = 0.2 + t * 0.48;
      else if (idx === 1) base = 0.23 + t * 0.1;
      else if (idx === 2) base = 0.22 - t * 0.12;
      else if (idx === 3) base = 0.18 - t * 0.12;
      else base = 0.14 - t * 0.1;

      if (style === 'human') {
        try {
          const chess = new Chess(fen);
          const side = chess.turn();
          const move = chess.move({
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            promotion: uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
          });
          if (move) {
            // Humans aggressively prefer checks, captures, and forward attacks
            if (move.san.includes('#')) base *= 4.0;
            else if (move.san.includes('+')) base *= 1.65;
            if (move.san.includes('x')) base *= 1.5;
            const destRank = Number(move.to[1]);
            const attackingForward =
              (side === 'w' && destRank >= 5) || (side === 'b' && destRank <= 4);
            if (attackingForward && move.piece !== 'k') base *= 1.25;
            // Avoid weird passive computer-style rook/king shuffles
            if (move.piece === 'k' && !move.san.startsWith('O-O')) base *= 0.6;
          }
        } catch {
          // Ignore invalid candidate
        }
      }
      return Math.max(0.01, base);
    });

    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < ordered.length; i++) {
      r -= weights[i];
      if (r <= 0) return ordered[i];
    }
    return ordered[0];
  }

  private handleLine(line: string): void {
    if (line === 'uciok') {
      this.send('setoption name Threads value 1');
      this.send('setoption name Hash value 16');
      this.send('isready');
      return;
    }

    if (line === 'readyok') {
      if (!this.uciReady) {
        this.uciReady = true;
        this.dispatchNext();
        return;
      }

      if (this.awaitingReadyForGo && this.activeReq) {
        this.awaitingReadyForGo = false;
        this.searching = true;
        this.send(`position fen ${this.activeReq.fen}`);
        const useMultiPv =
          this.activeReq.style === 'human'
            ? this.activeReq.elo < 1500
            : this.activeReq.elo < 1350;
        if (!useMultiPv) {
          this.send('go movetime 500');
        } else {
          this.send(
            this.activeReq.style === 'human'
              ? 'go depth 4 movetime 220'
              : 'go depth 3 movetime 180',
          );
        }
        return;
      }
      return;
    }

    if (line.startsWith('info ') && this.searching && this.activeReq && !this.abortedActive) {
      const mpv = line.match(/\bmultipv (\d+)/);
      const pv = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)/);
      if (pv) {
        const idx = mpv ? Number(mpv[1]) : 1;
        this.pvCandidates.set(idx, pv[1]);
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      const tokens = line.split(/\s+/);
      const best = tokens[1] && tokens[1] !== '(none)' ? tokens[1] : null;
      const req = this.activeReq;
      const wasAborted = this.abortedActive;

      this.activeReq = null;
      this.searching = false;
      this.abortedActive = false;

      if (req) {
        const useMultiPv = req.style === 'human' ? req.elo < 1500 : req.elo < 1350;
        if (wasAborted || this.pendingReq) {
          req.resolve(null);
        } else if (useMultiPv) {
          req.resolve(this.pickLowEloMove(req.fen, req.elo, req.style, best));
        } else {
          req.resolve(best);
        }
      }

      this.dispatchNext();
    }
  }
}
