import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  GraduationCap,
  History,
  MessageCircle,
  MessageSquareText,
  Radio,
  RefreshCw,
  Sparkles,
  Target,
  Trash2,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  AI_MODEL_LABELS,
  fetchAiGameReview,
  type AiCoachModel,
  type AiGameReviewResult,
  type GameReviewKeyMoment,
  type SpecificGameLesson,
} from '../analysis/aiCommentary';
import { uciMoveToSan, uciPvToSan } from '../analysis/chessHelpers';
import { classifyMove, formatEval } from '../analysis/classify';
import { COACH_LESSONS, SLOWRUN_SOURCES } from '../analysis/coachLessons';
import { buildGameCoachProfile, saveCoachProfile } from '../analysis/coachMemory';
import {
  generateMoveCommentary,
  getWalkthroughBoardState,
  type ActiveWalkthrough,
  type WalkthroughStep,
} from '../analysis/commentary';
import {
  computePlayerGameGrade,
  loadStoredGameGrades,
  saveStoredGameGrade,
  type StoredGameGrade,
} from '../analysis/eloEstimate';
import {
  deleteRecordedGame,
  fetchRecordedGames,
  importChessComUsername,
  parsePgnToPlies,
  saveRecordedGame,
  type RecordedGame,
} from '../analysis/gamesClient';
import {
  getTargetPliesDepth,
  type GradingSettings,
} from '../analysis/gradingSettings';
import { playMoveSound, preloadSounds } from '../analysis/sounds';
import { StockfishManager } from '../engine/stockfish';
import type { MoveClassification, PlyRecord, PositionAnalysis } from '../types';
import { AccuracyPanel } from './AccuracyPanel';
import { BlunderReelModal } from './BlunderReelModal';
import { ChessBoard } from './ChessBoard';
import { CoachChatPanel } from './CoachChatPanel';
import { CommentaryCard } from './CommentaryCard';
import { EvalBar } from './EvalBar';
import { EvalGraph } from './EvalGraph';
import { GameBrowserPanel } from './GameBrowserPanel';
import { GradingHorizonControl } from './GradingHorizonControl';
import { MoveList } from './MoveList';
import { PlayerBar } from './PlayerBar';

type AnalysisSidebarTab = 'moves' | 'lessons' | 'chat';

interface GameAnalysisViewProps {
  initialGameId: string | null;
  initialPly?: number | null;
  aiModel: AiCoachModel;
  onChangeAiModel: (next: AiCoachModel) => void;
  gradingSettings: GradingSettings;
  onChangeGradingSettings: (next: GradingSettings) => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
}

