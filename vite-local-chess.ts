import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { Chess } from 'chess.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export interface LocalPlyRecord {
  ply: number;
  fen: string;
  uci: string | null;
  san: string | null;
  wc?: number;
  bc?: number;
}

export interface LocalGameSnapshot {
  gameId: string;
  white: { name: string; joined: boolean };
  black: { name: string; joined: boolean };
  timeControl: { initialSec: number; incrementSec: number };
  plies: LocalPlyRecord[];
  status?: { id: number; name: string };
  winner?: 'white' | 'black';
}

function getLanIps(): string[] {
  const nets = os.networkInterfaces();
  const candidates: { ip: string; score: number }[] = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    const lowerName = name.toLowerCase();
    for (const iface of list) {
      const isV4 = iface.family === 'IPv4' || (iface.family as unknown) === 4;
      if (!isV4 || iface.internal) continue;
      const ip = iface.address;
      if (ip.startsWith('169.254.')) continue;

      let score = 0;
      if (ip.startsWith('192.168.')) score += 30;
      else if (ip.startsWith('10.')) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) score += 10;

      if (lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('wlan')) {
        score += 15;
      } else if (lowerName.includes('ethernet')) {
        score += 10;
      } else if (
        lowerName.includes('vethernet') ||
        lowerName.includes('virtual') ||
        lowerName.includes('wsl') ||
        lowerName.includes('docker')
      ) {
        score -= 25;
      }

      candidates.push({ ip, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((c) => c.ip);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export function localChessPlugin(): Plugin {
  let gameSeq = 1;
  let chess = new Chess();
  let gameId = `local-${gameSeq}`;
  let white = { name: 'White Player', joined: false };
  let black = { name: 'Black Player', joined: false };
  let timeControl = { initialSec: 600, incrementSec: 0 };
  let plies: LocalPlyRecord[] = [
    { ply: 0, fen: START_FEN, uci: null, san: null, wc: 600, bc: 600 },
  ];
  let lastMoveAt: number | null = null;
  let status: { id: number; name: string } | undefined;
  let winner: 'white' | 'black' | undefined;

  const clients = new Set<ServerResponse>();

  const getAdjustedClocks = (now: number): { wc?: number; bc?: number } => {
    const last = plies[plies.length - 1];
    if (timeControl.initialSec <= 0) {
      return { wc: undefined, bc: undefined };
    }
    let wc = last.wc ?? timeControl.initialSec;
    let bc = last.bc ?? timeControl.initialSec;
    if (plies.length >= 3 && !status && lastMoveAt !== null) {
      const elapsed = (now - lastMoveAt) / 1000;
      if (chess.turn() === 'w') {
        wc = Math.max(0, Math.round((wc - elapsed) * 10) / 10);
      } else {
        bc = Math.max(0, Math.round((bc - elapsed) * 10) / 10);
      }
    }
    return { wc, bc };
  };

  const getSnapshot = (): LocalGameSnapshot => {
    const now = Date.now();
    const outPlies = plies.map((p, idx) => {
      if (idx !== plies.length - 1) return p;
      const clocks = getAdjustedClocks(now);
      return { ...p, wc: clocks.wc, bc: clocks.bc };
    });

    return {
      gameId,
      white: { ...white },
      black: { ...black },
      timeControl: { ...timeControl },
      plies: outPlies,
      status,
      winner,
    };
  };

  const broadcast = (): void => {
    const payload = `data: ${JSON.stringify(getSnapshot())}\n\n`;
    for (const client of clients) {
      try {
        client.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  };

  const resetGame = (opts: {
    whiteName?: string;
    blackName?: string;
    initialSec?: number;
    incrementSec?: number;
  }): void => {
    gameSeq += 1;
    gameId = `local-${gameSeq}`;
    chess = new Chess();
    white = {
      name: opts.whiteName?.trim() || white.name || 'White Player',
      joined: white.joined,
    };
    black = {
      name: opts.blackName?.trim() || black.name || 'Black Player',
      joined: black.joined,
    };
    const init =
      typeof opts.initialSec === 'number' && opts.initialSec >= 0
        ? Math.floor(opts.initialSec)
        : timeControl.initialSec;
    const inc =
      typeof opts.incrementSec === 'number' && opts.incrementSec >= 0
        ? Math.floor(opts.incrementSec)
        : timeControl.incrementSec;
    timeControl = { initialSec: init, incrementSec: inc };
    plies = [
      {
        ply: 0,
        fen: START_FEN,
        uci: null,
        san: null,
        wc: init > 0 ? init : undefined,
        bc: init > 0 ? init : undefined,
      },
    ];
    lastMoveAt = null;
    status = undefined;
    winner = undefined;
    broadcast();
  };

  const attachServer = (server: ViteDevServer | PreviewServer): void => {
      const keepaliveTimer = setInterval(() => {
        for (const client of clients) {
          try {
            client.write(': keepalive\n\n');
          } catch {
            clients.delete(client);
          }
        }
      }, 15000);

      const clockTimer = setInterval(() => {
        if (plies.length < 3 || status || timeControl.initialSec <= 0 || lastMoveAt === null) {
          return;
        }
        const clocks = getAdjustedClocks(Date.now());
        if (chess.turn() === 'w' && clocks.wc !== undefined && clocks.wc <= 0) {
          const last = plies[plies.length - 1];
          plies[plies.length - 1] = { ...last, wc: 0 };
          status = { id: 35, name: 'outoftime' };
          winner = 'black';
          broadcast();
        } else if (chess.turn() === 'b' && clocks.bc !== undefined && clocks.bc <= 0) {
          const last = plies[plies.length - 1];
          plies[plies.length - 1] = { ...last, bc: 0 };
          status = { id: 35, name: 'outoftime' };
          winner = 'white';
          broadcast();
        }
      }, 1000);

      server.httpServer?.on('close', () => {
        clearInterval(keepaliveTimer);
        clearInterval(clockTimer);
        for (const client of clients) {
          try {
            client.end();
          } catch {
            // ignore
          }
        }
        clients.clear();
      });

      server.middlewares.use('/api/local', async (req, res, next) => {
        const rawUrl = req.url || '/';
        const path = rawUrl.split('?')[0];

        try {
          if (req.method === 'GET' && path === '/info') {
            const addr = server.httpServer?.address();
            const port =
              addr && typeof addr === 'object'
                ? addr.port
                : server.config.server.port || 5173;
            const ips = getLanIps();
            const publicUrl = process.env.PUBLIC_URL?.replace(/\/+$/, '');
            const lanUrls = publicUrl
              ? [`${publicUrl}/play`]
              : ips.map((ip) => `http://${ip}:${port}/play`);
            sendJson(res, 200, { port, lanUrls });
            return;
          }

          if (req.method === 'GET' && path === '/stream') {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-transform');
            res.setHeader('Connection', 'keep-alive');
            res.flushHeaders?.();

            clients.add(res);
            res.write(`data: ${JSON.stringify(getSnapshot())}\n\n`);

            req.on('close', () => {
              clients.delete(res);
            });
            return;
          }

          if (req.method === 'POST' && path === '/new') {
            const body = await readJsonBody(req);
            resetGame({
              whiteName: typeof body.whiteName === 'string' ? body.whiteName : undefined,
              blackName: typeof body.blackName === 'string' ? body.blackName : undefined,
              initialSec: typeof body.initialSec === 'number' ? body.initialSec : undefined,
              incrementSec:
                typeof body.incrementSec === 'number' ? body.incrementSec : undefined,
            });
            sendJson(res, 200, { ok: true, gameId });
            return;
          }

          if (req.method === 'POST' && path === '/join') {
            const body = await readJsonBody(req);
            const color = body.color;
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            if (color !== 'white' && color !== 'black') {
              sendJson(res, 400, { error: 'color must be white or black' });
              return;
            }
            if (color === 'white') {
              white = { name: name || white.name || 'White Player', joined: true };
            } else {
              black = { name: name || black.name || 'Black Player', joined: true };
            }
            broadcast();
            sendJson(res, 200, { ok: true });
            return;
          }

          if (req.method === 'POST' && path === '/move') {
            if (status) {
              sendJson(res, 400, { error: 'Game has already ended' });
              return;
            }
            const body = await readJsonBody(req);
            const from = typeof body.from === 'string' ? body.from : '';
            const to = typeof body.to === 'string' ? body.to : '';
            const promotion =
              typeof body.promotion === 'string' ? body.promotion : undefined;
            const claimedColor = body.color;
            const turnColor: 'white' | 'black' = chess.turn() === 'w' ? 'white' : 'black';

            if (
              (claimedColor === 'white' || claimedColor === 'black') &&
              claimedColor !== turnColor
            ) {
              sendJson(res, 400, { error: `It is ${turnColor}'s turn` });
              return;
            }

            const now = Date.now();
            const prev = plies[plies.length - 1];
            let wc = prev.wc;
            let bc = prev.bc;

            if (timeControl.initialSec > 0) {
              wc = wc ?? timeControl.initialSec;
              bc = bc ?? timeControl.initialSec;
              if (plies.length >= 3 && lastMoveAt !== null) {
                const elapsed = (now - lastMoveAt) / 1000;
                if (turnColor === 'white') {
                  wc = Math.max(0, Math.round((wc - elapsed) * 10) / 10);
                  if (wc <= 0) {
                    plies[plies.length - 1] = { ...prev, wc: 0 };
                    status = { id: 35, name: 'outoftime' };
                    winner = 'black';
                    broadcast();
                    sendJson(res, 400, { error: 'White ran out of time' });
                    return;
                  }
                  wc = Math.round((wc + timeControl.incrementSec) * 10) / 10;
                } else {
                  bc = Math.max(0, Math.round((bc - elapsed) * 10) / 10);
                  if (bc <= 0) {
                    plies[plies.length - 1] = { ...prev, bc: 0 };
                    status = { id: 35, name: 'outoftime' };
                    winner = 'white';
                    broadcast();
                    sendJson(res, 400, { error: 'Black ran out of time' });
                    return;
                  }
                  bc = Math.round((bc + timeControl.incrementSec) * 10) / 10;
                }
              }
            }

            let moveResult;
            try {
              moveResult = chess.move({ from, to, promotion });
            } catch {
              moveResult = null;
            }

            if (!moveResult) {
              sendJson(res, 400, { error: 'Illegal move' });
              return;
            }

            lastMoveAt = now;
            const uci = `${moveResult.from}${moveResult.to}${moveResult.promotion ?? ''}`;
            const nextRecord: LocalPlyRecord = {
              ply: plies.length,
              fen: chess.fen(),
              uci,
              san: moveResult.san,
              wc: timeControl.initialSec > 0 ? wc : undefined,
              bc: timeControl.initialSec > 0 ? bc : undefined,
            };
            plies = [...plies, nextRecord];

            if (chess.isCheckmate()) {
              status = { id: 30, name: 'mate' };
              winner = turnColor;
            } else if (chess.isStalemate()) {
              status = { id: 32, name: 'stalemate' };
              winner = undefined;
            } else if (chess.isDraw()) {
              status = { id: 34, name: 'draw' };
              winner = undefined;
            }

            broadcast();
            sendJson(res, 200, { ok: true, san: moveResult.san, ply: nextRecord.ply });
            return;
          }

          if (req.method === 'POST' && path === '/resign') {
            if (status) {
              sendJson(res, 400, { error: 'Game has already ended' });
              return;
            }
            const body = await readJsonBody(req);
            const color = body.color;
            if (color !== 'white' && color !== 'black') {
              sendJson(res, 400, { error: 'color must be white or black' });
              return;
            }
            status = { id: 31, name: 'resign' };
            winner = color === 'white' ? 'black' : 'white';
            broadcast();
            sendJson(res, 200, { ok: true });
            return;
          }

          if (req.method === 'POST' && path === '/draw') {
            if (status) {
              sendJson(res, 400, { error: 'Game has already ended' });
              return;
            }
            status = { id: 34, name: 'draw' };
            winner = undefined;
            broadcast();
            sendJson(res, 200, { ok: true });
            return;
          }

          if (req.method === 'POST' && path === '/takeback') {
            if (status) {
              sendJson(res, 400, { error: 'Cannot takeback after game ended' });
              return;
            }
            if (plies.length <= 1) {
              sendJson(res, 400, { error: 'No moves to take back' });
              return;
            }
            plies = plies.slice(0, plies.length - 1);
            const rebuilt = new Chess();
            for (let i = 1; i < plies.length; i++) {
              const uci = plies[i].uci;
              if (uci && uci.length >= 4) {
                rebuilt.move({
                  from: uci.slice(0, 2),
                  to: uci.slice(2, 4),
                  promotion: uci.length > 4 ? uci[4] : undefined,
                });
              }
            }
            chess = rebuilt;
            lastMoveAt = plies.length >= 3 ? Date.now() : null;
            broadcast();
            sendJson(res, 200, { ok: true, ply: plies.length - 1 });
            return;
          }

          next();
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Server error';
          sendJson(res, 400, { error: message });
        }
      });
  };

  return {
    name: 'local-chess-server',
    configureServer(server: ViteDevServer) {
      attachServer(server);
    },
    configurePreviewServer(server: PreviewServer) {
      attachServer(server);
    },
  };
}
