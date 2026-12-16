import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowLeftRight,
  Award,
  Bot,
  Check,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  History,
  Lightbulb,
  MessageCircle,
  MessageSquareText,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Tv,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import {
  computeDests,
  ELO_PRESETS,
  evalTerminalState,
  formatGameResult,
  isPromotionMove,
  START_FEN,
  uciMoveToSan,
  uciPvToSan,
} from './analysis/chessHelpers';
import {
  getStoredAiModel,
  type AiCoachModel,
} from './analysis/aiCommentary';
import { classifyMove, formatEval } from './analysis/classify';
import {
  getWalkthroughBoardState,
  pickPracticeCommentary,
  type ActiveWalkthrough,
  type WalkthroughStep,
} from './analysis/commentary';
import {
  getTargetPliesDepth,
  loadGradingSettings,
  persistGradingSettings,
  type GradingSettings,
} from './analysis/gradingSettings';
import {
  buildAutoSaveName,
  createPracticeSaveId,
  deletePracticeSave,
  getActivePracticeSaveId,
  getLastAppMode,
  loadSavedPracticeGames,
  renamePracticeSave,
  setActivePracticeSaveId as persistActivePracticeSaveId,
  setLastAppMode,
  upsertPracticeSave,
  type SavedPracticeGame,
} from './analysis/practiceSaves';
import {
  isSoundEnabled,
  playGameEndSound,
  playGameStartSound,
  playMoveSound,
  playSound,
  preloadSounds,
  setSoundEnabled as persistSoundEnabled,
} from './analysis/sounds';
import { AccuracyPanel } from './components/AccuracyPanel';
import { ChessBoard, type BoardBadge } from './components/ChessBoard';
import { CoachChatPanel } from './components/CoachChatPanel';
import { CoachHintBanner } from './components/CoachHintBanner';
import { CommentaryCard } from './components/CommentaryCard';
import { EvalBar } from './components/EvalBar';
import { EvalGraph } from './components/EvalGraph';
import { GameAnalysisView } from './components/GameAnalysisView';
import { GradingHorizonControl } from './components/GradingHorizonControl';
import { MoveList } from './components/MoveList';
import { PersonalCoachView } from './components/PersonalCoachView';
import { PlayerBar } from './components/PlayerBar';
import { SavedGamesPanel } from './components/SavedGamesPanel';
import { StockfishBot, type BotPlayStyle } from './engine/bot';
import { StockfishManager } from './engine/stockfish';
import {
  fetchLichessTvGameId,
  LichessGameStream,
  parseLichessGameId,
} from './lichess/stream';
import {
  connectLocalStream,
  createLocalGame,
  fetchLocalInfo,
  TIME_CONTROL_PRESETS,
} from './local/client';
import type {
  GameMeta,
  MoveClassification,
  PlyRecord,
  PositionAnalysis,
  StreamState,
} from './types';

