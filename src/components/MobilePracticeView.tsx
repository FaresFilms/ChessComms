import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ChevronDown,
  ChevronUp,
  Cpu,
  Eye,
  EyeOff,
  Lightbulb,
  MessageSquareText,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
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
} from '../analysis/chessHelpers';
import {
  getStoredAiModel,
  type AiCoachModel,
} from '../analysis/aiCommentary';
import { classifyMove, formatEval } from '../analysis/classify';
import {
  getWalkthroughBoardState,
  pickPracticeCommentary,
  type ActiveWalkthrough,
  type WalkthroughStep,
} from '../analysis/commentary';
import {
  getTargetPliesDepth,
  loadGradingSettings,
  persistGradingSettings,
  type GradingSettings,
} from '../analysis/gradingSettings';
import {
  buildAutoSaveName,
  createPracticeSaveId,
  deletePracticeSave,
  getActivePracticeSaveId,
  loadSavedPracticeGames,
  renamePracticeSave,
  setActivePracticeSaveId as persistActivePracticeSaveId,
  upsertPracticeSave,
  type SavedPracticeGame,
} from '../analysis/practiceSaves';
import {
  isSoundEnabled,
  playGameEndSound,
  playGameStartSound,
  playMoveSound,
  preloadSounds,
  setSoundEnabled as persistSoundEnabled,
} from '../analysis/sounds';
import { StockfishBot } from '../engine/bot';
import { StockfishManager } from '../engine/stockfish';
import type { MoveClassification, PlyRecord, PositionAnalysis } from '../types';
import { AccuracyPanel } from './AccuracyPanel';
import { ChessBoard, type BoardBadge } from './ChessBoard';
import { CoachHintBanner } from './CoachHintBanner';
import { CommentaryCard } from './CommentaryCard';
import { EvalBar } from './EvalBar';
import { EvalGraph } from './EvalGraph';
import { GradingHorizonControl } from './GradingHorizonControl';
import { MoveList } from './MoveList';
import { PlayerBar } from './PlayerBar';
import { SavedGamesPanel } from './SavedGamesPanel';