export function GameAnalysisView({
  initialGameId,
  initialPly = null,
  aiModel,
  onChangeAiModel,
  gradingSettings,
  onChangeGradingSettings,
  soundEnabled,
  onToggleSound,
}: GameAnalysisViewProps) {
  const [games, setGames] = useState<RecordedGame[]>([]);
  const [loadingGames, setLoadingGames] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initialGameId);
  const [browserExpanded, setBrowserExpanded] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<AnalysisSidebarTab>('moves');

  const [plies, setPlies] = useState<PlyRecord[]>([]);
  const [analyses, setAnalyses] = useState<Record<number, PositionAnalysis>>({});
  const [analyzingPly, setAnalyzingPly] = useState<number | null>(null);
  const [viewPly, setViewPly] = useState(0);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [showBestMoveArrow, setShowBestMoveArrow] = useState(false);
  const [walkthrough, setWalkthrough] = useState<ActiveWalkthrough | null>(null);
  const [storedGrades, setStoredGrades] = useState<Record<string, StoredGameGrade>>(() =>
    loadStoredGameGrades(),
  );

  const [importOpen, setImportOpen] = useState(false);
  const [lessonsOpen, setLessonsOpen] = useState(false);
  const [blunderReelOpen, setBlunderReelOpen] = useState(false);
  const [pgnInput, setPgnInput] = useState('');
  const [pgnSide, setPgnSide] = useState<'white' | 'black'>('white');
  const [chesscomUser, setChesscomUser] = useState(() => {
    return window.localStorage.getItem('lcc-chesscom-user') ?? '';
  });
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const [gameReview, setGameReview] = useState<AiGameReviewResult | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState(false);

  const targetDepthPlies = getTargetPliesDepth(gradingSettings);
  const effectiveLookaheadMoves = gradingSettings.beginnerMode
    ? gradingSettings.lookaheadMoves
    : null;

  const engineRef = useRef<StockfishManager | null>(null);
  const initialDepthRef = useRef(targetDepthPlies);
  const pendingInitialPlyRef = useRef<{ gameId: string; ply: number } | null>(
    initialGameId && typeof initialPly === 'number'
      ? { gameId: initialGameId, ply: initialPly }
      : null,
  );

  useEffect(() => {
    if (initialGameId && typeof initialPly === 'number') {
      pendingInitialPlyRef.current = { gameId: initialGameId, ply: initialPly };
    }
  }, [initialGameId, initialPly]);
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

  useEffect(() => {
    preloadSounds();
  }, []);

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

  // Re-grade positions whenever lookahead horizon changes
  useEffect(() => {
    engineRef.current?.setTargetDepth(targetDepthPlies);
    setGameReview(null);
    setReviewError(false);
  }, [targetDepthPlies]);

  const refreshGames = useCallback(async (preferId?: string | null) => {
    setLoadingGames(true);
    const list = await fetchRecordedGames();
    setGames(list);
    setLoadingGames(false);
    setSelectedId((prev) => {
      if (preferId && list.some((g) => g.id === preferId)) return preferId;
      if (prev && list.some((g) => g.id === prev)) return prev;
      return list[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    void refreshGames(initialGameId);
  }, [initialGameId, refreshGames]);

  const selectedGame = useMemo(
    () => games.find((g) => g.id === selectedId) ?? null,
    [games, selectedId],
  );

  // Load selected game PGN into Stockfish
  useEffect(() => {
    setWalkthrough(null);
    setGameReview(null);
    setReviewError(false);

    if (!selectedGame) {
      setPlies([]);
      setAnalyses({});
      setAnalyzingPly(null);
      setViewPly(0);
      engineRef.current?.reset();
      return;
    }

    try {
      const { plies: parsedPlies } = parsePgnToPlies(selectedGame.pgn);
      setOrientation(selectedGame.playedAs);
      setAnalyses({});
      setAnalyzingPly(null);
      setPlies(parsedPlies);
      let startPly = parsedPlies.length > 1 ? 1 : 0;
      if (pendingInitialPlyRef.current?.gameId === selectedGame.id) {
        startPly = Math.max(
          0,
          Math.min(parsedPlies.length - 1, pendingInitialPlyRef.current.ply),
        );
        pendingInitialPlyRef.current = null;
      }
      setViewPly(startPly);
      engineRef.current?.reset();
      engineRef.current?.syncPositions(parsedPlies);
    } catch {
      setPlies([]);
      setViewPly(0);
    }
  }, [selectedGame]);

  const latestPly = Math.max(0, plies.length - 1);

  const handleSelectPly = useCallback(
    (ply: number) => {
      const clamped = Math.max(0, Math.min(latestPly, ply));
      setWalkthrough(null);
      setViewPly(clamped);
    },
    [latestPly],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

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
  }, [viewPly, latestPly, handleSelectPly, walkthrough]);

  useEffect(() => {
    if (walkthrough) return;
    const prev = prevSoundViewRef.current;
    const currentSan = plies[viewPly]?.san ?? null;

    if (prev.gameId !== selectedId) {
      prevSoundViewRef.current = { gameId: selectedId, ply: viewPly, san: currentSan };
      return;
    }
    if (prev.ply === viewPly) {
      if (prev.san !== currentSan) {
        prevSoundViewRef.current = { gameId: selectedId, ply: viewPly, san: currentSan };
      }
      return;
    }

    const prevPly = prev.ply;
    const prevSan = prev.san;
    prevSoundViewRef.current = { gameId: selectedId, ply: viewPly, san: currentSan };

    if (viewPly > prevPly) {
      playMoveSound({ san: currentSan });
    } else {
      playMoveSound({ san: prevSan ?? currentSan });
    }
  }, [selectedId, viewPly, plies, walkthrough]);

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

  const finalizedCount = useMemo(
    () => plies.reduce((acc, p) => (analyses[p.ply]?.final ? acc + 1 : acc), 0),
    [plies, analyses],
  );
  const allAnalyzed = plies.length > 1 && finalizedCount === plies.length;

  const whiteGrade = useMemo(
    () =>
      computePlayerGameGrade({
        plies,
        classifications,
        side: 'white',
        targetDepthPlies,
      }),
    [plies, classifications, targetDepthPlies],
  );
  const blackGrade = useMemo(
    () =>
      computePlayerGameGrade({
        plies,
        classifications,
        side: 'black',
        targetDepthPlies,
      }),
    [plies, classifications, targetDepthPlies],
  );

  const userGrade =
    selectedGame?.playedAs === 'black' ? blackGrade : whiteGrade;

  // Save per-game Elo grade + Personal Coach mistake profile once full analysis completes
  useEffect(() => {
    if (!allAnalyzed || !selectedGame || !userGrade || userGrade.moveCount < 2) return;
    setStoredGrades((prev) => {
      const curr = prev[selectedGame.id];
      if (curr && curr.elo === userGrade.elo) return prev;
      return saveStoredGameGrade(selectedGame.id, userGrade);
    });
    const profile = buildGameCoachProfile({
      game: selectedGame,
      plies,
      analyses,
      classifications,
      targetDepthPlies,
    });
    if (profile) {
      saveCoachProfile(profile);
    }
  }, [allAnalyzed, selectedGame, userGrade, plies, analyses, classifications, targetDepthPlies]);

  const selectedCommentary = useMemo(() => {
    const targetPly = walkthrough ? walkthrough.targetPly : viewPly;
    if (targetPly < 1) return null;
    const moveRecord = plies[targetPly];
    const beforeRecord = plies[targetPly - 1];
    const beforeAnalysis = analyses[targetPly - 1];
    const afterAnalysis = analyses[targetPly];
    const classification = classifications[targetPly];
    if (
      !moveRecord ||
      !beforeRecord ||
      !beforeAnalysis?.final ||
      !afterAnalysis?.final ||
      !classification
    ) {
      return null;
    }
    const mover: 'white' | 'black' = targetPly % 2 === 1 ? 'white' : 'black';
    return generateMoveCommentary({
      movePly: targetPly,
      moveRecord,
      beforeRecord,
      beforeAnalysis,
      afterAnalysis,
      classification,
      mover,
      nextRecord: plies[targetPly + 1],
      nextAnalysis: analyses[targetPly + 1],
    });
  }, [plies, analyses, classifications, viewPly, walkthrough]);

  const handleGenerateReview = useCallback(async () => {
    if (!selectedGame || !allAnalyzed) return;
    setReviewLoading(true);
    setReviewError(false);

    const ranked: Array<{ score: number; moment: GameReviewKeyMoment }> = [];
    for (let i = 1; i < plies.length; i++) {
      const curr = plies[i];
      const before = plies[i - 1];
      const beforeA = analyses[i - 1];
      const afterA = analyses[i];
      const cls = classifications[curr.ply];
      if (!curr || !before || !beforeA || !afterA || !cls) continue;
      const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
      const comm = generateMoveCommentary({
        movePly: curr.ply,
        moveRecord: curr,
        beforeRecord: before,
        beforeAnalysis: beforeA,
        afterAnalysis: afterA,
        classification: cls,
        mover,
      });
      const weight =
        cls.rating === 'blunder'
          ? 120 + cls.winLoss
          : cls.rating === 'mistake'
            ? 75 + cls.winLoss
            : cls.rating === 'inaccuracy'
              ? 35 + cls.winLoss
              : cls.rating === 'best'
                ? 5
                : 1;
      ranked.push({
        score: weight + (mover === selectedGame.playedAs ? 35 : 0),
        moment: {
          ply: curr.ply,
          moveNumber: Math.floor((i - 1) / 2) + 1,
          mover,
          san: curr.san ?? curr.uci ?? '',
          rating: cls.rating,
          evalBefore: formatEval(beforeA.eval),
          evalAfter: formatEval(afterA.eval),
          beforeFen: before.fen,
          playedUci: curr.uci ?? undefined,
          betterLineSan: comm?.betterLineSan ?? null,
          refutationLineSan: comm?.refutationLineSan ?? null,
        },
      });
    }

    ranked.sort((a, b) => b.score - a.score);
    const keyMoments = ranked
      .slice(0, 10)
      .map((r) => r.moment)
      .sort((a, b) =>
        a.moveNumber !== b.moveNumber
          ? a.moveNumber - b.moveNumber
          : a.mover === 'white'
            ? -1
            : 1,
      );

    const res = await fetchAiGameReview({
      model: aiModel,
      gameId: selectedGame.id,
      white: selectedGame.white,
      black: selectedGame.black,
      result: selectedGame.result,
      playedAs: selectedGame.playedAs,
      whiteAccuracy: whiteGrade?.accuracy ?? null,
      blackAccuracy: blackGrade?.accuracy ?? null,
      estimatedElo: userGrade?.elo ?? null,
      lookaheadMoves: effectiveLookaheadMoves,
      keyMoments,
    });

    setReviewLoading(false);
    if (res) {
      setGameReview(res);
    } else {
      setReviewError(true);
    }
  }, [
    selectedGame,
    allAnalyzed,
    plies,
    analyses,
    classifications,
    aiModel,
    whiteGrade?.accuracy,
    blackGrade?.accuracy,
    userGrade?.elo,
    effectiveLookaheadMoves,
  ]);

  useEffect(() => {
    if (allAnalyzed && selectedGame && !gameReview && !reviewLoading && !reviewError) {
      void handleGenerateReview();
    }
  }, [allAnalyzed, selectedGame, gameReview, reviewLoading, reviewError, handleGenerateReview]);

  const handleSavePgn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pgnInput.trim()) return;
    setImporting(true);
    setImportStatus(null);
    const res = await saveRecordedGame({
      pgn: pgnInput.trim(),
      playedAs: pgnSide,
      source: 'pgn',
    });
    setImporting(false);
    if (!res.ok) {
      setImportStatus(res.error);
      return;
    }
    setPgnInput('');
    setImportOpen(false);
    setImportStatus(null);
    await refreshGames(res.game.id);
  };

  const handleImportChessCom = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = chesscomUser.trim();
    if (!user) return;
    window.localStorage.setItem('lcc-chesscom-user', user);
    setImporting(true);
    setImportStatus(null);
    const res = await importChessComUsername(user);
    setImporting(false);
    if (!res.ok) {
      setImportStatus(res.error ?? 'Failed to import');
      return;
    }
    setImportStatus(
      res.importedCount > 0
        ? `Imported ${res.importedCount} new game${res.importedCount === 1 ? '' : 's'} from Chess.com!`
        : 'All recent Chess.com games are already in your library.',
    );
    setGames(res.games);
    if (res.games[0]) {
      setSelectedId(res.games[0].id);
    }
  };

  const handleDeleteGameById = async (id: string) => {
    await deleteRecordedGame(id);
    await refreshGames(selectedId === id ? null : selectedId);
  };

  const jumpToLesson = (lesson: SpecificGameLesson) => {
    if (lesson.ply && lesson.ply >= 1 && lesson.ply <= latestPly) {
      handleSelectPly(lesson.ply);
      return;
    }
    if (lesson.moveNumber && lesson.moveNumber >= 1) {
      const playedSide = selectedGame?.playedAs ?? 'white';
      const target =
        playedSide === 'white'
          ? (lesson.moveNumber - 1) * 2 + 1
          : lesson.moveNumber * 2;
      handleSelectPly(Math.max(1, Math.min(latestPly, target)));
    }
  };

  const activeRecord = plies[viewPly];
  const currentFen =
    activeRecord?.fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const activeAnalysis = analyses[viewPly];
  const readyBestMove =
    activeAnalysis &&
    (activeAnalysis.final || activeAnalysis.depth >= Math.min(14, targetDepthPlies))
      ? activeAnalysis.bestMove
      : null;

  const chatBestMoveSan = useMemo(
    () => (readyBestMove ? uciMoveToSan(currentFen, readyBestMove) : null),
    [currentFen, readyBestMove],
  );
  const chatBestLineSan = useMemo(
    () =>
      uciPvToSan(
        currentFen,
        activeAnalysis?.pv,
        Math.max(2, Math.min(6, targetDepthPlies)),
      ),
    [currentFen, activeAnalysis?.pv, targetDepthPlies],
  );

  const baseShapes = selectedCommentary
    ? viewPly === selectedCommentary.ply - 1
      ? selectedCommentary.previewShapes
      : viewPly === selectedCommentary.ply
        ? selectedCommentary.afterShapes
        : undefined
    : undefined;

  const boardDisplay = useMemo(
    () =>
      getWalkthroughBoardState(
        walkthrough,
        currentFen,
        activeRecord?.uci ?? null,
        baseShapes,
      ),
    [walkthrough, currentFen, activeRecord?.uci, baseShapes],
  );
  const walkthroughStep = walkthrough
    ? walkthrough.steps[walkthrough.stepIndex]
    : null;

  const topColor = orientation === 'white' ? 'black' : 'white';
  const bottomColor = orientation === 'white' ? 'white' : 'black';
  const whitePlayer = {
    name: selectedGame?.white ?? 'White',
    rating: selectedGame?.whiteRating,
  };
  const blackPlayer = {
    name: selectedGame?.black ?? 'Black',
    rating: selectedGame?.blackRating,
  };

  const renderLessonCard = (
    lesson: SpecificGameLesson,
    rank: 'main' | 2 | 3,
  ) => {
    const isMain = rank === 'main';
    const hasMoveJump = Boolean(lesson.ply || lesson.moveNumber);
    return (
      <div
        key={`${rank}-${lesson.title}`}
        className={`specific-lesson-card ${
          isMain ? 'specific-lesson-main' : 'specific-lesson-secondary'
        }`}
      >
        <div className="specific-lesson-top">
          <span className={`specific-lesson-tag ${isMain ? 'tag-main' : 'tag-sec'}`}>
            {isMain ? '★ #1 Main Lesson to Focus On' : `Lesson #${rank}`}
          </span>
          {hasMoveJump && (
            <button
              type="button"
              className="lesson-jump-btn"
              onClick={() => jumpToLesson(lesson)}
            >
              <span>
                Move {lesson.moveNumber ?? Math.ceil((lesson.ply ?? 1) / 2)}
              </span>
              <ArrowRight size={12} />
            </button>
          )}
        </div>

        <h4 className="specific-lesson-title">{lesson.title}</h4>

        <div className="specific-lesson-block">
          <span className="specific-lesson-sublabel">In your game:</span>
          <p>{lesson.whatHappened}</p>
        </div>

        <div className="specific-lesson-rule-box">
          <span className="specific-lesson-sublabel">
            <Target size={12} />
            <span>Exact rule &amp; how it works:</span>
          </span>
          <p>{lesson.specificRule}</p>
        </div>
      </div>
    );
  };

  const lessonCountReady =
    (gameReview?.mainLesson ? 1 : 0) + (gameReview?.secondaryLessons.length ?? 0);

  const playerMistakeCount = useMemo(() => {
    if (!selectedGame) return 0;
    let count = 0;
    for (let i = 1; i < plies.length; i++) {
      const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
      if (mover !== selectedGame.playedAs) continue;
      const cls = classifications[plies[i].ply];
      if (cls && (cls.rating === 'blunder' || cls.rating === 'mistake')) {
        count++;
      }
    }
    return count;
  }, [selectedGame, plies, classifications]);

  return (
    <div className="analysis-shell">
      {/* Top Library & Categorized Browser Bar */}
      <section className="analysis-library-bar">
        <div className="analysis-library-header">
          <div className="analysis-library-title">
            <History size={17} />
            <span>Game Review &amp; Library</span>
            <span className="analysis-count-pill">{games.length}</span>
          </div>

          <div className="analysis-library-actions">
            {selectedGame && (
              <button
                type="button"
                className="btn btn-primary btn-sm reel-launch-btn"
                onClick={() => setBlunderReelOpen(true)}
                disabled={plies.length < 2}
                title="Skip normal moves and interactively quiz only your mistakes and blunders"
              >
                <Zap size={14} />
                <span>
                  Blunder Reel{playerMistakeCount > 0 ? ` (${playerMistakeCount})` : ''}
                </span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void refreshGames(selectedId)}
              disabled={loadingGames}
            >
              <RefreshCw size={14} />
              <span>{loadingGames ? 'Syncing...' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              className={`btn btn-secondary btn-sm ${importOpen ? 'btn-active' : ''}`}
              onClick={() => setImportOpen((v) => !v)}
            >
              <Download size={14} />
              <span>Import PGN / Chess.com</span>
            </button>
            <button
              type="button"
              className={`btn btn-secondary btn-sm ${lessonsOpen ? 'btn-coach-hint-active' : ''}`}
              onClick={() => setLessonsOpen((v) => !v)}
            >
              <BookOpen size={14} />
              <span>Reference Guide ({COACH_LESSONS.length})</span>
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${soundEnabled ? 'btn-active' : ''}`}
              onClick={onToggleSound}
              title={soundEnabled ? 'Mute board sounds' : 'Unmute board sounds'}
            >
              {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
              <span>{soundEnabled ? 'Sound' : 'Muted'}</span>
            </button>
          </div>
        </div>

        {importOpen && (
          <div className="analysis-import-drawer">
            <form className="import-chesscom-form" onSubmit={handleImportChessCom}>
              <label className="import-label">
                Import recent games from Chess.com username:
              </label>
              <div className="import-inline-row">
                <input
                  type="text"
                  className="url-input"
                  value={chesscomUser}
                  onChange={(e) => setChesscomUser(e.target.value)}
                  placeholder="Chess.com username (e.g. FaresFilms)"
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={importing}>
                  <Download size={14} />
                  <span>{importing ? 'Importing...' : 'Fetch Last 25'}</span>
                </button>
              </div>
            </form>

            <form className="import-pgn-form" onSubmit={handleSavePgn}>
              <div className="import-inline-row">
                <label className="import-label">Or paste a PGN:</label>
                <div className="practice-side-toggle">
                  <button
                    type="button"
                    className={`side-chip ${pgnSide === 'white' ? 'side-active' : ''}`}
                    onClick={() => setPgnSide('white')}
                  >
                    Played White
                  </button>
                  <button
                    type="button"
                    className={`side-chip ${pgnSide === 'black' ? 'side-active' : ''}`}
                    onClick={() => setPgnSide('black')}
                  >
                    Played Black
                  </button>
                </div>
              </div>
              <textarea
                className="pgn-textarea"
                rows={3}
                value={pgnInput}
                onChange={(e) => setPgnInput(e.target.value)}
                placeholder="1. e4 e5 2. Nf3 Nc6 ..."
              />
              <div className="import-inline-row">
                <button type="submit" className="btn btn-primary btn-sm" disabled={importing}>
                  <FileText size={14} />
                  <span>Save &amp; Analyze PGN</span>
                </button>
                {importStatus && <span className="import-status-msg">{importStatus}</span>}
              </div>
            </form>
          </div>
        )}

        {lessonsOpen && (
          <div className="lessons-drawer">
            <div className="lessons-drawer-header">
              <div>
                <strong>GothamChess Slowrun Reference Principles</strong>
                <p className="lessons-drawer-sub">
                  Foundational principles DeepSeek also checks while reviewing your games:
                </p>
              </div>
              <div className="lessons-source-links">
                {SLOWRUN_SOURCES.map((s) => (
                  <a
                    key={s.id}
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="lesson-video-link"
                  >
                    <span>{s.title}</span>
                    <ExternalLink size={12} />
                  </a>
                ))}
              </div>
            </div>

            <div className="lessons-grid">
              {COACH_LESSONS.map((l) => (
                <div key={l.id} className="lesson-card">
                  <div className="lesson-card-head">
                    <span className="lesson-num-badge">#{l.number}</span>
                    <strong className="lesson-card-title">{l.title}</strong>
                  </div>
                  <p className="lesson-card-principle">{l.principle}</p>
                  <p className="lesson-card-mistake">
                    <span>Watch out:</span> {l.commonMistake}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        <GameBrowserPanel
          games={games}
          selectedId={selectedId}
          storedGrades={storedGrades}
          expanded={browserExpanded || !selectedGame}
          onToggleExpanded={() => setBrowserExpanded((v) => !v)}
          onSelectGame={(id, closeDrawer) => {
            setSelectedId(id);
            if (closeDrawer) setBrowserExpanded(false);
          }}
          onDeleteGame={(id) => void handleDeleteGameById(id)}
        />
      </section>

      {selectedGame && (
        <main className="main-grid">
          <section className="stage-column">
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

            {plies.length > 1 && !allAnalyzed && (
              <div className="analysis-progress-bar">
                <div className="analysis-progress-text">
                  Grading game ({gradingSettings.beginnerMode ? `${gradingSettings.lookaheadMoves} moves ahead` : 'Full d18'}):{' '}
                  {finalizedCount} / {plies.length} positions...
                </div>
                <div className="analysis-progress-track">
                  <div
                    className="analysis-progress-fill"
                    style={{
                      width: `${Math.round((finalizedCount / Math.max(1, plies.length)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="board-area">
              <EvalBar evalScore={activeAnalysis?.eval} orientation={orientation} />

              <div className="board-stack">
                <PlayerBar
                  color={topColor}
                  player={topColor === 'white' ? whitePlayer : blackPlayer}
                  isTurn={boardDisplay.sideToMove === topColor}
                  isWinner={
                    (selectedGame.result === '1-0' && topColor === 'white') ||
                    (selectedGame.result === '0-1' && topColor === 'black')
                  }
                />

                <ChessBoard
                  fen={boardDisplay.fen}
                  orientation={orientation}
                  lastMoveUci={boardDisplay.lastMoveUci}
                  bestMoveUci={readyBestMove}
                  showBestMoveArrow={showBestMoveArrow && !walkthrough}
                  badge={null}
                  enableBoardInput={false}
                  checkColor={boardDisplay.checkColor}
                  commentaryShapes={boardDisplay.shapes}
                />

                <PlayerBar
                  color={bottomColor}
                  player={bottomColor === 'white' ? whitePlayer : blackPlayer}
                  isTurn={boardDisplay.sideToMove === bottomColor}
                  isWinner={
                    (selectedGame.result === '1-0' && bottomColor === 'white') ||
                    (selectedGame.result === '0-1' && bottomColor === 'black')
                  }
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
            {/* Compact Grading & Board Settings Box */}
            <div className="panel-card">
              <GradingHorizonControl
                settings={gradingSettings}
                onChange={onChangeGradingSettings}
              />

              <div className="analysis-settings-bar">
                <div className="practice-side-toggle">
                  <button
                    type="button"
                    className={`side-chip ${aiModel === 'deepseek-flash' ? 'side-active' : ''}`}
                    onClick={() => {
                      onChangeAiModel('deepseek-flash');
                      setGameReview(null);
                    }}
                  >
                    V4.1 1214
                  </button>
                  <button
                    type="button"
                    className={`side-chip ${aiModel === 'deepseek-v4-pro' ? 'side-active' : ''}`}
                    onClick={() => {
                      onChangeAiModel('deepseek-v4-pro');
                      setGameReview(null);
                    }}
                  >
                    V4 Pro
                  </button>
                </div>

                <div className="analysis-quick-btns">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                    }
                    title="Flip board"
                  >
                    <ArrowLeftRight size={14} />
                    <span>Flip</span>
                  </button>
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ${showBestMoveArrow ? 'btn-active' : ''}`}
                    onClick={() => setShowBestMoveArrow((v) => !v)}
                    title="Show Stockfish best move arrow"
                  >
                    {showBestMoveArrow ? <Eye size={14} /> : <EyeOff size={14} />}
                    <span>Best</span>
                  </button>
                  {selectedGame.sourceUrl && (
                    <a
                      href={selectedGame.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-ghost btn-sm"
                      title="Open original game on Chess.com"
                    >
                      <ExternalLink size={14} />
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void handleDeleteGameById(selectedGame.id)}
                    title="Delete this game"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            </div>

            {/* Game Elo & Accuracy Summary */}
            <AccuracyPanel
              plies={plies}
              classifications={classifications}
              whiteName={whitePlayer.name}
              blackName={blackPlayer.name}
              highlightSide={selectedGame.playedAs}
              targetDepthPlies={targetDepthPlies}
            />

            {/* Organized 3-Tab Coaching Workspace */}
            <div className="workspace-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'moves'}
                className={`workspace-tab ${sidebarTab === 'moves' ? 'workspace-tab-active' : ''}`}
                onClick={() => setSidebarTab('moves')}
              >
                <MessageSquareText size={14} />
                <span>Move Coach</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'lessons'}
                className={`workspace-tab ${sidebarTab === 'lessons' ? 'workspace-tab-active' : ''}`}
                onClick={() => setSidebarTab('lessons')}
              >
                <GraduationCap size={14} />
                <span>Key Lessons</span>
                {lessonCountReady > 0 && (
                  <span className="workspace-tab-badge">{lessonCountReady}</span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'chat'}
                className={`workspace-tab ${sidebarTab === 'chat' ? 'workspace-tab-active' : ''}`}
                onClick={() => setSidebarTab('chat')}
              >
                <MessageCircle size={14} />
                <span>Ask Coach</span>
              </button>
            </div>

            {sidebarTab === 'moves' && (
              <div className="workspace-tab-panel">
                {selectedCommentary ? (
                  <CommentaryCard
                    commentary={selectedCommentary}
                    aiModel={aiModel}
                    lookaheadMoves={effectiveLookaheadMoves}
                    walkthrough={walkthrough}
                    onStartWalkthrough={(kind, steps: WalkthroughStep[]) => {
                      setWalkthrough({
                        kind,
                        targetPly: selectedCommentary.ply,
                        stepIndex: 0,
                        steps,
                      });
                    }}
                    onUpdateWalkthroughSteps={(steps: WalkthroughStep[]) => {
                      setWalkthrough((prev) =>
                        prev && prev.targetPly === selectedCommentary.ply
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
                ) : (
                  <div className="analysis-move-placeholder">
                    {viewPly === 0
                      ? 'Click any move below (or press →) to inspect DeepSeek’s move coaching and step through variations on the board.'
                      : 'Analyzing this position...'}
                  </div>
                )}

                <MoveList
                  plies={plies}
                  classifications={classifications}
                  viewPly={viewPly}
                  followingLive={false}
                  onSelectPly={handleSelectPly}
                />
              </div>
            )}

            {sidebarTab === 'lessons' && (
              <section className="game-review-card">
                <div className="game-review-header">
                  <span className="game-review-title">
                    <Sparkles size={15} />
                    <span>1 Main Lesson + 2 Secondary Lessons</span>
                  </span>
                  {allAnalyzed && (
                    <button
                      type="button"
                      className="coach-hint-reveal-btn"
                      disabled={reviewLoading}
                      onClick={() => void handleGenerateReview()}
                    >
                      {reviewLoading ? 'Analyzing...' : gameReview ? 'Regenerate' : 'Generate'}
                    </button>
                  )}
                </div>

                {!allAnalyzed ? (
                  <p className="game-review-muted">
                    Finishing board evaluation ({finalizedCount}/{plies.length}) before DeepSeek
                    extracts your 3 specific lessons from this game...
                  </p>
                ) : reviewLoading ? (
                  <p className="game-review-muted">
                    DeepSeek {AI_MODEL_LABELS[aiModel]} is extracting your #1 main lesson and 2
                    secondary lessons from your moves...
                  </p>
                ) : gameReview ? (
                  <div className="game-review-body">
                    <p className="game-review-summary">{gameReview.summary}</p>

                    {gameReview.mainLesson &&
                      renderLessonCard(gameReview.mainLesson, 'main')}

                    {gameReview.secondaryLessons.map((sec, idx) =>
                      renderLessonCard(sec, (idx + 2) as 2 | 3),
                    )}

                    {gameReview.turningPoints.length > 0 && (
                      <div className="game-review-section">
                        <strong>Key Turning Points</strong>
                        <ul className="game-review-list">
                          {gameReview.turningPoints.map((pt, i) => (
                            <li key={i}>{pt}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : reviewError ? (
                  <p className="commentary-error">
                    Could not generate lessons right now. Click Generate to retry.
                  </p>
                ) : null}
              </section>
            )}

            {sidebarTab === 'chat' && (
              <CoachChatPanel
                gameKey={`analyze-${selectedGame.id}`}
                aiModel={aiModel}
                fen={boardDisplay.fen}
                ply={viewPly}
                plies={plies}
                analyses={analyses}
                classifications={classifications}
                whiteName={selectedGame.white}
                blackName={selectedGame.black}
                result={selectedGame.result}
                estimatedElo={userGrade?.elo ?? null}
                whiteAccuracy={whiteGrade?.accuracy ?? null}
                blackAccuracy={blackGrade?.accuracy ?? null}
                playedAs={selectedGame.playedAs}
                evalText={formatEval(activeAnalysis?.eval)}
                bestMoveSan={chatBestMoveSan}
                bestLineSan={chatBestLineSan}
                lookaheadMoves={effectiveLookaheadMoves}
                onSelectPly={handleSelectPly}
              />
            )}

            <div className="engine-strip">
              <span>
                {analyzingPly !== null
                  ? `Stockfish grading ply ${analyzingPly}...`
                  : `Graded all ${plies.length} positions (${
                      gradingSettings.beginnerMode
                        ? `${gradingSettings.lookaheadMoves}m beginner horizon`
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
      {selectedGame && (
        <BlunderReelModal
          open={blunderReelOpen}
          onClose={() => setBlunderReelOpen(false)}
          game={selectedGame}
          plies={plies}
          analyses={analyses}
          classifications={classifications}
          onJumpToPly={(ply) => handleSelectPly(ply)}
        />
      )}
    </div>
  );
}
