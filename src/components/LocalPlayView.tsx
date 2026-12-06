import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import '../chesscom-theme.css';
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Flag,
  Handshake,
  Plus,
  RotateCcw,
  Wifi,
} from 'lucide-react';
import {
  computeDests,
  isPromotionMove,
  START_FEN,
} from '../analysis/chessHelpers';
import {
  connectLocalStream,
  createLocalGame,
  drawLocalGame,
  joinLocalGame,
  resignLocalGame,
  sendLocalMove,
  takebackLocalGame,
  TIME_CONTROL_PRESETS,
  type LocalGameSnapshot,
} from '../local/client';
import type { StreamState } from '../types';
import { BoardFrame } from './BoardFrame';
import { MobilePracticeView } from './MobilePracticeView';
import { PlayerBar } from './PlayerBar';

function formatResult(snapshot: LocalGameSnapshot): string {
  const name = snapshot.status?.name ?? 'finished';
  const winnerLabel =
    snapshot.winner === 'white'
      ? `${snapshot.white.name} (White) wins`
      : snapshot.winner === 'black'
        ? `${snapshot.black.name} (Black) wins`
        : 'Draw';
  switch (name) {
    case 'mate':
      return `Checkmate • ${winnerLabel}`;
    case 'resign':
      return `Resignation • ${winnerLabel}`;
    case 'outoftime':
      return `Time out • ${winnerLabel}`;
    case 'stalemate':
      return 'Stalemate • Draw';
    case 'draw':
      return 'Draw agreed';
    default:
      return `${name} • ${winnerLabel}`;
  }
}

export function LocalPlayView() {
  const [activeTab, setActiveTab] = useState<'wifi' | 'practice'>('wifi');

  return (
    <div className="play-shell">
      <div className="play-mode-tabs" role="tablist" aria-label="Mobile mode">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'wifi'}
          className={`play-mode-tab ${activeTab === 'wifi' ? 'active' : ''}`}
          onClick={() => setActiveTab('wifi')}
        >
          <Wifi size={16} />
          <span>Wi-Fi Match</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'practice'}
          className={`play-mode-tab ${activeTab === 'practice' ? 'active' : ''}`}
          onClick={() => setActiveTab('practice')}
        >
          <Bot size={16} />
          <span>Practice Bot</span>
        </button>
      </div>

      {activeTab === 'wifi' ? <LocalWifiMatch /> : <MobilePracticeView />}
    </div>
  );
}