export function MobilePracticeView() {
  const [savedGames, setSavedGames] = useState<SavedPracticeGame[]>(() =>
    loadSavedPracticeGames(),
  );
  const [activeSaveId, setActiveSaveIdState] = useState<string | null>(() => {
    const existing = loadSavedPracticeGames();
    const activeId = getActivePracticeSaveId();
    const restored = (activeId && existing.find((g) => g.id === activeId)) || existing[0];
    return restored ? restored.id : createPracticeSaveId();
  });
  const [initialSave] = useState<SavedPracticeGame | null>(() => {
    const existing = loadSavedPracticeGames();
    const activeId = getActivePracticeSaveId();
    return (activeId && existing.find((g) => g.id === activeId)) || existing[0] || null;
  });

  const [botElo, setBotElo] = useState(() => initialSave?.botElo ?? 1200);
  const [playerColor, setPlayerColor] = useState<'white' | 'black'>(
    () => initialSave?.playerColor ?? 'white',
  );
  const [botEnabled, setBotEnabled] = useState(() => initialSave?.botEnabled ?? true);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const [soundEnabled, setSoundEnabledState] = useState(() => isSoundEnabled());
  const toggleSound = useCallback(() => {
    setSoundEnabledState((prev) => {
      const next = !prev;
      persistSoundEnabled(next);
      return next;
    });
  }, []);
  const [plies, setPlies] = useState<PlyRecord[]>(() =>
    initialSave && initialSave.plies.length > 0
      ? initialSave.plies
      : [{ ply: 0, fen: START_FEN, uci: null, san: null }],
  );
  const [analyses, setAnalyses] = useState<Record<number, PositionAnalysis>>({});
  const [analyzingPly, setAnalyzingPly] = useState<number | null>(null);
  const [viewPly, setViewPly] = useState(() =>
    initialSave && initialSave.plies.length > 0 ? initialSave.plies.length - 1 : 0,
  );
  const [followingLive, setFollowingLive] = useState(true);
  const [botThinking, setBotThinking] = useState(false);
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
  const [showBestMoveArrow, setShowBestMoveArrow] = useState(false);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(
    null,
  );
  const [boardBadge, setBoardBadge] = useState<BoardBadge | null>(null);
  const [gameResult, setGameResult] = useState<{
    status: { id: number; name: string };
    winner?: 'white' | 'black';
  } | null>(() =>
    initialSave?.status
      ? { status: initialSave.status, winner: initialSave.winner }
      : null,
  );

  const engineRef = useRef<StockfishManager | null>(null);
  const botRef = useRef<StockfishBot | null>(null);
  const gameSeqRef = useRef(1);
  const followingLiveRef = useRef(true);
  const pendingBadgePlyRef = useRef<number | null>(null);
  const badgeTimerRef = useRef<number | null>(null);
  const prevSoundViewRef = useRef<{
    seq: number;
    ply: number;
    san: string | null;
  }>({
    seq: 1,
    ply: initialSave && initialSave.plies.length > 0 ? initialSave.plies.length - 1 : 0,
    san:
      initialSave && initialSave.plies.length > 0
        ? initialSave.plies[initialSave.plies.length - 1]?.san ?? null
        : null,
  });
  const prevWalkthroughStepRef = useRef<{
    key: string;
    stepIndex: number;
    san: string | null;
  } | null>(null);

  followingLiveRef.current = followingLive;

  useEffect(() => {
    preloadSounds();
  }, []);

  const initialDepthRef = useRef(targetDepthPlies);
  useEffect(() => {
    const engine = new StockfishManager((nextAnalyses, nextAnalyzingPly) => {
      setAnalyses(nextAnalyses);
      setAnalyzingPly(nextAnalyzingPly);
    }, initialDepthRef.current);
    const bot = new StockfishBot();
    engineRef.current = engine;
    botRef.current = bot;

    return () => {
      engine.destroy();
      bot.destroy();
      engineRef.current = null;
      botRef.current = null;
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setTargetDepth(targetDepthPlies);
  }, [targetDepthPlies]);

  useEffect(() => {
    engineRef.current?.syncPositions(plies);
  }, [plies]);

  const startNewGame = useCallback(
    (nextColor: 'white' | 'black' = playerColor) => {
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
        badgeTimerRef.current = null;
      }
      botRef.current?.cancelPending();
      gameSeqRef.current += 1;
      pendingBadgePlyRef.current = null;

      const freshId = createPracticeSaveId();
      setActiveSaveIdState(freshId);
      persistActivePracticeSaveId(freshId);
      setPlayerColor(nextColor);
      setBotThinking(false);
      setHintVisible(false);
      setCoachHintVisible(false);
      setWalkthrough(null);
      setPendingPromo(null);
      setBoardBadge(null);
      setGameResult(null);
      setAnalyses({});
      setAnalyzingPly(null);
      setViewPly(0);
      setFollowingLive(true);
      setPlies([{ ply: 0, fen: START_FEN, uci: null, san: null }]);
      engineRef.current?.reset();
      playGameStartSound();
    },
    [playerColor],
  );

  const loadSave = useCallback((save: SavedPracticeGame) => {
    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = null;
    }
    botRef.current?.cancelPending();
    gameSeqRef.current += 1;
    pendingBadgePlyRef.current = null;

    const restoredPlies =
      save.plies.length > 0
        ? save.plies
        : [{ ply: 0, fen: START_FEN, uci: null, san: null }];
    const lastIdx = Math.max(0, restoredPlies.length - 1);
    prevSoundViewRef.current = {
      seq: gameSeqRef.current,
      ply: lastIdx,
      san: restoredPlies[lastIdx]?.san ?? null,
    };

    setActiveSaveIdState(save.id);
    persistActivePracticeSaveId(save.id);
    setPlayerColor(save.playerColor === 'black' ? 'black' : 'white');
    setBotElo(typeof save.botElo === 'number' ? save.botElo : 1200);
    setBotEnabled(save.botEnabled !== false);
    setBotThinking(false);
    setHintVisible(false);
    setCoachHintVisible(false);
    setWalkthrough(null);
    setPendingPromo(null);
    setBoardBadge(null);
    setGameResult(
      save.status ? { status: save.status, winner: save.winner } : null,
    );
    setAnalyses({});
    setAnalyzingPly(null);
    setViewPly(lastIdx);
    setFollowingLive(true);
    setPlies(restoredPlies);
    engineRef.current?.reset();
  }, []);

  // Auto-save mobile practice progress whenever moves or settings change
  useEffect(() => {
    if (!activeSaveId || plies.length <= 1) return;
    setSavedGames((prev) => {
      const existing = prev.find((g) => g.id === activeSaveId);
      const latestFen = plies[plies.length - 1]?.fen ?? '';
      const existingFen = existing?.plies[existing.plies.length - 1]?.fen ?? '';
      const unchanged =
        existing &&
        existing.plies.length === plies.length &&
        existingFen === latestFen &&
        existing.playerColor === playerColor &&
        existing.botElo === botElo &&
        existing.botEnabled === botEnabled &&
        existing.status?.name === gameResult?.status?.name &&
        existing.winner === gameResult?.winner;

      if (unchanged) return prev;

      const now = new Date().toISOString();
      const keepCustomName = existing && existing.isAutoName === false;
      const name = keepCustomName
        ? existing.name
        : buildAutoSaveName({ plies, botEnabled, botElo, playerColor });

      const nextSave: SavedPracticeGame = {
        id: activeSaveId,
        name,
        isAutoName: !keepCustomName,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        playerColor,
        botElo,
        botEnabled,
        plies,
        status: gameResult?.status,
        winner: gameResult?.winner,
      };
      persistActivePracticeSaveId(activeSaveId);
      return upsertPracticeSave(prev, nextSave);
    });
  }, [activeSaveId, plies, playerColor, botElo, botEnabled, gameResult]);

  const handleSaveAsCopy = useCallback(
    (rawName: string) => {
      if (plies.length <= 1) return;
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
        status: gameResult?.status,
        winner: gameResult?.winner,
      };
      setSavedGames((prev) => upsertPracticeSave(prev, copy));
      setActiveSaveIdState(newId);
      persistActivePracticeSaveId(newId);
    },
    [plies, botEnabled, botElo, playerColor, gameResult],
  );

  const handleRenameSave = useCallback((id: string, name: string) => {
    setSavedGames((prev) => renamePracticeSave(prev, id, name));
  }, []);

  const handleDeleteSave = useCallback(
    (id: string) => {
      setSavedGames((prev) => deletePracticeSave(prev, id));
      if (id === activeSaveId) {
        setActiveSaveIdState(null);
        persistActivePracticeSaveId(null);
      }
    },
    [activeSaveId],
  );

  const handleSelectSide = useCallback(
    (nextColor: 'white' | 'black') => {
      if (plies.length <= 1) {
        startNewGame(nextColor);
        return;
      }
      botRef.current?.cancelPending();
      setBotThinking(false);
      setPlayerColor(nextColor);
    },
    [plies.length, startNewGame],
  );

  const toggleBotEnabled = useCallback((enabled: boolean) => {
    botRef.current?.cancelPending();
    setBotThinking(false);
    setBotEnabled(enabled);
  }, []);

  // Bot move execution loop
  useEffect(() => {
    if (!botEnabled || gameResult || plies.length === 0) return;
    const latest = plies[plies.length - 1];
    const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';
    if (turn === playerColor) return;

    let cancelled = false;
    setBotThinking(true);
    setHintVisible(false);
    setCoachHintVisible(false);

    const timer = window.setTimeout(async () => {
      if (cancelled || !botRef.current) return;
      const uci = await botRef.current.getMove(latest.fen, botElo);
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
        setPlies((prev) => [...prev, nextRecord]);
        if (followingLiveRef.current) {
          setViewPly(nextRecord.ply);
        }
        if (term) {
          setGameResult(term);
          playGameEndSound();
        }
      } finally {
        if (!cancelled) setBotThinking(false);
      }
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      botRef.current?.cancelPending();
      setBotThinking(false);
    };
  }, [botEnabled, gameResult, plies, playerColor, botElo]);

  const handlePlayBotMoveNow = useCallback(async () => {
    if (gameResult || botThinking || plies.length === 0) return;
    const latest = plies[plies.length - 1];
    if (!latest || !botRef.current) return;

    botRef.current.cancelPending();
    const seqAtStart = gameSeqRef.current;
    const plyAtStart = latest.ply;
    const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';

    setWalkthrough(null);
    setHintVisible(false);
    setCoachHintVisible(false);
    setViewPly(latest.ply);
    setFollowingLive(true);
    setBotThinking(true);

    try {
      const uci = await botRef.current.getMove(latest.fen, botElo);
      if (gameSeqRef.current !== seqAtStart || !uci) return;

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
        if (prev.length === 0 || prev[prev.length - 1].ply !== plyAtStart) return prev;
        return [...prev, nextRecord];
      });
      setViewPly(nextPly);
      setFollowingLive(true);
      if (term) {
        setGameResult(term);
        playGameEndSound();
      }
    } finally {
      setBotThinking(false);
    }
  }, [gameResult, botThinking, plies, botElo]);

  const applyPlayerMove = useCallback(
    (from: string, to: string, promotion?: string) => {
      if (gameResult || botThinking) return;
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
        if (!activeSaveId) {
          const freshId = createPracticeSaveId();
          setActiveSaveIdState(freshId);
          persistActivePracticeSaveId(freshId);
        }
        setHintVisible(false);
        setCoachHintVisible(false);
        setWalkthrough(null);
        setPendingPromo(null);
        setPlies((prev) => [...prev, nextRecord]);
        setViewPly(nextPly);
        setFollowingLive(true);
        if (term) {
          setGameResult(term);
          playGameEndSound();
        }
      } catch {
        // ignore illegal move
      }
    },
    [gameResult, botThinking, plies, botEnabled, playerColor, activeSaveId],
  );

  const handleBoardMove = useCallback(
    (from: string, to: string) => {
      if (gameResult || !followingLive || botThinking) return;
      const latest = plies[plies.length - 1];
      if (!latest) return;
      if (isPromotionMove(latest.fen, from, to)) {
        setPendingPromo({ from, to });
        return;
      }
      applyPlayerMove(from, to);
    },
    [gameResult, followingLive, botThinking, plies, applyPlayerMove],
  );

  const handleTakeback = useCallback(() => {
    if (plies.length <= 1) return;
    botRef.current?.cancelPending();
    setBotThinking(false);
    setHintVisible(false);
    setCoachHintVisible(false);
    setWalkthrough(null);
    setPendingPromo(null);
    setBoardBadge(null);
    pendingBadgePlyRef.current = null;

    const latest = plies[plies.length - 1];
    const turn: 'white' | 'black' = latest.fen.split(' ')[1] === 'b' ? 'black' : 'white';
    const stepsBack = !botEnabled ? 1 : turn === playerColor && plies.length >= 3 ? 2 : 1;
    const nextPlies = plies.slice(0, plies.length - stepsBack);

    setPlies(nextPlies);
    setViewPly(nextPlies.length - 1);
    setFollowingLive(true);
    setGameResult(null);
  }, [plies, botEnabled, playerColor]);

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

  useEffect(() => {
    const pendingPly = pendingBadgePlyRef.current;
    if (pendingPly === null) return;
    const cls = classifications[pendingPly];
    if (!cls) return;

    pendingBadgePlyRef.current = null;
    const moveRecord = plies[pendingPly];
    setBoardBadge({
      key: `mp-${gameSeqRef.current}-${pendingPly}`,
      rating: cls.rating,
      san: moveRecord?.san ?? moveRecord?.uci ?? null,
    });

    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
    }
    badgeTimerRef.current = window.setTimeout(() => {
      setBoardBadge(null);
      badgeTimerRef.current = null;
    }, 2400);
  }, [classifications, plies]);

  const latestPly = Math.max(0, plies.length - 1);
  const activeRecord = plies[viewPly];
  const currentFen = activeRecord?.fen ?? START_FEN;
  const activeAnalysis = analyses[viewPly];
  const liveAnalysis = analyses[latestPly];
  const barEval = (followingLive ? liveAnalysis : activeAnalysis)?.eval;

  const sideToMove: 'white' | 'black' =
    currentFen.split(' ')[1] === 'b' ? 'black' : 'white';
  const liveTurn: 'white' | 'black' =
    (plies[latestPly]?.fen ?? START_FEN).split(' ')[1] === 'b' ? 'black' : 'white';

  useEffect(() => {
    if (walkthrough) return;
    const seq = gameSeqRef.current;
    const prev = prevSoundViewRef.current;
    const currentSan = plies[viewPly]?.san ?? null;

    if (prev.seq !== seq) {
      prevSoundViewRef.current = { seq, ply: viewPly, san: currentSan };
      return;
    }
    if (prev.ply === viewPly) {
      if (prev.san !== currentSan) {
        prevSoundViewRef.current = { seq, ply: viewPly, san: currentSan };
      }
      return;
    }

    const prevPly = prev.ply;
    const prevSan = prev.san;
    prevSoundViewRef.current = { seq, ply: viewPly, san: currentSan };

    if (viewPly > prevPly) {
      const mover: 'white' | 'black' = viewPly % 2 === 1 ? 'white' : 'black';
      const isOpponent = botEnabled && mover !== playerColor;
      playMoveSound({ san: currentSan, isOpponent });
    } else {
      playMoveSound({ san: prevSan ?? currentSan });
    }
  }, [viewPly, plies, walkthrough, botEnabled, playerColor]);

  useEffect(() => {
    if (!walkthrough) {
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
  }, [walkthrough]);

  const canMove =
    !gameResult &&
    !walkthrough &&
    followingLive &&
    (!botEnabled || liveTurn === playerColor) &&
    !botThinking;
  const dests = useMemo(
    () => (canMove ? computeDests(currentFen) : undefined),
    [canMove, currentFen],
  );

  const readyBestMove =
    activeAnalysis &&
    (activeAnalysis.final || activeAnalysis.depth >= Math.min(14, targetDepthPlies))
      ? activeAnalysis.bestMove
      : null;

  const hintMoveUci = hintVisible ? readyBestMove : null;
  const hintSan = hintMoveUci ? uciMoveToSan(currentFen, hintMoveUci) : null;
  const coachBestSan =
    coachHintVisible && readyBestMove ? uciMoveToSan(currentFen, readyBestMove) : null;
  const coachBestLineSan = coachHintVisible
    ? uciPvToSan(currentFen, activeAnalysis?.pv, 4)
    : null;

  const toggleCommentary = useCallback(() => {
    setCommentaryEnabled((prev) => {
      const next = !prev;
      window.localStorage.setItem('lcc-commentary-enabled', String(next));
      if (!next) setWalkthrough(null);
      return next;
    });
  }, []);

  const activeCommentary = useMemo(() => {
    if (!commentaryEnabled) return null;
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

  const handleSelectPly = useCallback(
    (ply: number) => {
      const clamped = Math.max(0, Math.min(latestPly, ply));
      setWalkthrough(null);
      setViewPly(clamped);
      setFollowingLive(clamped === latestPly);
    },
    [latestPly],
  );

  const whitePlayer = !botEnabled
    ? { name: 'White (Manual)' }
    : playerColor === 'white'
      ? { name: 'You' }
      : { name: 'Coach Bot', rating: botElo };
  const blackPlayer = !botEnabled
    ? { name: 'Black (Manual)' }
    : playerColor === 'black'
      ? { name: 'You' }
      : { name: 'Coach Bot', rating: botElo };

  const topColor = playerColor === 'white' ? 'black' : 'white';
  const bottomColor = playerColor;

  return (
    <div className="mobile-practice-stack">
      <section className="practice-box">
        <button
          type="button"
          className="mobile-settings-toggle"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((v) => !v)}
        >
          <span>
            {botEnabled ? (
              <>
                Bot: <strong>{botElo} Elo</strong>
              </>
            ) : (
              <strong>Both Sides Lab</strong>
            )}{' '}
            • <strong>{playerColor === 'white' ? 'White' : 'Black'}</strong>
          </span>
          <span className="mobile-settings-toggle-right">
            <span>{settingsOpen ? 'Hide' : 'Settings'}</span>
            {settingsOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>

        {settingsOpen && (
          <div className="mobile-settings-body">
            <div className="practice-elo-row">
              <span className="practice-elo-label">
                Opponent:{' '}
                <strong>{botEnabled ? 'AI On' : 'Both Sides'}</strong>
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
              <label htmlFor="mobile-bot-elo-slider" className="practice-elo-label">
                Strength: <strong>{botElo} Elo</strong>
              </label>
              <div className="practice-side-toggle">
                <button
                  type="button"
                  className={`side-chip ${playerColor === 'white' ? 'side-active' : ''}`}
                  onClick={() => handleSelectSide('white')}
                >
                  White
                </button>
                <button
                  type="button"
                  className={`side-chip ${playerColor === 'black' ? 'side-active' : ''}`}
                  onClick={() => handleSelectSide('black')}
                >
                  Black
                </button>
              </div>
            </div>

            <input
              id="mobile-bot-elo-slider"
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
                AI Coach: <strong>{aiModel === 'deepseek-v4-pro' ? 'V4 Pro' : 'V4.1 Flash'}</strong>
              </span>
              <div className="practice-side-toggle">
                <button
                  type="button"
                  className={`side-chip ${aiModel === 'deepseek-flash' ? 'side-active' : ''}`}
                  onClick={() => updateAiModel('deepseek-flash')}
                >
                  V4.1 Flash
                </button>
                <button
                  type="button"
                  className={`side-chip ${aiModel === 'deepseek-v4-pro' ? 'side-active' : ''}`}
                  onClick={() => updateAiModel('deepseek-v4-pro')}
                >
                  V4 Pro
                </button>
              </div>
            </div>

            <GradingHorizonControl
              settings={gradingSettings}
              onChange={updateGradingSettings}
            />

            <div className="practice-elo-row">
              <span className="practice-elo-label">Board Audio</span>
              <button
                type="button"
                className={`side-chip ${soundEnabled ? 'side-active' : ''}`}
                onClick={toggleSound}
              >
                {soundEnabled ? 'Sound On' : 'Muted'}
              </button>
            </div>
          </div>
        )}
      </section>

      {gameResult && (
        <div className="game-result-banner play-result">{formatGameResult(gameResult)}</div>
      )}

      {walkthrough && (
        <button
          type="button"
          className={`history-banner mobile-history-banner walkthrough-banner ${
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
            {walkthroughStep?.san ? ` (${walkthroughStep.san})` : ' (Start)'} — Tap to
            Return
          </span>
        </button>
      )}

      <div className="mobile-practice-board-row">
        <EvalBar evalScore={barEval} orientation={playerColor} />

        <div className="mobile-practice-board-col">
          <PlayerBar
            color={topColor}
            player={topColor === 'white' ? whitePlayer : blackPlayer}
            isTurn={!gameResult && boardDisplay.sideToMove === topColor}
            isWinner={gameResult?.winner === topColor}
          />

          <ChessBoard
            fen={boardDisplay.fen}
            orientation={playerColor}
            lastMoveUci={boardDisplay.lastMoveUci}
            bestMoveUci={readyBestMove}
            showBestMoveArrow={showBestMoveArrow && !walkthrough}
            badge={!walkthrough && commentaryEnabled ? boardBadge : null}
            enableBoardInput={true}
            movableColor={
              canMove ? (botEnabled ? playerColor : liveTurn) : undefined
            }
            dests={dests}
            checkColor={boardDisplay.checkColor}
            hintMoveUci={walkthrough ? null : hintMoveUci}
            commentaryShapes={boardDisplay.shapes}
            onMove={handleBoardMove}
            pendingPromotion={pendingPromo}
            onSelectPromotion={(piece) => {
              if (!pendingPromo) return;
              applyPlayerMove(pendingPromo.from, pendingPromo.to, piece);
            }}
          />

          <PlayerBar
            color={bottomColor}
            player={bottomColor === 'white' ? whitePlayer : blackPlayer}
            isTurn={!gameResult && boardDisplay.sideToMove === bottomColor}
            isWinner={gameResult?.winner === bottomColor}
          />
        </div>
      </div>

      <section className="practice-box">
        {!walkthrough && !followingLive && (
          <button
            type="button"
            className="history-banner mobile-history-banner"
            onClick={() => {
              handleSelectPly(latestPly);
            }}
          >
            <Radio size={15} />
            <span>Viewing move {viewPly} — Tap for Live</span>
          </button>
        )}

        <div className="mobile-practice-actions">
          <button
            type="button"
            className={`btn btn-secondary btn-sm ${hintVisible ? 'btn-hint-active' : ''}`}
            disabled={Boolean(gameResult) || botThinking || !followingLive}
            onClick={() => setHintVisible((v) => !v)}
          >
            <Lightbulb size={15} />
            <span>{hintVisible ? 'Hide Hint' : 'Hint'}</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={plies.length <= 1}
            onClick={handleTakeback}
          >
            <RotateCcw size={15} />
            <span>Takeback</span>
          </button>

          <button
            type="button"
            className={`btn btn-ghost btn-sm ${showBestMoveArrow ? 'btn-active' : ''}`}
            onClick={() => setShowBestMoveArrow((v) => !v)}
            title="Always show best move arrow"
          >
            {showBestMoveArrow ? <Eye size={15} /> : <EyeOff size={15} />}
            <span>Best</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => startNewGame(playerColor)}
          >
            <Plus size={15} />
            <span>New</span>
          </button>
        </div>

        <div className="practice-action-row practice-action-row-4">
          <button
            type="button"
            className={`btn btn-secondary btn-sm ${coachHintVisible ? 'btn-coach-hint-active' : ''}`}
            disabled={Boolean(gameResult) || botThinking || !followingLive}
            onClick={() => setCoachHintVisible((v) => !v)}
          >
            <Sparkles size={15} />
            <span>{coachHintVisible ? 'Hide Coach Hint' : 'Coach Hint'}</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={Boolean(gameResult) || botThinking}
            onClick={() => void handlePlayBotMoveNow()}
          >
            <Play size={15} />
            <span>{botThinking ? 'AI Thinking...' : 'Play AI Move'}</span>
          </button>
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-sm commentary-toggle-row"
          onClick={toggleSound}
        >
          {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
          <span>{soundEnabled ? 'Sound On' : 'Sound Muted'}</span>
        </button>

        <SavedGamesPanel
          saves={savedGames}
          activeSaveId={activeSaveId}
          canSaveCurrent={plies.length > 1}
          onLoadSave={loadSave}
          onSaveAsCopy={handleSaveAsCopy}
          onRenameSave={handleRenameSave}
          onDeleteSave={handleDeleteSave}
        />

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
              {hintSan ? `Suggested move: ${hintSan}` : 'Calculating best hint...'}
            </span>
          </div>
        )}

        {botThinking && (
          <div className="practice-thinking">Coach Bot ({botElo}) is thinking...</div>
        )}

        <button
          type="button"
          className={`btn btn-secondary btn-sm commentary-toggle-row ${commentaryEnabled ? 'btn-commentary-active' : ''}`}
          aria-pressed={commentaryEnabled}
          onClick={toggleCommentary}
        >
          <MessageSquareText size={15} />
          <span>Commentary: {commentaryEnabled ? 'ON (Learning)' : 'OFF (Play Only)'}</span>
        </button>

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

        <div className="engine-strip">
          <Cpu size={14} />
          <span>
            {analyzingPly !== null
              ? `Analyzing ply ${analyzingPly}...`
              : `Analyzed ${plies.length} position${plies.length === 1 ? '' : 's'}`}
          </span>
          <span className="engine-eval-chip">
            {formatEval(activeAnalysis?.eval)}
            {activeAnalysis ? ` d${activeAnalysis.depth}` : ''}
          </span>
        </div>
      </section>

      <AccuracyPanel
        plies={plies}
        classifications={classifications}
        whiteName={whitePlayer.name}
        blackName={blackPlayer.name}
        highlightSide={playerColor}
        targetDepthPlies={targetDepthPlies}
      />

      <EvalGraph
        plies={plies}
        analyses={analyses}
        classifications={classifications}
        viewPly={viewPly}
        onSelectPly={handleSelectPly}
      />

      <MoveList
        plies={plies}
        classifications={classifications}
        viewPly={viewPly}
        followingLive={followingLive}
        onSelectPly={handleSelectPly}
      />
    </div>
  );
}