export function App() {
  const [initialAnalyzeGameId, setInitialAnalyzeGameId] = useState<string | null>(() => {
    try {
      const fromQuery = new URLSearchParams(window.location.search).get('game');
      if (fromQuery) return fromQuery;
      const m = window.location.pathname.match(/^\/analyze\/([^/?#]+)/);
      return m ? decodeURIComponent(m[1]) : null;
    } catch {
      return null;
    }
  });
  const [initialAnalyzePly, setInitialAnalyzePly] = useState<number | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [mode, setMode] = useState<'lichess' | 'local' | 'practice' | 'analyze' | 'coach'>(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (
        p.has('game') ||
        p.get('tab') === 'analyze' ||
        window.location.pathname.startsWith('/analyze')
      ) {
        return 'analyze';
      }
      if (p.get('tab') === 'coach') return 'coach';
      return getLastAppMode() ?? 'practice';
    } catch {
      return 'practice';
    }
  });
  const [gradingSettings, setGradingSettings] = useState<GradingSettings>(() =>
    loadGradingSettings(),
  );
  const updateGradingSettings = useCallback((next: GradingSettings) => {
    setGradingSettings(next);
    persistGradingSettings(next);
  }, []);
  const targetDepthPlies = getTargetPliesDepth(gradingSettings);
  const effectiveLookaheadMoves = gradingSettings.beginnerMode
    ? gradingSettings.lookaheadMoves
    : null;
  const [practiceSettingsOpen, setPracticeSettingsOpen] = useState(false);
  const [practiceTab, setPracticeTab] = useState<'coach' | 'chat'>('coach');
  const [gameId, setGameId] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<StreamState>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [meta, setMeta] = useState<GameMeta | null>(null);
  const [plies, setPlies] = useState<PlyRecord[]>([]);
  const [analyses, setAnalyses] = useState<Record<number, PositionAnalysis>>({});
  const [analyzingPly, setAnalyzingPly] = useState<number | null>(null);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [localPresetIdx, setLocalPresetIdx] = useState(3);

  // Practice vs Bot state
  const [botElo, setBotElo] = useState(1000);
  const [botStyle, setBotStyle] = useState<BotPlayStyle>(() => {
    const saved = window.localStorage.getItem('lcc-bot-style');
    return saved === 'standard' ? 'standard' : 'human';
  });
  const [coachFreezeEnabled, setCoachFreezeEnabled] = useState<boolean>(() => {
    const saved = window.localStorage.getItem('lcc-coach-freeze');
    return saved !== 'false';
  });
  const [dismissedFreezePly, setDismissedFreezePly] = useState<number | null>(null);
  const lastFreezeSoundPlyRef = useRef<number | null>(null);
  const [playerColor, setPlayerColor] = useState<'white' | 'black'>('white');
  const [botEnabled, setBotEnabled] = useState(true);
  const [botThinking, setBotThinking] = useState(false);
  const [savedPracticeGames, setSavedPracticeGames] = useState<SavedPracticeGame[]>(() =>
    loadSavedPracticeGames(),
  );
  const [activePracticeSaveId, setActivePracticeSaveIdState] = useState<string | null>(() =>
    getActivePracticeSaveId(),
  );
  const [soundEnabled, setSoundEnabledState] = useState(() => isSoundEnabled());
  const toggleSound = useCallback(() => {
    setSoundEnabledState((prev) => {
      const next = !prev;
      persistSoundEnabled(next);
      return next;
    });
  }, []);
  const [hintVisible, setHintVisible] = useState(false);
  const [coachHintVisible, setCoachHintVisible] = useState(false);
  const [commentaryEnabled, setCommentaryEnabled] = useState(() => {
    return window.localStorage.getItem('lcc-commentary-enabled') !== 'false';
  });
  const [aiModel, setAiModel] = useState<AiCoachModel>(() => getStoredAiModel());
  const updateAiModel = useCallback((next: AiCoachModel) => {
    setAiModel(next);
    window.localStorage.setItem('lcc-ai-model', next);
  }, []);
  const [walkthrough, setWalkthrough] = useState<ActiveWalkthrough | null>(null);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(
    null,
  );

  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [showBestMoveArrow, setShowBestMoveArrow] = useState(false);
  const [viewPly, setViewPly] = useState(0);
  const [followingLive, setFollowingLive] = useState(true);
  const [boardBadge, setBoardBadge] = useState<BoardBadge | null>(null);
  const [tvLoading, setTvLoading] = useState(false);
  const [clockElapsedSec, setClockElapsedSec] = useState(0);

  const engineRef = useRef<StockfishManager | null>(null);
  const botRef = useRef<StockfishBot | null>(null);
  const streamRef = useRef<LichessGameStream | null>(null);
  const localStopRef = useRef<(() => void) | null>(null);
  const lastLocalGameIdRef = useRef<string | null>(null);
  const practiceSeqRef = useRef(0);
  const followingLiveRef = useRef(true);
  const prevPlyCountRef = useRef(0);
  const pendingBadgePlyRef = useRef<number | null>(null);
  const badgeTimerRef = useRef<number | null>(null);
  const lastSyncTimeRef = useRef<number>(Date.now());
  const prevSoundViewRef = useRef<{
    gameId: string | null;
    ply: number;
    san: string | null;
  }>({ gameId: null, ply: 0, san: null });
  const prevWalkthroughStepRef = useRef<{
    key: string;
    stepIndex: number;
    san: string | null;
  } | null>(null);

  followingLiveRef.current = followingLive;

  useEffect(() => {
    preloadSounds();
  }, []);

  useEffect(() => {
    setLastAppMode(mode);
  }, [mode]);

  // Initialize single-threaded Stockfish WASM worker once
  const initialDepthRef = useRef(targetDepthPlies);
  const didAutoStartRef = useRef(false);
  useEffect(() => {
    const manager = new StockfishManager((nextAnalyses, nextAnalyzingPly) => {
      setAnalyses(nextAnalyses);
      setAnalyzingPly(nextAnalyzingPly);
    }, initialDepthRef.current);
    engineRef.current = manager;
    return () => {
      manager.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setTargetDepth(targetDepthPlies);
  }, [targetDepthPlies]);

  // Cleanup stream & bot on unmount
  useEffect(() => {
    return () => {
      streamRef.current?.stop();
      localStopRef.current?.();
      botRef.current?.destroy();
      botRef.current = null;
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
      }
    };
  }, []);

  // Feed new plies to Stockfish queue
  useEffect(() => {
    engineRef.current?.syncPositions(plies);
  }, [plies]);

  // Live clock countdown tick every 100ms while game is live
  useEffect(() => {
    if (streamState !== 'live' || plies.length < 3) {
      setClockElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setClockElapsedSec((Date.now() - lastSyncTimeRef.current) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [streamState, plies.length]);

  const startWatching = useCallback((id: string) => {
    streamRef.current?.stop();
    localStopRef.current?.();
    localStopRef.current = null;
    botRef.current?.destroy();
    botRef.current = null;
    lastLocalGameIdRef.current = null;
    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = null;
    }

    prevPlyCountRef.current = 0;
    pendingBadgePlyRef.current = null;
    lastSyncTimeRef.current = Date.now();

    setMode('lichess');
    setBotThinking(false);
    setHintVisible(false);
    setCoachHintVisible(false);
    setWalkthrough(null);
    setPendingPromo(null);
    setGameId(id);
    setStreamState('connecting');
    setStatusMessage('');
    setMeta(null);
    setPlies([]);
    setAnalyses({});
    setAnalyzingPly(null);
    setViewPly(0);
    setFollowingLive(true);
    setBoardBadge(null);
    setClockElapsedSec(0);

    engineRef.current?.reset();

    const stream = new LichessGameStream(id, {
      onStateChange: (nextState, message) => {
        setStreamState(nextState);
        setStatusMessage(message ?? '');
      },
      onMeta: (nextMeta) => {
        setMeta(nextMeta);
      },
      onPlies: (nextPlies) => {
        const prevCount = prevPlyCountRef.current;
        const newCount = nextPlies.length;
        if (prevCount > 0 && newCount > prevCount) {
          // A new move landed live while watching
          pendingBadgePlyRef.current = newCount - 1;
        }
        prevPlyCountRef.current = newCount;
        lastSyncTimeRef.current = Date.now();
        setClockElapsedSec(0);
        setPlies(nextPlies);

        if (followingLiveRef.current && newCount > 0) {
          setViewPly(newCount - 1);
        } else if (newCount > 0) {
          setViewPly((prev) => Math.min(prev, newCount - 1));
        } else {
          setViewPly(0);
        }
      },
    });

    streamRef.current = stream;
    stream.start();
  }, []);

  const startLocalEvent = useCallback(() => {
    streamRef.current?.stop();
    streamRef.current = null;
    localStopRef.current?.();
    localStopRef.current = null;
    botRef.current?.destroy();
    botRef.current = null;
    lastLocalGameIdRef.current = null;
    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = null;
    }

    prevPlyCountRef.current = 0;
    pendingBadgePlyRef.current = null;
    lastSyncTimeRef.current = Date.now();

    setMode('local');
    setBotThinking(false);
    setHintVisible(false);
    setCoachHintVisible(false);
    setWalkthrough(null);
    setPendingPromo(null);
    setGameId('local');
    setStreamState('connecting');
    setStatusMessage('');
    setMeta(null);
    setPlies([]);
    setAnalyses({});
    setAnalyzingPly(null);
    setViewPly(0);
    setFollowingLive(true);
    setBoardBadge(null);
    setClockElapsedSec(0);

    engineRef.current?.reset();

    void fetchLocalInfo()
      .then((info) => setLanUrls(info.lanUrls))
      .catch(() => setLanUrls([]));

    localStopRef.current = connectLocalStream(
      (snapshot) => {
        const isNewLocalGame =
          lastLocalGameIdRef.current !== null &&
          lastLocalGameIdRef.current !== snapshot.gameId;

        if (isNewLocalGame) {
          prevPlyCountRef.current = 0;
          pendingBadgePlyRef.current = null;
          setAnalyses({});
          setAnalyzingPly(null);
          setBoardBadge(null);
          setViewPly(0);
          setFollowingLive(true);
          engineRef.current?.reset();
        }
        lastLocalGameIdRef.current = snapshot.gameId;
        setGameId(snapshot.gameId);

        const initSec = snapshot.timeControl.initialSec;
        const speedLabel =
          initSec === 0
            ? 'unlimited'
            : `${Math.floor(initSec / 60)}+${snapshot.timeControl.incrementSec}`;

        setMeta({
          id: snapshot.gameId,
          speed: speedLabel,
          rated: false,
          white: { name: snapshot.white.name },
          black: { name: snapshot.black.name },
          status: snapshot.status,
          winner: snapshot.winner,
        });

        const prevCount = prevPlyCountRef.current;
        const newCount = snapshot.plies.length;
        if (prevCount > 0 && newCount > prevCount) {
          pendingBadgePlyRef.current = newCount - 1;
        }
        prevPlyCountRef.current = newCount;
        lastSyncTimeRef.current = Date.now();
        setClockElapsedSec(0);
        setPlies(snapshot.plies);

        if (followingLiveRef.current && newCount > 0) {
          setViewPly(newCount - 1);
        } else if (newCount > 0) {
          setViewPly((prev) => Math.min(prev, newCount - 1));
        } else {
          setViewPly(0);
        }
      },
      (nextState, message) => {
        setStreamState(nextState);
        setStatusMessage(message ?? '');
      },
    );
  }, []);

  const startPracticeGame = useCallback(
    (color: 'white' | 'black' = playerColor, eloOverride?: number) => {
      streamRef.current?.stop();
      streamRef.current = null;
      localStopRef.current?.();
      localStopRef.current = null;
      lastLocalGameIdRef.current = null;
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
        badgeTimerRef.current = null;
      }

      if (!botRef.current) {
        botRef.current = new StockfishBot();
      } else {
        botRef.current.cancelPending();
      }

      practiceSeqRef.current += 1;
      const practiceId = createPracticeSaveId();
      const effectiveElo = eloOverride ?? botElo;

      prevPlyCountRef.current = 1;
      pendingBadgePlyRef.current = null;
      lastSyncTimeRef.current = Date.now();

      setMode('practice');
      setActivePracticeSaveIdState(practiceId);
      persistActivePracticeSaveId(practiceId);
      setPlayerColor(color);
      setOrientation(color);
      setGameId(practiceId);
      setStreamState('live');
      setStatusMessage('');
      setBotThinking(false);
      setHintVisible(false);
      setCoachHintVisible(false);
      setWalkthrough(null);
      setPendingPromo(null);
      setBoardBadge(null);
      setClockElapsedSec(0);
      setAnalyses({});
      setAnalyzingPly(null);
      setViewPly(0);
      setFollowingLive(true);

      const botPlayerInfo = { name: `Coach Bot`, rating: effectiveElo };
      const humanPlayerInfo = { name: 'You' };
      setMeta(
        botEnabled
          ? {
              id: practiceId,
              speed: 'practice',
              rated: false,
              white: color === 'white' ? humanPlayerInfo : botPlayerInfo,
              black: color === 'black' ? humanPlayerInfo : botPlayerInfo,
            }
          : {
              id: practiceId,
              speed: 'practice',
              rated: false,
              white: { name: 'White (Manual)' },
              black: { name: 'Black (Manual)' },
            },
      );

      setPlies([{ ply: 0, fen: START_FEN, uci: null, san: null }]);
      engineRef.current?.reset();
      playGameStartSound();
    },
    [botElo, botEnabled, playerColor],
  );

  const loadPracticeSave = useCallback((save: SavedPracticeGame) => {
    streamRef.current?.stop();
    streamRef.current = null;
    localStopRef.current?.();
    localStopRef.current = null;
    lastLocalGameIdRef.current = null;
    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = null;
    }

    if (!botRef.current) {
      botRef.current = new StockfishBot();
    } else {
      botRef.current.cancelPending();
    }

    practiceSeqRef.current += 1;
    const restoredPlies =
      save.plies.length > 0
        ? save.plies
        : [{ ply: 0, fen: START_FEN, uci: null, san: null }];
    const restoredColor: 'white' | 'black' =
      save.playerColor === 'black' ? 'black' : 'white';
    const restoredBotEnabled = save.botEnabled !== false;
    const restoredElo = typeof save.botElo === 'number' ? save.botElo : 1200;

    prevPlyCountRef.current = restoredPlies.length;
    pendingBadgePlyRef.current = null;
    lastSyncTimeRef.current = Date.now();

    setMode('practice');
    setActivePracticeSaveIdState(save.id);
    persistActivePracticeSaveId(save.id);
    setPlayerColor(restoredColor);
    setOrientation(restoredColor);
    setBotElo(restoredElo);
    setBotEnabled(restoredBotEnabled);
    setGameId(save.id);
    setStreamState(save.status ? 'finished' : 'live');
    setStatusMessage('');
    setBotThinking(false);
    setHintVisible(false);
    setCoachHintVisible(false);
    setWalkthrough(null);
    setPendingPromo(null);
    setBoardBadge(null);
    setClockElapsedSec(0);
    setAnalyses({});
    setAnalyzingPly(null);

    const lastIdx = Math.max(0, restoredPlies.length - 1);
    setViewPly(lastIdx);
    setFollowingLive(true);

    const botPlayerInfo = { name: 'Coach Bot', rating: restoredElo };
    const humanPlayerInfo = { name: 'You' };
    setMeta(
      restoredBotEnabled
        ? {
            id: save.id,
            speed: 'practice',
            rated: false,
            white: restoredColor === 'white' ? humanPlayerInfo : botPlayerInfo,
            black: restoredColor === 'black' ? humanPlayerInfo : botPlayerInfo,
            status: save.status,
            winner: save.winner,
          }
        : {
            id: save.id,
            speed: 'practice',
            rated: false,
            white: { name: 'White (Manual)' },
            black: { name: 'Black (Manual)' },
            status: save.status,
            winner: save.winner,
          },
    );

    setPlies(restoredPlies);
    engineRef.current?.reset();
  }, []);

  const openPracticeMode = useCallback(() => {
    if (mode === 'practice') return;
    const target =
      (activePracticeSaveId &&
        savedPracticeGames.find((g) => g.id === activePracticeSaveId)) ||
      savedPracticeGames[0];
    if (target) {
      loadPracticeSave(target);
    } else {
      startPracticeGame(playerColor);
    }
  }, [
    mode,
    activePracticeSaveId,
    savedPracticeGames,
    loadPracticeSave,
    startPracticeGame,
    playerColor,
  ]);

  // Auto-resume last active Practice game (or initialize fresh Practice board) on mount
  useEffect(() => {
    if (didAutoStartRef.current) return;
    didAutoStartRef.current = true;
    try {
      const p = new URLSearchParams(window.location.search);
      if (
        p.has('game') ||
        p.get('tab') === 'analyze' ||
        window.location.pathname.startsWith('/analyze')
      ) {
        return;
      }
    } catch {
      // ignore URL errors
    }
    const desiredMode = getLastAppMode() ?? 'practice';
    if (desiredMode !== 'practice') return;
    const saved = loadSavedPracticeGames();
    const activeId = getActivePracticeSaveId();
    const target = (activeId && saved.find((g) => g.id === activeId)) || saved[0];
    if (target) {
      loadPracticeSave(target);
    } else {
      startPracticeGame('white');
    }
  }, [loadPracticeSave, startPracticeGame]);

  // Auto-save active Practice game whenever moves or options change
  useEffect(() => {
    if (mode !== 'practice' || !activePracticeSaveId || plies.length <= 1) return;
    setSavedPracticeGames((prev) => {
      const existing = prev.find((g) => g.id === activePracticeSaveId);
      const latestFen = plies[plies.length - 1]?.fen ?? '';
      const existingFen = existing?.plies[existing.plies.length - 1]?.fen ?? '';
      const unchanged =
        existing &&
        existing.plies.length === plies.length &&
        existingFen === latestFen &&
        existing.playerColor === playerColor &&
        existing.botElo === botElo &&
        existing.botEnabled === botEnabled &&
        existing.status?.name === meta?.status?.name &&
        existing.winner === meta?.winner;

      if (unchanged) return prev;

      const now = new Date().toISOString();
      const keepCustomName = existing && existing.isAutoName === false;
      const name = keepCustomName
        ? existing.name
        : buildAutoSaveName({ plies, botEnabled, botElo, playerColor });

      const nextSave: SavedPracticeGame = {
        id: activePracticeSaveId,
        name,
        isAutoName: !keepCustomName,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        playerColor,
        botElo,
        botEnabled,
        plies,
        status: meta?.status,
        winner: meta?.winner,
      };
      persistActivePracticeSaveId(activePracticeSaveId);
      return upsertPracticeSave(prev, nextSave);
    });
  }, [
    mode,
    activePracticeSaveId,
    plies,
    playerColor,
    botElo,
    botEnabled,
    meta?.status,
    meta?.winner,
  ]);

  const handleSavePracticeCopy = useCallback(
    (rawName: string) => {
      if (mode !== 'practice' || plies.length <= 1) return;
      const trimmed = rawName.trim();
      const newId = createPracticeSaveId();
      const now = new Date().toISOString();
      const copy: SavedPracticeGame = {
        id: newId,
        name:
          trimmed || buildAutoSaveName({ plies, botEnabled, botElo, playerColor }),
        isAutoName: !trimmed,
        createdAt: now,
        updatedAt: now,
        playerColor,
        botElo,
        botEnabled,
        plies,
        status: meta?.status,
        winner: meta?.winner,
      };
      setSavedPracticeGames((prev) => upsertPracticeSave(prev, copy));
      setActivePracticeSaveIdState(newId);
      persistActivePracticeSaveId(newId);
      setGameId(newId);
    },
    [mode, plies, botEnabled, botElo, playerColor, meta?.status, meta?.winner],
  );

  const handleRenamePracticeSave = useCallback((id: string, name: string) => {
    setSavedPracticeGames((prev) => renamePracticeSave(prev, id, name));
  }, []);

  const handleDeletePracticeSave = useCallback(
    (id: string) => {
      setSavedPracticeGames((prev) => deletePracticeSave(prev, id));
      if (id === activePracticeSaveId) {
        setActivePracticeSaveIdState(null);
        persistActivePracticeSaveId(null);
      }
    },
    [activePracticeSaveId],
  );

  const toggleBotEnabled = useCallback(
    (enabled: boolean) => {
      botRef.current?.cancelPending();
      setBotThinking(false);
      setBotEnabled(enabled);
      setMeta((prev) => {
        if (!prev || mode !== 'practice') return prev;
        if (!enabled) {
          return {
            ...prev,
            white: { name: 'White (Manual)' },
            black: { name: 'Black (Manual)' },
          };
        }
        const botInfo = { name: 'Coach Bot', rating: botElo };
        const humanInfo = { name: 'You' };
        return {
          ...prev,
          white: playerColor === 'white' ? humanInfo : botInfo,
          black: playerColor === 'black' ? humanInfo : botInfo,
        };
      });
    },
    [mode, botElo, playerColor],
  );

  const handleSelectPracticeSide = useCallback(
    (color: 'white' | 'black') => {
      if (mode !== 'practice' || plies.length <= 1) {
        startPracticeGame(color);
        return;
      }
      botRef.current?.cancelPending();
      setBotThinking(false);
      setPlayerColor(color);
      setOrientation(color);
      setMeta((prev) => {
        if (!prev || !botEnabled) return prev;
        const botInfo = { name: 'Coach Bot', rating: botElo };
        const humanInfo = { name: 'You' };
        return {
          ...prev,
          white: color === 'white' ? humanInfo : botInfo,
          black: color === 'black' ? humanInfo : botInfo,
        };
      });
    },
    [mode, plies.length, startPracticeGame, botEnabled, botElo],
  );

  // Sync bot Elo rating label in PlayerBar if user adjusts Elo mid-game
  useEffect(() => {
    if (mode !== 'practice' || !botEnabled) return;
    setMeta((prev) => {
      if (!prev) return prev;
      const botSide = playerColor === 'white' ? 'black' : 'white';
      return {
        ...prev,
        [botSide]: { name: 'Coach Bot', rating: botElo },
      };
    });
  }, [botElo, botEnabled, mode, playerColor]);

  // Mid-Game Coach Freeze: pause bot right after player makes a mistake/blunder
  const latestPlyForFreeze = plies.length > 0 ? plies[plies.length - 1] : null;
  const freezeTurn: 'white' | 'black' =
    latestPlyForFreeze?.fen.split(' ')[1] === 'b' ? 'black' : 'white';
  const freezeCandidateActive =
    mode === 'practice' &&
    botEnabled &&
    coachFreezeEnabled &&
    streamState === 'live' &&
    Boolean(latestPlyForFreeze && latestPlyForFreeze.ply >= 1) &&
    freezeTurn !== playerColor &&
    latestPlyForFreeze?.ply !== dismissedFreezePly;

  const latestFreezeClassification = useMemo(() => {
    if (!latestPlyForFreeze || latestPlyForFreeze.ply < 1 || !latestPlyForFreeze.uci) {
      return undefined;
    }
    const before = analyses[latestPlyForFreeze.ply - 1];
    const after = analyses[latestPlyForFreeze.ply];
    if (!before?.final || !after?.final) return undefined;
    const mover: 'white' | 'black' =
      latestPlyForFreeze.ply % 2 === 1 ? 'white' : 'black';
    return classifyMove(latestPlyForFreeze.uci, mover, before, after);
  }, [latestPlyForFreeze, analyses]);

  const awaitingFreezeEval = freezeCandidateActive && !latestFreezeClassification;

  const midGameFreeze =
    freezeCandidateActive &&
    Boolean(
      latestFreezeClassification &&
        (latestFreezeClassification.rating === 'blunder' ||
          latestFreezeClassification.rating === 'mistake'),
    )
      ? {
          ply: latestPlyForFreeze!.ply,
          san: latestPlyForFreeze!.san ?? latestPlyForFreeze!.uci ?? '',
          classification: latestFreezeClassification!,
        }
      : null;

  useEffect(() => {
    if (!midGameFreeze) return;
    if (lastFreezeSoundPlyRef.current === midGameFreeze.ply) return;
    lastFreezeSoundPlyRef.current = midGameFreeze.ply;
    playSound('error', { volume: 0.65 });
  }, [midGameFreeze]);

  // Bot move execution loop in Practice Mode
  useEffect(() => {
    if (
      mode !== 'practice' ||
      !botEnabled ||
      streamState !== 'live' ||
      plies.length === 0 ||
      awaitingFreezeEval ||
      midGameFreeze !== null
    ) {
      return;
    }
    const latest = plies[plies.length - 1];
    const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';
    if (turn === playerColor) return;

    let cancelled = false;
    setBotThinking(true);
    setHintVisible(false);
    setCoachHintVisible(false);

    const timer = window.setTimeout(async () => {
      if (cancelled || !botRef.current) return;
      const uci = await botRef.current.getMove(latest.fen, botElo, botStyle);
      if (cancelled || !uci) {
        if (!cancelled) setBotThinking(false);
        return;
      }

      try {
        const chess = new Chess(latest.fen);
        const move = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
        if (!move) {
          setBotThinking(false);
          return;
        }
        const nextRecord: PlyRecord = {
          ply: latest.ply + 1,
          fen: chess.fen(),
          uci: `${move.from}${move.to}${move.promotion ?? ''}`,
          san: move.san,
        };
        const term = evalTerminalState(chess, turn);
        setPlies((prev) => {
          const next = [...prev, nextRecord];
          prevPlyCountRef.current = next.length;
          return next;
        });
        if (followingLiveRef.current) {
          setViewPly(nextRecord.ply);
        }
        if (term) {
          setMeta((m) => (m ? { ...m, status: term.status, winner: term.winner } : m));
          setStreamState('finished');
        }
      } finally {
        if (!cancelled) {
          setBotThinking(false);
        }
      }
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      botRef.current?.cancelPending();
      setBotThinking(false);
    };
  }, [
    mode,
    botEnabled,
    streamState,
    plies,
    playerColor,
    botElo,
    botStyle,
    awaitingFreezeEval,
    midGameFreeze,
  ]);

  const handlePlayBotMoveNow = useCallback(async () => {
    if (mode !== 'practice' || streamState !== 'live' || botThinking || plies.length === 0) {
      return;
    }
    const latest = plies[plies.length - 1];
    if (!latest) return;
    if (!botRef.current) {
      botRef.current = new StockfishBot();
    } else {
      botRef.current.cancelPending();
    }

    const seqAtStart = practiceSeqRef.current;
    const plyAtStart = latest.ply;
    const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';

    setWalkthrough(null);
    setHintVisible(false);
    setCoachHintVisible(false);
    setViewPly(latest.ply);
    setFollowingLive(true);
    setBotThinking(true);

    try {
      const uci = await botRef.current.getMove(latest.fen, botElo, botStyle);
      if (practiceSeqRef.current !== seqAtStart || !uci) return;

      const chess = new Chess(latest.fen);
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!move) return;

      const nextPly = latest.ply + 1;
      const nextRecord: PlyRecord = {
        ply: nextPly,
        fen: chess.fen(),
        uci: `${move.from}${move.to}${move.promotion ?? ''}`,
        san: move.san,
      };
      const term = evalTerminalState(chess, turn);
      pendingBadgePlyRef.current = nextPly;

      setPlies((prev) => {
        if (prev.length === 0 || prev[prev.length - 1].ply !== plyAtStart) {
          return prev;
        }
        const next = [...prev, nextRecord];
        prevPlyCountRef.current = next.length;
        return next;
      });
      setViewPly(nextPly);
      setFollowingLive(true);
      if (term) {
        setMeta((m) => (m ? { ...m, status: term.status, winner: term.winner } : m));
        setStreamState('finished');
        playGameEndSound();
      }
    } finally {
      setBotThinking(false);
    }
  }, [mode, streamState, botThinking, plies, botElo, botStyle]);

  const applyPracticePlayerMove = useCallback(
    (from: string, to: string, promotion?: string) => {
      if (mode !== 'practice' || streamState !== 'live' || botThinking) return;
      const latest = plies[plies.length - 1];
      if (!latest) return;
      const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';
      if (botEnabled && turn !== playerColor) return;

      try {
        const chess = new Chess(latest.fen);
        const move = chess.move({ from, to, promotion });
        if (!move) return;

        const nextPly = latest.ply + 1;
        const nextRecord: PlyRecord = {
          ply: nextPly,
          fen: chess.fen(),
          uci: `${move.from}${move.to}${move.promotion ?? ''}`,
          san: move.san,
        };
        const term = evalTerminalState(chess, turn);

        pendingBadgePlyRef.current = nextPly;
        if (!activePracticeSaveId) {
          const freshId = createPracticeSaveId();
          setActivePracticeSaveIdState(freshId);
          persistActivePracticeSaveId(freshId);
          setGameId(freshId);
        }
        setHintVisible(false);
        setCoachHintVisible(false);
        setWalkthrough(null);
        setPendingPromo(null);
        setPlies((prev) => {
          const next = [...prev, nextRecord];
          prevPlyCountRef.current = next.length;
          return next;
        });
        setViewPly(nextPly);
        setFollowingLive(true);

        if (term) {
          setMeta((m) => (m ? { ...m, status: term.status, winner: term.winner } : m));
          setStreamState('finished');
          playGameEndSound();
        }
      } catch {
        // ignore illegal move
      }
    },
    [mode, streamState, botThinking, plies, botEnabled, playerColor, activePracticeSaveId],
  );

  const handleBoardMove = useCallback(
    (from: string, to: string) => {
      if (mode !== 'practice' || !followingLive || streamState !== 'live' || botThinking) {
        return;
      }
      const latest = plies[plies.length - 1];
      if (!latest) return;
      if (isPromotionMove(latest.fen, from, to)) {
        setPendingPromo({ from, to });
        return;
      }
      applyPracticePlayerMove(from, to);
    },
    [mode, followingLive, streamState, botThinking, plies, applyPracticePlayerMove],
  );

  const handlePracticeTakeback = useCallback(() => {
    if (mode !== 'practice' || plies.length <= 1) return;
    botRef.current?.cancelPending();
    setBotThinking(false);
    setHintVisible(false);
    setCoachHintVisible(false);
    setWalkthrough(null);
    setPendingPromo(null);
    setBoardBadge(null);
    setDismissedFreezePly(null);
    lastFreezeSoundPlyRef.current = null;
    pendingBadgePlyRef.current = null;

    const latest = plies[plies.length - 1];
    const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';
    const stepsBack = !botEnabled ? 1 : turn === playerColor && plies.length >= 3 ? 2 : 1;
    const nextPlies = plies.slice(0, plies.length - stepsBack);

    prevPlyCountRef.current = nextPlies.length;
    setPlies(nextPlies);
    setViewPly(nextPlies.length - 1);
    setFollowingLive(true);
    setMeta((m) => (m ? { ...m, status: undefined, winner: undefined } : m));
    setStreamState('live');
  }, [mode, plies, botEnabled, playerColor]);

  const handleCopyPlayUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const handleStartNewLocalGame = async () => {
    const preset = TIME_CONTROL_PRESETS[localPresetIdx] ?? TIME_CONTROL_PRESETS[3];
    try {
      await createLocalGame({
        initialSec: preset.initialSec,
        incrementSec: preset.incrementSec,
      });
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to start local game');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseLichessGameId(urlInput);
    if (!parsed) {
      setStreamState('error');
      setStatusMessage('Enter a valid Lichess game URL or 8-character game ID.');
      return;
    }
    startWatching(parsed);
  };

  const handleWatchTv = async () => {
    setTvLoading(true);
    try {
      const id = await fetchLichessTvGameId();
      setUrlInput(`https://lichess.org/${id}`);
      startWatching(id);
    } catch (err) {
      setStreamState('error');
      setStatusMessage(
        err instanceof Error ? err.message : 'Failed to load Lichess TV game.',
      );
    } finally {
      setTvLoading(false);
    }
  };

  const latestPly = Math.max(0, plies.length - 1);

  const handleSelectPly = useCallback(
    (ply: number) => {
      const clamped = Math.max(0, Math.min(latestPly, ply));
      setWalkthrough(null);
      setViewPly(clamped);
      setFollowingLive(clamped === latestPly);
    },
    [latestPly],
  );

  // Keyboard navigation (steps walkthrough if active, otherwise game plies)
  useEffect(() => {
    if (mode === 'analyze') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (walkthrough) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setWalkthrough((prev) =>
            prev ? { ...prev, stepIndex: Math.max(0, prev.stepIndex - 1) } : null,
          );
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setWalkthrough((prev) =>
            prev
              ? {
                  ...prev,
                  stepIndex: Math.min(prev.steps.length - 1, prev.stepIndex + 1),
                }
              : null,
          );
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setWalkthrough(null);
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSelectPly(viewPly - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleSelectPly(viewPly + 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        handleSelectPly(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        handleSelectPly(latestPly);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, viewPly, latestPly, handleSelectPly, walkthrough]);

  // Classify all moves whose before & after analyses are finalized
  const classifications = useMemo(() => {
    const result: Record<number, MoveClassification> = {};
    for (let i = 1; i < plies.length; i++) {
      const curr = plies[i];
      const before = analyses[i - 1];
      const after = analyses[i];
      if (!curr.uci || !before?.final || !after?.final) continue;
      const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
      result[curr.ply] = classifyMove(curr.uci, mover, before, after);
    }
    return result;
  }, [plies, analyses]);

  // Trigger big stream-style rating badge when a new live move finishes classifying
  useEffect(() => {
    const pendingPly = pendingBadgePlyRef.current;
    if (pendingPly === null) return;
    const cls = classifications[pendingPly];
    if (!cls) return;

    pendingBadgePlyRef.current = null;
    const moveRecord = plies[pendingPly];
    setBoardBadge({
      key: `${gameId ?? 'g'}-${pendingPly}`,
      rating: cls.rating,
      san: moveRecord?.san ?? moveRecord?.uci ?? null,
    });

    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
    }
    badgeTimerRef.current = window.setTimeout(() => {
      setBoardBadge(null);
      badgeTimerRef.current = null;
    }, 2600);
  }, [classifications, plies, gameId]);

  const activeRecord = plies[viewPly];
  const currentFen = activeRecord?.fen ?? START_FEN;
  const activeAnalysis = analyses[viewPly];
  const liveAnalysis = analyses[latestPly];
  const barEval = (followingLive ? liveAnalysis : activeAnalysis)?.eval;

  const sideToMove = currentFen.split(' ')[1] === 'b' ? 'black' : 'white';
  const liveTurn =
    (plies[latestPly]?.fen ?? START_FEN).split(' ')[1] === 'b' ? 'black' : 'white';

  // Compute displayed clocks
  const baseWc = activeRecord?.wc;
  const baseBc = activeRecord?.bc;
  const isLiveTicking =
    mode !== 'practice' && streamState === 'live' && followingLive && plies.length >= 3;
  const whiteClock =
    baseWc !== undefined && isLiveTicking && liveTurn === 'white'
      ? Math.max(0, baseWc - clockElapsedSec)
      : baseWc;
  const blackClock =
    baseBc !== undefined && isLiveTicking && liveTurn === 'black'
      ? Math.max(0, baseBc - clockElapsedSec)
      : baseBc;

  const whitePlayer = meta?.white ?? { name: 'White' };
  const blackPlayer = meta?.black ?? { name: 'Black' };

  const topColor = orientation === 'white' ? 'black' : 'white';
  const bottomColor = orientation === 'white' ? 'white' : 'black';

  const finalizedCount = useMemo(
    () => plies.reduce((acc, p) => (analyses[p.ply]?.final ? acc + 1 : acc), 0),
    [plies, analyses],
  );

  // Play piece sounds on live moves, stepping forward, or rewinding backward
  useEffect(() => {
    if (mode === 'analyze') {
      prevSoundViewRef.current = { gameId, ply: viewPly, san: plies[viewPly]?.san ?? null };
      return;
    }
    if (walkthrough) return;

    const prev = prevSoundViewRef.current;
    const currentSan = plies[viewPly]?.san ?? null;

    if (prev.gameId !== gameId) {
      prevSoundViewRef.current = { gameId, ply: viewPly, san: currentSan };
      return;
    }
    if (prev.ply === viewPly) {
      if (prev.san !== currentSan) {
        prevSoundViewRef.current = { gameId, ply: viewPly, san: currentSan };
      }
      return;
    }

    const prevPly = prev.ply;
    const prevSan = prev.san;
    prevSoundViewRef.current = { gameId, ply: viewPly, san: currentSan };

    if (viewPly > prevPly) {
      const mover: 'white' | 'black' = viewPly % 2 === 1 ? 'white' : 'black';
      const isOpponent = mode === 'practice' && botEnabled && mover !== playerColor;
      playMoveSound({ san: currentSan, isOpponent });
    } else {
      playMoveSound({ san: prevSan ?? currentSan });
    }
  }, [mode, gameId, viewPly, plies, walkthrough, botEnabled, playerColor]);

  // Play piece sounds when stepping through Coach Walkthroughs
  useEffect(() => {
    if (mode === 'analyze' || !walkthrough) {
      prevWalkthroughStepRef.current = null;
      return;
    }
    const key = `${walkthrough.kind}-${walkthrough.targetPly}`;
    const stepIndex = walkthrough.stepIndex;
    const stepSan = walkthrough.steps[stepIndex]?.san ?? null;
    const prev = prevWalkthroughStepRef.current;
    prevWalkthroughStepRef.current = { key, stepIndex, san: stepSan };

    if (!prev || prev.key !== key) {
      if (stepIndex > 0) {
        playMoveSound({ san: stepSan });
      }
      return;
    }
    if (prev.stepIndex !== stepIndex) {
      if (stepIndex > prev.stepIndex) {
        playMoveSound({ san: stepSan });
      } else {
        playMoveSound({ san: prev.san ?? stepSan });
      }
    }
  }, [mode, walkthrough]);

  // Interactive legal moves for Practice Mode
  const practiceCanMove =
    mode === 'practice' &&
    !walkthrough &&
    followingLive &&
    streamState === 'live' &&
    (!botEnabled || liveTurn === playerColor) &&
    !botThinking;

  const practiceDests = useMemo(() => {
    if (!practiceCanMove) return undefined;
    return computeDests(currentFen);
  }, [practiceCanMove, currentFen]);

  const readyBestMove =
    activeAnalysis &&
    (activeAnalysis.final || activeAnalysis.depth >= Math.min(14, targetDepthPlies))
      ? activeAnalysis.bestMove
      : null;

  const hintMoveUci = mode === 'practice' && hintVisible ? readyBestMove : null;
  const hintSan = hintMoveUci ? uciMoveToSan(currentFen, hintMoveUci) : null;
  const liveBestSan = readyBestMove ? uciMoveToSan(currentFen, readyBestMove) : null;
  const liveBestLineSan = uciPvToSan(
    currentFen,
    activeAnalysis?.pv,
    Math.max(2, Math.min(6, targetDepthPlies)),
  );
  const coachBestSan = mode === 'practice' && coachHintVisible ? liveBestSan : null;
  const coachBestLineSan =
    mode === 'practice' && coachHintVisible ? liveBestLineSan : null;

  const toggleCommentary = useCallback(() => {
    setCommentaryEnabled((prev) => {
      const next = !prev;
      window.localStorage.setItem('lcc-commentary-enabled', String(next));
      if (!next) setWalkthrough(null);
      return next;
    });
  }, []);

  const activeCommentary = useMemo(() => {
    if (mode !== 'practice' || !commentaryEnabled) return null;
    return pickPracticeCommentary({
      plies,
      analyses,
      classifications,
      playerColor,
      anySide: !botEnabled,
      viewPly,
      followingLive,
      previewTargetPly: walkthrough?.targetPly ?? null,
    });
  }, [
    mode,
    commentaryEnabled,
    plies,
    analyses,
    classifications,
    playerColor,
    botEnabled,
    viewPly,
    followingLive,
    walkthrough?.targetPly,
  ]);

  const baseCommentaryShapes = activeCommentary
    ? viewPly === activeCommentary.ply - 1
      ? activeCommentary.previewShapes
      : viewPly === activeCommentary.ply
        ? activeCommentary.afterShapes
        : undefined
    : undefined;

  const boardDisplay = useMemo(
    () =>
      getWalkthroughBoardState(
        walkthrough,
        currentFen,
        activeRecord?.uci ?? null,
        baseCommentaryShapes,
      ),
    [walkthrough, currentFen, activeRecord?.uci, baseCommentaryShapes],
  );

  const walkthroughStep = walkthrough
    ? walkthrough.steps[walkthrough.stepIndex]
    : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Sparkles size={19} className="brand-icon" />
          </div>
          <div className="brand-text">
            <h1>ChessComms</h1>
            <span className="brand-sub">Personal AI Chess Coach</span>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Primary Modes">
          <button
            type="button"
            className={`nav-tab ${mode === 'practice' ? 'nav-tab-active' : ''}`}
            onClick={openPracticeMode}
          >
            <Bot size={16} />
            <span>Practice &amp; Lab</span>
          </button>

          <button
            type="button"
            className={`nav-tab ${mode === 'analyze' ? 'nav-tab-active' : ''}`}
            onClick={() => {
              streamRef.current?.stop();
              localStopRef.current?.();
              botRef.current?.cancelPending();
              setMode('analyze');
            }}
          >
            <History size={16} />
            <span>Analyze Games</span>
          </button>

          <button
            type="button"
            className={`nav-tab ${mode === 'coach' ? 'nav-tab-active' : ''}`}
            onClick={() => {
              streamRef.current?.stop();
              localStopRef.current?.();
              botRef.current?.cancelPending();
              setMode('coach');
            }}
          >
            <Award size={16} />
            <span>Personal Coach</span>
          </button>

          <button
            type="button"
            className={`nav-tab ${mode === 'lichess' ? 'nav-tab-active' : ''}`}
            onClick={() => {
              localStopRef.current?.();
              botRef.current?.cancelPending();
              setMode('lichess');
            }}
          >
            <Tv size={16} />
            <span>Watch Live</span>
          </button>

          <button
            type="button"
            className={`nav-tab ${mode === 'local' ? 'nav-tab-active' : ''}`}
            onClick={startLocalEvent}
          >
            <Wifi size={16} />
            <span>Local Wi-Fi</span>
          </button>
        </nav>

        <div className="topbar-actions">
          <button
            type="button"
            className={`horizon-pill-btn ${gradingSettings.beginnerMode ? 'horizon-pill-beginner' : ''}`}
            onClick={() =>
              updateGradingSettings({
                ...gradingSettings,
                beginnerMode: !gradingSettings.beginnerMode,
              })
            }
            title="Toggle Beginner lookahead grading vs Full 18-ply engine"
          >
            <span>
              {gradingSettings.beginnerMode
                ? `Beginner • ${gradingSettings.lookaheadMoves}m`
                : 'Full d18'}
            </span>
          </button>

          {mode !== 'analyze' && mode !== 'coach' && (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                }
                title="Flip board"
              >
                <ArrowLeftRight size={15} />
                <span>Flip</span>
              </button>

              <button
                type="button"
                className={`btn btn-ghost btn-sm ${showBestMoveArrow ? 'btn-active' : ''}`}
                onClick={() => setShowBestMoveArrow((v) => !v)}
                title="Toggle engine best move arrow"
              >
                {showBestMoveArrow ? <Eye size={15} /> : <EyeOff size={15} />}
                <span>Best</span>
              </button>

              <button
                type="button"
                className={`btn btn-ghost btn-sm ${soundEnabled ? 'btn-active' : ''}`}
                onClick={toggleSound}
                title={soundEnabled ? 'Mute board sounds' : 'Unmute board sounds'}
              >
                {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
              </button>

              {plies.length > 0 && !followingLive && (
                <button
                  type="button"
                  className="btn btn-live-jump btn-sm"
                  onClick={() => handleSelectPly(latestPly)}
                >
                  <Radio size={14} />
                  <span>Live</span>
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {mode === 'analyze' ? (
        <GameAnalysisView
          initialGameId={initialAnalyzeGameId}
          initialPly={initialAnalyzePly}
          aiModel={aiModel}
          onChangeAiModel={updateAiModel}
          gradingSettings={gradingSettings}
          onChangeGradingSettings={updateGradingSettings}
          soundEnabled={soundEnabled}
          onToggleSound={toggleSound}
        />
      ) : mode === 'coach' ? (
        <PersonalCoachView
          aiModel={aiModel}
          onChangeAiModel={updateAiModel}
          gradingSettings={gradingSettings}
          onOpenGameInAnalyze={(gid, ply) => {
            setInitialAnalyzeGameId(gid);
            setInitialAnalyzePly(typeof ply === 'number' ? ply : null);
            setMode('analyze');
          }}
        />
      ) : (
      <main className="main-grid">
        <section className="stage-column">
          {midGameFreeze && !walkthrough && (
            <div
              className={`coach-freeze-banner freeze-${midGameFreeze.classification.rating}`}
            >
              <div className="coach-freeze-head">
                <div className="coach-freeze-title">
                  <ShieldAlert size={17} />
                  <strong>
                    Coach Freeze —{' '}
                    {midGameFreeze.classification.rating === 'blunder'
                      ? 'Blunder'
                      : 'Mistake'}{' '}
                    ({midGameFreeze.san})
                  </strong>
                  <span className="coach-freeze-drop">
                    -{Math.round(midGameFreeze.classification.winLoss)}% win chance
                  </span>
                </div>
                <span className="coach-freeze-sub">Bot paused so you can fix this now</span>
              </div>

              {activeCommentary && activeCommentary.why && (
                <p className="coach-freeze-why">{activeCommentary.why}</p>
              )}

              <div className="coach-freeze-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    handlePracticeTakeback();
                    setCoachHintVisible(true);
                  }}
                >
                  <RotateCcw size={14} />
                  <span>Undo &amp; Find Better Move</span>
                </button>

                {activeCommentary && activeCommentary.punishmentWalkthrough.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setWalkthrough({
                        kind: 'punishment',
                        targetPly: activeCommentary.ply,
                        stepIndex: 1,
                        steps: activeCommentary.punishmentWalkthrough,
                      })
                    }
                  >
                    <Swords size={14} />
                    <span>Watch Punishment</span>
                  </button>
                )}

                {activeCommentary && activeCommentary.betterWalkthrough.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setWalkthrough({
                        kind: 'better',
                        targetPly: activeCommentary.ply,
                        stepIndex: 1,
                        steps: activeCommentary.betterWalkthrough,
                      })
                    }
                  >
                    <Sparkles size={14} />
                    <span>Show Better Move</span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setDismissedFreezePly(midGameFreeze.ply)}
                >
                  <span>Play Anyway →</span>
                </button>
              </div>
            </div>
          )}

          {walkthrough && (
            <button
              type="button"
              className={`history-banner walkthrough-banner ${
                walkthrough.kind === 'punishment'
                  ? 'walkthrough-banner-punishment'
                  : 'walkthrough-banner-better'
              }`}
              onClick={() => setWalkthrough(null)}
            >
              <Radio size={15} />
              <span>
                {walkthrough.kind === 'punishment'
                  ? 'Punishment Walkthrough'
                  : 'Better Line Walkthrough'}{' '}
                • Step {walkthrough.stepIndex}/{walkthrough.steps.length - 1}
                {walkthroughStep?.san ? ` (${walkthroughStep.san})` : ' (Start)'} — Click
                to Return to Game
              </span>
            </button>
          )}

          {!walkthrough && !followingLive && plies.length > 0 && (
            <button
              type="button"
              className="history-banner"
              onClick={() => handleSelectPly(latestPly)}
            >
              <Radio size={15} />
              <span>
                Viewing move {viewPly} of {latestPly} — Click to jump to Live
              </span>
            </button>
          )}

          <div className="board-area">
            <EvalBar evalScore={barEval} orientation={orientation} />

            <div className="board-stack">
              <PlayerBar
                color={topColor}
                player={topColor === 'white' ? whitePlayer : blackPlayer}
                clockSec={topColor === 'white' ? whiteClock : blackClock}
                isTurn={streamState === 'live' && boardDisplay.sideToMove === topColor}
                isWinner={meta?.winner === topColor}
              />

              <ChessBoard
                fen={boardDisplay.fen}
                orientation={orientation}
                lastMoveUci={boardDisplay.lastMoveUci}
                bestMoveUci={readyBestMove}
                showBestMoveArrow={showBestMoveArrow && !walkthrough}
                badge={
                  walkthrough || (mode === 'practice' && !commentaryEnabled)
                    ? null
                    : boardBadge
                }
                enableBoardInput={mode === 'practice'}
                movableColor={
                  practiceCanMove
                    ? botEnabled
                      ? playerColor
                      : liveTurn
                    : undefined
                }
                dests={practiceDests}
                checkColor={boardDisplay.checkColor}
                hintMoveUci={walkthrough ? null : hintMoveUci}
                commentaryShapes={boardDisplay.shapes}
                onMove={handleBoardMove}
                pendingPromotion={pendingPromo}
                onSelectPromotion={(piece) => {
                  if (!pendingPromo) return;
                  applyPracticePlayerMove(pendingPromo.from, pendingPromo.to, piece);
                }}
              />

              <PlayerBar
                color={bottomColor}
                player={bottomColor === 'white' ? whitePlayer : blackPlayer}
                clockSec={bottomColor === 'white' ? whiteClock : blackClock}
                isTurn={streamState === 'live' && boardDisplay.sideToMove === bottomColor}
                isWinner={meta?.winner === bottomColor}
              />
            </div>
          </div>

          <EvalGraph
            plies={plies}
            analyses={analyses}
            classifications={classifications}
            viewPly={viewPly}
            onSelectPly={handleSelectPly}
          />
        </section>

        <aside className="sidebar-column">
          <div className="status-card">
            <div className="status-row">
              <span className={`status-badge state-${streamState}`}>
                {streamState === 'live' && <span className="live-dot" />}
                {streamState.toUpperCase()}
              </span>
              {meta?.speed && mode !== 'practice' && (
                <span className="meta-pill">
                  {meta.speed.toUpperCase()}
                  {meta.rated ? ' • RATED' : ''}
                </span>
              )}
              {gameId && mode === 'lichess' && (
                <a
                  href={`https://lichess.org/${gameId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="lichess-link"
                >
                  #{gameId}
                </a>
              )}
              {mode === 'local' && (
                <span className="lichess-link">LOCAL WI-FI MATCH</span>
              )}
              {mode === 'practice' && (
                <span className="practice-summary-tag">
                  {botEnabled ? `vs ${botElo} Elo` : 'Both Sides Lab'} •{' '}
                  {playerColor === 'white' ? 'White' : 'Black'} •{' '}
                  {gradingSettings.beginnerMode
                    ? `${gradingSettings.lookaheadMoves}m horizon`
                    : 'Full d18'}
                </span>
              )}
            </div>

            {mode === 'lichess' && (
              <form className="watch-panel-box" onSubmit={handleSubmit}>
                <div className="watch-panel-row">
                  <input
                    type="text"
                    className="url-input"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="Paste Lichess game URL or 8-char ID..."
                    aria-label="Lichess game URL or ID"
                  />
                  <button type="submit" className="btn btn-primary btn-sm">
                    Watch
                  </button>
                </div>
                <div className="watch-panel-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleWatchTv}
                    disabled={tvLoading}
                  >
                    <Tv size={14} />
                    <span>{tvLoading ? 'Loading...' : 'Watch Lichess TV'}</span>
                  </button>
                  {gameId && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => startWatching(gameId)}
                    >
                      <RefreshCw size={14} />
                      <span>Resync</span>
                    </button>
                  )}
                </div>
                <GradingHorizonControl
                  settings={gradingSettings}
                  onChange={updateGradingSettings}
                  compact
                />
              </form>
            )}

            {mode === 'practice' && (
              <div className="practice-box">
                <div className="practice-action-row practice-action-row-3">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => startPracticeGame(playerColor)}
                  >
                    <Plus size={15} />
                    <span>New Game</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={plies.length <= 1}
                    onClick={handlePracticeTakeback}
                  >
                    <RotateCcw size={15} />
                    <span>Takeback</span>
                  </button>

                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${practiceSettingsOpen ? 'btn-active' : ''}`}
                    onClick={() => setPracticeSettingsOpen((v) => !v)}
                    title="Configure opponent, Elo, AI model, and lookahead horizon"
                  >
                    <SlidersHorizontal size={15} />
                    <span>{practiceSettingsOpen ? 'Hide Setup' : 'Setup'}</span>
                  </button>
                </div>

                <div className="practice-action-row practice-action-row-3">
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${coachFreezeEnabled ? 'btn-coach-freeze-on' : ''}`}
                    disabled={!botEnabled}
                    onClick={() => {
                      setCoachFreezeEnabled((prev) => {
                        const next = !prev;
                        window.localStorage.setItem('lcc-coach-freeze', String(next));
                        if (!next) setDismissedFreezePly(null);
                        return next;
                      });
                    }}
                    title="Pause the bot immediately when you play a mistake or blunder so you can fix it mid-game"
                  >
                    <ShieldAlert size={14} />
                    <span>Freeze: {coachFreezeEnabled ? 'ON' : 'OFF'}</span>
                  </button>

                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${botStyle === 'human' ? 'btn-active' : ''}`}
                    disabled={!botEnabled}
                    onClick={() => {
                      setBotStyle((prev) => {
                        const next: BotPlayStyle = prev === 'human' ? 'standard' : 'human';
                        window.localStorage.setItem('lcc-bot-style', next);
                        return next;
                      });
                    }}
                    title="Human-Style plays aggressive checks, captures, and real human traps instead of passive bot moves"
                  >
                    <Swords size={14} />
                    <span>{botStyle === 'human' ? 'Human-Style' : 'Standard Bot'}</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={streamState !== 'live' || botThinking}
                    onClick={() => void handlePlayBotMoveNow()}
                    title="Have the AI play one move for the current side to move"
                  >
                    <Play size={15} />
                    <span>{botThinking ? 'Thinking...' : 'Play AI Move'}</span>
                  </button>
                </div>

                <div className="practice-action-row practice-action-row-2">
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${hintVisible ? 'btn-hint-active' : ''}`}
                    disabled={streamState !== 'live' || botThinking || !followingLive}
                    onClick={() => setHintVisible((v) => !v)}
                  >
                    <Lightbulb size={15} />
                    <span>{hintVisible ? 'Hide Hint' : 'Exact Hint'}</span>
                  </button>

                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${coachHintVisible ? 'btn-coach-hint-active' : ''}`}
                    disabled={streamState !== 'live' || botThinking || !followingLive}
                    onClick={() => setCoachHintVisible((v) => !v)}
                  >
                    <Sparkles size={15} />
                    <span>{coachHintVisible ? 'Hide Nudge' : 'Coach Nudge'}</span>
                  </button>
                </div>

                {practiceSettingsOpen && (
                  <div className="practice-settings-drawer">
                    <div className="practice-elo-row">
                      <span className="practice-elo-label">
                        Mode:{' '}
                        <strong>{botEnabled ? 'vs AI Bot' : 'Both Sides Lab'}</strong>
                      </span>
                      <div className="practice-side-toggle">
                        <button
                          type="button"
                          className={`side-chip ${botEnabled ? 'side-active' : ''}`}
                          onClick={() => toggleBotEnabled(true)}
                        >
                          AI On
                        </button>
                        <button
                          type="button"
                          className={`side-chip ${!botEnabled ? 'side-active' : ''}`}
                          onClick={() => toggleBotEnabled(false)}
                        >
                          Both Sides
                        </button>
                      </div>
                    </div>

                    <div className="practice-elo-row">
                      <label htmlFor="bot-elo-slider" className="practice-elo-label">
                        Bot Strength: <strong>{botElo} Elo</strong>
                      </label>
                      <div className="practice-side-toggle">
                        <button
                          type="button"
                          className={`side-chip ${playerColor === 'white' ? 'side-active' : ''}`}
                          onClick={() => handleSelectPracticeSide('white')}
                        >
                          White
                        </button>
                        <button
                          type="button"
                          className={`side-chip ${playerColor === 'black' ? 'side-active' : ''}`}
                          onClick={() => handleSelectPracticeSide('black')}
                        >
                          Black
                        </button>
                      </div>
                    </div>

                    <input
                      id="bot-elo-slider"
                      type="range"
                      min={400}
                      max={2800}
                      step={50}
                      value={botElo}
                      onChange={(e) => setBotElo(Number(e.target.value))}
                      className="elo-slider"
                    />

                    <div className="elo-presets">
                      {ELO_PRESETS.map((p) => (
                        <button
                          key={p.elo}
                          type="button"
                          className={`elo-preset-btn ${botElo === p.elo ? 'elo-preset-active' : ''}`}
                          onClick={() => setBotElo(p.elo)}
                        >
                          {p.label} ({p.elo})
                        </button>
                      ))}
                    </div>

                    <div className="practice-elo-row">
                      <span className="practice-elo-label">
                        AI Coach:{' '}
                        <strong>
                          {aiModel === 'deepseek-v4-pro' ? 'V4 Pro' : 'V4.1 1214'}
                        </strong>
                      </span>
                      <div className="practice-side-toggle">
                        <button
                          type="button"
                          className={`side-chip ${aiModel === 'deepseek-flash' ? 'side-active' : ''}`}
                          onClick={() => updateAiModel('deepseek-flash')}
                        >
                          V4.1 1214
                        </button>
                        <button
                          type="button"
                          className={`side-chip ${aiModel === 'deepseek-v4-pro' ? 'side-active' : ''}`}
                          onClick={() => updateAiModel('deepseek-v4-pro')}
                        >
                          V4 Pro
                        </button>
                        <button
                          type="button"
                          className={`side-chip ${commentaryEnabled ? 'side-active' : ''}`}
                          onClick={toggleCommentary}
                          title="Toggle live move commentary"
                        >
                          {commentaryEnabled ? 'Notes On' : 'Notes Off'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <GradingHorizonControl
                  settings={gradingSettings}
                  onChange={updateGradingSettings}
                />

                <SavedGamesPanel
                  saves={savedPracticeGames}
                  activeSaveId={activePracticeSaveId}
                  canSaveCurrent={plies.length > 1}
                  onLoadSave={loadPracticeSave}
                  onSaveAsCopy={handleSavePracticeCopy}
                  onRenameSave={handleRenamePracticeSave}
                  onDeleteSave={handleDeletePracticeSave}
                />
              </div>
            )}

            {mode === 'local' && (
              <div className="local-event-box">
                <div className="local-link-label">
                  Friends join on their phones (same Wi-Fi):
                </div>
                <div className="local-link-row">
                  <code className="local-link-code">
                    {lanUrls[0] ?? `${window.location.origin}/play`}
                  </code>
                  <button
                    type="button"
                    className="nav-btn"
                    title="Copy player link"
                    onClick={() =>
                      void handleCopyPlayUrl(
                        lanUrls[0] ?? `${window.location.origin}/play`,
                      )
                    }
                  >
                    {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
                {lanUrls.length > 1 && (
                  <div className="local-alt-ips">
                    Alt: {lanUrls.slice(1, 3).join(' • ')}
                  </div>
                )}
                <div className="local-host-controls">
                  <select
                    className="tc-select"
                    value={localPresetIdx}
                    onChange={(e) => setLocalPresetIdx(Number(e.target.value))}
                    aria-label="Local match time control"
                  >
                    {TIME_CONTROL_PRESETS.map((p, idx) => (
                      <option key={p.label} value={idx}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleStartNewLocalGame()}
                  >
                    <Plus size={14} />
                    <span>New Game</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={startLocalEvent}
                    title="Force fresh resync"
                  >
                    <RefreshCw size={14} />
                  </button>
                </div>
              </div>
            )}

            {meta?.status && (
              <div className="game-result-banner">{formatGameResult(meta)}</div>
            )}

            {statusMessage && (
              <div
                className={`status-message ${
                  streamState === 'error' ? 'msg-error' : ''
                }`}
              >
                {statusMessage}
              </div>
            )}
          </div>

          <AccuracyPanel
            plies={plies}
            classifications={classifications}
            whiteName={whitePlayer.name}
            blackName={blackPlayer.name}
            highlightSide={mode === 'practice' ? playerColor : undefined}
            targetDepthPlies={targetDepthPlies}
          />

          {mode === 'practice' ? (
            <>
              <div className="workspace-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={practiceTab === 'coach'}
                  className={`workspace-tab ${practiceTab === 'coach' ? 'workspace-tab-active' : ''}`}
                  onClick={() => setPracticeTab('coach')}
                >
                  <MessageSquareText size={14} />
                  <span>Live Coach &amp; Moves</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={practiceTab === 'chat'}
                  className={`workspace-tab ${practiceTab === 'chat' ? 'workspace-tab-active' : ''}`}
                  onClick={() => setPracticeTab('chat')}
                >
                  <MessageCircle size={14} />
                  <span>Ask Coach</span>
                </button>
              </div>

              {practiceTab === 'coach' ? (
                <div className="workspace-tab-panel">
                  {coachHintVisible && (
                    <CoachHintBanner
                      fen={currentFen}
                      sideToMove={sideToMove}
                      bestMoveSan={coachBestSan}
                      bestLineSan={coachBestLineSan}
                      evalText={formatEval(activeAnalysis?.eval)}
                      aiModel={aiModel}
                      exactHintVisible={hintVisible}
                      onShowExactHint={() => setHintVisible(true)}
                    />
                  )}

                  {hintVisible && (
                    <div className="practice-hint-banner">
                      <Lightbulb size={15} />
                      <span>
                        {hintSan
                          ? `Suggested move: ${hintSan}`
                          : 'Calculating best hint...'}
                      </span>
                    </div>
                  )}

                  {botThinking && (
                    <div className="practice-thinking">
                      Bot ({botElo}) is thinking...
                    </div>
                  )}

                  {activeCommentary && (
                    <CommentaryCard
                      commentary={activeCommentary}
                      aiModel={aiModel}
                      lookaheadMoves={effectiveLookaheadMoves}
                      walkthrough={walkthrough}
                      onStartWalkthrough={(kind, steps: WalkthroughStep[]) => {
                        setWalkthrough({
                          kind,
                          targetPly: activeCommentary.ply,
                          stepIndex: 0,
                          steps,
                        });
                      }}
                      onUpdateWalkthroughSteps={(steps: WalkthroughStep[]) => {
                        setWalkthrough((prev) =>
                          prev && prev.targetPly === activeCommentary.ply
                            ? { ...prev, steps }
                            : prev,
                        );
                      }}
                      onStepWalkthrough={(stepIndex) => {
                        setWalkthrough((prev) =>
                          prev
                            ? {
                                ...prev,
                                stepIndex: Math.max(
                                  0,
                                  Math.min(prev.steps.length - 1, stepIndex),
                                ),
                              }
                            : null,
                        );
                      }}
                      onExitWalkthrough={() => setWalkthrough(null)}
                    />
                  )}

                  <MoveList
                    plies={plies}
                    classifications={classifications}
                    viewPly={viewPly}
                    followingLive={followingLive}
                    onSelectPly={handleSelectPly}
                  />
                </div>
              ) : (
                <CoachChatPanel
                  gameKey={`practice-${gameId ?? 'session'}`}
                  aiModel={aiModel}
                  fen={boardDisplay.fen}
                  ply={viewPly}
                  plies={plies}
                  analyses={analyses}
                  classifications={classifications}
                  whiteName={whitePlayer.name}
                  blackName={blackPlayer.name}
                  result={meta?.status ? formatGameResult(meta) : '*'}
                  playedAs={playerColor}
                  evalText={formatEval(activeAnalysis?.eval)}
                  bestMoveSan={liveBestSan}
                  bestLineSan={liveBestLineSan}
                  lookaheadMoves={effectiveLookaheadMoves}
                  onSelectPly={handleSelectPly}
                />
              )}
            </>
          ) : (
            <MoveList
              plies={plies}
              classifications={classifications}
              viewPly={viewPly}
              followingLive={followingLive}
              onSelectPly={handleSelectPly}
            />
          )}

          <div className="engine-strip">
            <Cpu size={15} />
            <span>
              {plies.length === 0
                ? 'Stockfish 19 WASM ready'
                : analyzingPly !== null
                  ? `Grading ply ${analyzingPly} (${finalizedCount}/${plies.length})`
                  : `Graded all ${plies.length} positions (${
                      gradingSettings.beginnerMode
                        ? `${gradingSettings.lookaheadMoves}m horizon`
                        : 'Full d18'
                    })`}
            </span>
            <span className="engine-eval-chip">
              {formatEval(activeAnalysis?.eval)}
              {activeAnalysis ? ` d${activeAnalysis.depth}` : ''}
            </span>
          </div>
        </aside>
      </main>
      )}
    </div>
  );
}

export default App;