function LocalWifiMatch() {
  const [snapshot, setSnapshot] = useState<LocalGameSnapshot | null>(null);
  const [connState, setConnState] = useState<StreamState>('connecting');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [seat, setSeat] = useState<'white' | 'black'>(() => {
    const saved = window.localStorage.getItem('lcc-local-seat');
    return saved === 'black' ? 'black' : 'white';
  });
  const [playerName, setPlayerName] = useState(() => {
    return window.localStorage.getItem('lcc-local-name') || '';
  });
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(
    null,
  );
  const [confirmResign, setConfirmResign] = useState(false);
  const [seatOpen, setSeatOpen] = useState(() => !window.localStorage.getItem('lcc-local-name'));
  const [selectedPresetIdx, setSelectedPresetIdx] = useState(3); // 10+0 default
  const [clockElapsedSec, setClockElapsedSec] = useState(0);

  const boardRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);
  const lastSyncRef = useRef<number>(Date.now());
  const snapshotRef = useRef<LocalGameSnapshot | null>(null);
  const seatRef = useRef(seat);

  snapshotRef.current = snapshot;
  seatRef.current = seat;

  useEffect(() => {
    const stop = connectLocalStream(
      (next) => {
        lastSyncRef.current = Date.now();
        setClockElapsedSec(0);
        setSnapshot(next);
        setErrorBanner('');
      },
      (state, msg) => {
        setConnState(state);
        setStatusMsg(msg ?? '');
      },
    );
    return stop;
  }, []);

  const latestPly = snapshot ? snapshot.plies[snapshot.plies.length - 1] : undefined;
  const currentFen = latestPly?.fen ?? START_FEN;
  const turn: 'white' | 'black' = currentFen.split(' ')[1] === 'b' ? 'black' : 'white';
  const gameEnded = Boolean(snapshot?.status);
  const plyCount = snapshot?.plies.length ?? 0;
  const isTimed = (snapshot?.timeControl.initialSec ?? 0) > 0;

  // Reset confirmResign if moves advance or after 4s
  useEffect(() => {
    setConfirmResign(false);
  }, [plyCount]);

  useEffect(() => {
    if (!confirmResign) return;
    const id = window.setTimeout(() => setConfirmResign(false), 4000);
    return () => window.clearTimeout(id);
  }, [confirmResign]);

  // Live clock tick
  useEffect(() => {
    if (!snapshot || gameEnded || plyCount < 3 || !isTimed) {
      setClockElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setClockElapsedSec((Date.now() - lastSyncRef.current) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [snapshot, gameEnded, plyCount, isTimed]);

  const submitMove = useCallback(
    async (from: string, to: string, promotion?: string) => {
      try {
        setErrorBanner('');
        await sendLocalMove({
          from,
          to,
          promotion,
          color: seatRef.current,
        });
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Move rejected');
      }
    },
    [],
  );

  const handleBoardMove = useCallback(
    (orig: Key, dest: Key) => {
      const fen = snapshotRef.current?.plies.at(-1)?.fen ?? START_FEN;
      if (isPromotionMove(fen, orig, dest)) {
        setPendingPromo({ from: orig, to: dest });
        return;
      }
      void submitMove(orig, dest);
    },
    [submitMove],
  );

  // Initialize chessground once
  useEffect(() => {
    if (!boardRef.current) return;
    const api = Chessground(boardRef.current, {
      fen: START_FEN,
      orientation: seat,
      coordinates: false,
      animation: { enabled: true, duration: 150 },
      highlight: { lastMove: true, check: true },
      movable: {
        free: false,
        color: undefined,
        showDests: true,
        events: {
          after: handleBoardMove,
        },
      },
    });
    apiRef.current = api;

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => api.redrawAll());
    });
    ro.observe(boardRef.current);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      api.destroy();
      apiRef.current = null;
    };
  }, [handleBoardMove]);

  const dests = useMemo(() => {
    if (gameEnded || turn !== seat) return new Map<Key, Key[]>();
    return computeDests(currentFen);
  }, [currentFen, gameEnded, turn, seat]);

  // Update chessground position & legal moves
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const uci = latestPly?.uci;
    const lastMove: [Key, Key] | undefined =
      uci && uci.length >= 4 ? [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key] : undefined;

    let inCheck: 'white' | 'black' | boolean = false;
    try {
      const c = new Chess(currentFen);
      if (c.inCheck()) inCheck = turn;
    } catch {
      inCheck = false;
    }

    api.set({
      fen: currentFen,
      orientation: seat,
      turnColor: turn,
      check: inCheck,
      lastMove,
      movable: {
        free: false,
        color: !gameEnded && turn === seat ? seat : undefined,
        dests,
        showDests: true,
        events: {
          after: handleBoardMove,
        },
      },
    });
  }, [currentFen, seat, turn, gameEnded, dests, latestPly?.uci, handleBoardMove]);

  const handleSelectSeat = async (nextSeat: 'white' | 'black') => {
    setSeat(nextSeat);
    setSeatOpen(false);
    window.localStorage.setItem('lcc-local-seat', nextSeat);
    const trimmed = playerName.trim();
    if (trimmed) {
      window.localStorage.setItem('lcc-local-name', trimmed);
    }
    try {
      await joinLocalGame(nextSeat, trimmed || (nextSeat === 'white' ? 'White Player' : 'Black Player'));
    } catch {
      // non-fatal
    }
  };

  const handleNameSave = async () => {
    const trimmed = playerName.trim();
    window.localStorage.setItem('lcc-local-name', trimmed);
    if (trimmed) {
      try {
        await joinLocalGame(seat, trimmed);
      } catch {
        // ignore
      }
    }
  };

  const handleNewGame = async () => {
    const preset = TIME_CONTROL_PRESETS[selectedPresetIdx] ?? TIME_CONTROL_PRESETS[3];
    setConfirmResign(false);
    setPendingPromo(null);
    try {
      await createLocalGame({
        initialSec: preset.initialSec,
        incrementSec: preset.incrementSec,
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not start new game');
    }
  };

  const isTicking = !gameEnded && plyCount >= 3 && isTimed;
  const whiteClock =
    latestPly?.wc !== undefined && isTicking && turn === 'white'
      ? Math.max(0, latestPly.wc - clockElapsedSec)
      : latestPly?.wc;
  const blackClock =
    latestPly?.bc !== undefined && isTicking && turn === 'black'
      ? Math.max(0, latestPly.bc - clockElapsedSec)
      : latestPly?.bc;

  const topColor = seat === 'white' ? 'black' : 'white';
  const bottomColor = seat;
  const whiteInfo = { name: snapshot?.white.name ?? 'White Player' };
  const blackInfo = { name: snapshot?.black.name ?? 'Black Player' };

  return (
    <>
      <header className="play-header">
        <div className="play-title-group">
          <Wifi size={18} className="brand-icon" />
          <h1>Local Wi-Fi Match</h1>
        </div>
        <span className={`status-badge state-${connState}`}>{connState.toUpperCase()}</span>
      </header>

      <section className="play-seat-card">
        <button
          type="button"
          className="mobile-settings-toggle"
          aria-expanded={seatOpen}
          onClick={() => setSeatOpen((v) => !v)}
        >
          <span className="seat-summary-label">
            <span className={`color-pip ${seat === 'white' ? 'pip-white' : 'pip-black'}`} />
            <span>
              Playing <strong>{seat === 'white' ? 'White' : 'Black'}</strong>
              {playerName.trim() ? ` (${playerName.trim()})` : ''}
            </span>
          </span>
          <span className="mobile-settings-toggle-right">
            <span>{seatOpen ? 'Hide' : 'Change'}</span>
            {seatOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>

        {seatOpen && (
          <div className="mobile-settings-body">
            <div className="play-name-row">
              <input
                type="text"
                className="url-input play-name-input"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                onBlur={handleNameSave}
                placeholder="Your name (e.g. Omar)"
              />
              <button type="button" className="btn btn-secondary" onClick={handleNameSave}>
                Set Name
              </button>
            </div>

            <div className="play-seat-buttons">
              <button
                type="button"
                className={`seat-btn ${seat === 'white' ? 'seat-selected' : ''}`}
                onClick={() => handleSelectSeat('white')}
              >
                <span className="color-pip pip-white" />
                <span>Play White</span>
                <span className="seat-holder">({whiteInfo.name})</span>
              </button>

              <button
                type="button"
                className={`seat-btn ${seat === 'black' ? 'seat-selected' : ''}`}
                onClick={() => handleSelectSeat('black')}
              >
                <span className="color-pip pip-black" />
                <span>Play Black</span>
                <span className="seat-holder">({blackInfo.name})</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {snapshot?.status && (
        <div className="game-result-banner play-result">{formatResult(snapshot)}</div>
      )}

      {!snapshot?.status && (
        <div className={`play-turn-pill ${turn === seat ? 'turn-yours' : 'turn-wait'}`}>
          {turn === seat
            ? `Your turn (${seat.toUpperCase()})`
            : `Waiting for ${turn === 'white' ? whiteInfo.name : blackInfo.name}...`}
        </div>
      )}

      {(errorBanner || statusMsg) && (
        <div className="status-message msg-error">{errorBanner || statusMsg}</div>
      )}

      <div className="play-board-stack">
        <PlayerBar
          color={topColor}
          player={topColor === 'white' ? whiteInfo : blackInfo}
          clockSec={topColor === 'white' ? whiteClock : blackClock}
          isTurn={!gameEnded && turn === topColor}
          isWinner={snapshot?.winner === topColor}
        />

        <BoardFrame orientation={seat}>
          <div className="play-board-shell">
            <div ref={boardRef} className="cg-wrap board-canvas" />
            {pendingPromo && (
              <div className="promo-overlay">
                <div className="promo-card">
                  <span className="promo-title">Promote to:</span>
                  <div className="promo-options">
                    {(
                      [
                        ['q', 'Queen', '♕'],
                        ['r', 'Rook', '♖'],
                        ['b', 'Bishop', '♗'],
                        ['n', 'Knight', '♘'],
                      ] as const
                    ).map(([code, label, icon]) => (
                      <button
                        key={code}
                        type="button"
                        className="promo-btn"
                        onClick={() => {
                          const { from, to } = pendingPromo;
                          setPendingPromo(null);
                          void submitMove(from, to, code);
                        }}
                      >
                        <span className="promo-glyph">{icon}</span>
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </BoardFrame>

        <PlayerBar
          color={bottomColor}
          player={bottomColor === 'white' ? whiteInfo : blackInfo}
          clockSec={bottomColor === 'white' ? whiteClock : blackClock}
          isTurn={!gameEnded && turn === bottomColor}
          isWinner={snapshot?.winner === bottomColor}
        />
      </div>

      <section className="play-controls">
        <div className="play-action-row">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={gameEnded || plyCount <= 1}
            onClick={() => void takebackLocalGame()}
          >
            <RotateCcw size={16} />
            <span>Takeback</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            disabled={gameEnded}
            onClick={() => void drawLocalGame()}
          >
            <Handshake size={16} />
            <span>Draw</span>
          </button>

          {!confirmResign ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={gameEnded}
              onClick={() => setConfirmResign(true)}
            >
              <Flag size={16} />
              <span>Resign</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-live-jump"
              onClick={() => {
                setConfirmResign(false);
                void resignLocalGame(seat);
              }}
            >
              <Flag size={16} />
              <span>Confirm Resign</span>
            </button>
          )}
        </div>

        <div className="play-newgame-row">
          <select
            className="tc-select"
            value={selectedPresetIdx}
            onChange={(e) => setSelectedPresetIdx(Number(e.target.value))}
            aria-label="Time control"
          >
            {TIME_CONTROL_PRESETS.map((p, idx) => (
              <option key={p.label} value={idx}>
                {p.label}
              </option>
            ))}
          </select>

          <button type="button" className="btn btn-primary" onClick={handleNewGame}>
            <Plus size={16} />
            <span>New Game</span>
          </button>
        </div>
      </section>
    </>
  );
}
