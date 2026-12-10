import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  History,
  Radio,
  RefreshCw,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  AI_MODEL_LABELS,
  fetchAiGameReview,
  type AiCoachModel,
  type AiGameReviewResult,
  type GameReviewKeyMoment,
} from '../analysis/aiCommentary';
import { classifyMove, formatEval } from '../analysis/classify';
import { COACH_LESSONS, SLOWRUN_SOURCES } from '../analysis/coachLessons';
import {
  generateMoveCommentary,
  getWalkthroughBoardState,
  type ActiveWalkthrough,
  type WalkthroughStep,
} from '../analysis/commentary';
import {
  deleteRecordedGame,
  fetchRecordedGames,
  formatRelativeDate,
  importChessComUsername,
  parsePgnToPlies,
  saveRecordedGame,
  type RecordedGame,
} from '../analysis/gamesClient';
import {
  isSoundEnabled,
  playMoveSound,
  preloadSounds,
  setSoundEnabled as persistSoundEnabled,
} from '../analysis/sounds';
import { StockfishManager } from '../engine/stockfish';
import type { MoveClassification, PlyRecord, PositionAnalysis } from '../types';
import { AccuracyPanel } from './AccuracyPanel';
import { ChessBoard } from './ChessBoard';
import { CommentaryCard } from './CommentaryCard';
import { EvalBar } from './EvalBar';
import { EvalGraph } from './EvalGraph';
import { MoveList } from './MoveList';
import { PlayerBar } from './PlayerBar';

interface GameAnalysisViewProps {
  initialGameId: string | null;
  aiModel: AiCoachModel;
  onChangeAiModel: (next: AiCoachModel) => void;
}

function getResultBadge(game: RecordedGame): { label: string; cls: string } {
  if (game.result === '1/2-1/2') return { label: 'Draw', cls: 'result-pill-draw' };
  if (game.result === '1-0') {
    return game.playedAs === 'white'
      ? { label: 'Won', cls: 'result-pill-win' }
      : { label: 'Lost', cls: 'result-pill-loss' };
  }
  if (game.result === '0-1') {
    return game.playedAs === 'black'
      ? { label: 'Won', cls: 'result-pill-win' }
      : { label: 'Lost', cls: 'result-pill-loss' };
  }
  return { label: game.result || '*', cls: 'result-pill-draw' };
}

export function GameAnalysisView({
  initialGameId,
  aiModel,
  onChangeAiModel,
}: GameAnalysisViewProps) {
  const [games, setGames] = useState<RecordedGame[]>([]);
  const [loadingGames, setLoadingGames] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initialGameId);

  const [plies, setPlies] = useState<PlyRecord[]>([]);
  const [analyses, setAnalyses] = useState<Record<number, PositionAnalysis>>({});
  const [analyzingPly, setAnalyzingPly] = useState<number | null>(null);
  const [viewPly, setViewPly] = useState(0);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [showBestMoveArrow, setShowBestMoveArrow] = useState(false);
  const [walkthrough, setWalkthrough] = useState<ActiveWalkthrough | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [lessonsOpen, setLessonsOpen] = useState(false);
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

  const engineRef = useRef<StockfishManager | null>(null);
  const [soundEnabled, setSoundEnabledState] = useState(() => isSoundEnabled());
  const toggleSound = useCallback(() => {
    setSoundEnabledState((prev) => {
      const next = !prev;
      persistSoundEnabled(next);
      return next;
    });
  }, []);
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
    });
    engineRef.current = manager;
    return () => {
      manager.destroy();
      engineRef.current = null;
    };
  }, []);

  const refreshGames = useCallback(
    async (preferId?: string | null) => {
      setLoadingGames(true);
      const list = await fetchRecordedGames();
      setGames(list);
      setLoadingGames(false);
      setSelectedId((prev) => {
        if (preferId && list.some((g) => g.id === preferId)) return preferId;
        if (prev && list.some((g) => g.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    },
    [],
  );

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
      setViewPly(parsedPlies.length > 1 ? 1 : 0);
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

  const { whiteAcc, blackAcc } = useMemo(() => {
    let wSum = 0;
    let wN = 0;
    let bSum = 0;
    let bN = 0;
    for (let i = 1; i < plies.length; i++) {
      const cls = classifications[plies[i].ply];
      if (!cls) continue;
      if (i % 2 === 1) {
        wSum += cls.accuracy;
        wN += 1;
      } else {
        bSum += cls.accuracy;
        bN += 1;
      }
    }
    return {
      whiteAcc: wN > 0 ? wSum / wN : null,
      blackAcc: bN > 0 ? bSum / bN : null,
    };
  }, [plies, classifications]);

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

    // Pick top turning points (blunders, mistakes, inaccuracies, plus notable best moves)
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
          ? 100 + cls.winLoss
          : cls.rating === 'mistake'
            ? 60 + cls.winLoss
            : cls.rating === 'inaccuracy'
              ? 30 + cls.winLoss
              : cls.rating === 'best'
                ? 5
                : 1;
      ranked.push({
        score: weight + (mover === selectedGame.playedAs ? 10 : 0),
        moment: {
          moveNumber: Math.floor((i - 1) / 2) + 1,
          mover,
          san: curr.san ?? curr.uci ?? '',
          rating: cls.rating,
          evalBefore: formatEval(beforeA.eval),
          evalAfter: formatEval(afterA.eval),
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
      whiteAccuracy: whiteAcc,
      blackAccuracy: blackAcc,
      keyMoments,
    });

    setReviewLoading(false);
    if (res) {
      setGameReview(res);
    } else {
      setReviewError(true);
    }
  }, [selectedGame, allAnalyzed, plies, analyses, classifications, aiModel, whiteAcc, blackAcc]);

  // Auto-generate DeepSeek full game review once Stockfish finishes all plies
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

  const handleDeleteCurrent = async () => {
    if (!selectedGame) return;
    await deleteRecordedGame(selectedGame.id);
    await refreshGames(null);
  };

  const activeRecord = plies[viewPly];
  const currentFen = activeRecord?.fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const activeAnalysis = analyses[viewPly];
  const readyBestMove =
    activeAnalysis && (activeAnalysis.final || activeAnalysis.depth >= 14)
      ? activeAnalysis.bestMove
      : null;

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

  return (
    <div className="analysis-shell">
      {/* Top Recorded Games Bar */}
      <section className="analysis-library-bar">
        <div className="analysis-library-header">
          <div className="analysis-library-title">
            <History size={17} />
            <span>Recorded & Imported Games</span>
            <span className="analysis-count-pill">{games.length}</span>
          </div>

          <div className="analysis-library-actions">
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
              <span>Slowrun Lessons ({COACH_LESSONS.length})</span>
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${soundEnabled ? 'btn-active' : ''}`}
              onClick={toggleSound}
              title={soundEnabled ? 'Mute board sounds' : 'Unmute board sounds'}
            >
              {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
              <span>{soundEnabled ? 'Sound' : 'Muted'}</span>
            </button>
            {selectedGame && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void handleDeleteCurrent()}
                title="Delete selected game"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>

        {importOpen && (
          <div className="analysis-import-drawer">
            <form className="import-chesscom-form" onSubmit={handleImportChessCom}>
              <label className="import-label">Import recent games from Chess.com username:</label>
              <div className="import-inline-row">
                <input
                  type="text"
                  className="url-input"
                  value={chesscomUser}
                  onChange={(e) => setChesscomUser(e.target.value)}
                  placeholder="Chess.com username (e.g. Hikaru)"
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={importing}>
                  <Download size={14} />
                  <span>{importing ? 'Importing...' : 'Fetch Last 10'}</span>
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
                placeholder="Paste PGN moves here (e.g. 1. e4 e5 2. Nf3 Nc6...)"
              />
              <div className="import-inline-row">
                <button type="submit" className="btn btn-primary btn-sm" disabled={importing}>
                  <FileText size={14} />
                  <span>Analyze PGN</span>
                </button>
                {importStatus && <span className="import-status-msg">{importStatus}</span>}
              </div>
            </form>
          </div>
        )}

        {lessonsOpen && (
          <div className="lessons-drawer">
            <div className="lessons-drawer-top">
              <div>
                <strong>GothamChess Slowrun Coach Knowledge Base</strong>
                <p className="lessons-drawer-sub">
                  DeepSeek automatically recalls these 10 core lessons during move commentary and
                  full-game reviews.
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

        {games.length === 0 ? (
          <div className="analysis-empty-library">
            No recorded games yet. Play a game on Chess.com with the Chrome extension installed
            (it saves automatically when the game ends), or click{' '}
            <strong>Import PGN / Chess.com</strong> above!
          </div>
        ) : (
          <div className="recorded-games-strip">
            {games.map((g) => {
              const badge = getResultBadge(g);
              const active = g.id === selectedId;
              return (
                <button
                  key={g.id}
                  type="button"
                  className={`recorded-game-chip ${active ? 'recorded-game-active' : ''}`}
                  onClick={() => setSelectedId(g.id)}
                >
                  <div className="recorded-chip-top">
                    <span className={`result-pill ${badge.cls}`}>{badge.label}</span>
                    <span className="recorded-chip-source">
                      {g.source === 'chess.com' ? 'Chess.com' : 'PGN'}
                    </span>
                    <span className="recorded-chip-time">{formatRelativeDate(g.recordedAt)}</span>
                  </div>
                  <div className="recorded-chip-players">
                    {g.white} vs {g.black}
                  </div>
                  <div className="recorded-chip-meta">
                    Played {g.playedAs} • {g.moveCount} moves
                  </div>
                </button>
              );
            })}
          </div>
        )}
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
                  Stockfish analyzing game: {finalizedCount} / {plies.length} positions...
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
            <div className="practice-box">
              <div className="practice-elo-row">
                <span className="practice-elo-label">
                  AI Coach: <strong>DeepSeek {AI_MODEL_LABELS[aiModel]}</strong>
                </span>
                <div className="practice-side-toggle">
                  <button
                    type="button"
                    className={`side-chip ${aiModel === 'deepseek-flash' ? 'side-active' : ''}`}
                    onClick={() => {
                      onChangeAiModel('deepseek-flash');
                      setGameReview(null);
                    }}
                  >
                    V4.1 Flash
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
              </div>

              <div className="analysis-toolbar-row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                  }
                >
                  <ArrowLeftRight size={14} />
                  <span>Flip Board</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-secondary btn-sm ${showBestMoveArrow ? 'btn-active' : ''}`}
                  onClick={() => setShowBestMoveArrow((v) => !v)}
                >
                  {showBestMoveArrow ? <Eye size={14} /> : <EyeOff size={14} />}
                  <span>Best Move Arrow</span>
                </button>
                {selectedGame.sourceUrl && (
                  <a
                    href={selectedGame.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-ghost btn-sm"
                  >
                    <ExternalLink size={14} />
                    <span>Chess.com</span>
                  </a>
                )}
              </div>

              {selectedCommentary ? (
                <CommentaryCard
                  commentary={selectedCommentary}
                  aiModel={aiModel}
                  walkthrough={walkthrough}
                  onStartWalkthrough={(kind, steps: WalkthroughStep[]) => {
                    setWalkthrough({
                      kind,
                      targetPly: selectedCommentary.ply,
                      stepIndex: 0,
                      steps,
                    });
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
                    ? 'Click any move below (or press →) to inspect DeepSeek’s analysis and play out variations on the board.'
                    : 'Waiting for Stockfish to finish analyzing this move...'}
                </div>
              )}
            </div>

            {/* DeepSeek Full Game Review Card */}
            <section className="game-review-card">
              <div className="game-review-header">
                <span className="game-review-title">
                  <Sparkles size={15} />
                  <span>Full Game AI Review</span>
                </span>
                {allAnalyzed && (
                  <button
                    type="button"
                    className="coach-hint-reveal-btn"
                    disabled={reviewLoading}
                    onClick={() => void handleGenerateReview()}
                  >
                    {reviewLoading ? 'Reviewing...' : gameReview ? 'Regenerate' : 'Generate'}
                  </button>
                )}
              </div>

              {!allAnalyzed ? (
                <p className="game-review-muted">
                  DeepSeek will summarize the full game and recall Slowrun lessons as soon as
                  Stockfish finishes analyzing all positions ({finalizedCount}/{plies.length}).
                </p>
              ) : reviewLoading ? (
                <p className="game-review-muted">
                  DeepSeek {AI_MODEL_LABELS[aiModel]} is reviewing all turning points and lessons...
                </p>
              ) : gameReview ? (
                <div className="game-review-body">
                  <p className="game-review-summary">{gameReview.summary}</p>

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

                  {gameReview.lessonsApplied.length > 0 && (
                    <div className="game-review-section">
                      <strong>Slowrun Lessons Applied</strong>
                      <div className="review-lessons-list">
                        {gameReview.lessonsApplied.map((l) => (
                          <div key={l.id} className="review-lesson-item">
                            <a
                              href={l.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="review-lesson-link"
                            >
                              Lesson #{l.number}: {l.title} <ExternalLink size={11} />
                            </a>
                            <p>{l.takeaway}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : reviewError ? (
                <p className="commentary-error">Could not generate game review right now.</p>
              ) : null}
            </section>

            <AccuracyPanel
              plies={plies}
              classifications={classifications}
              whiteName={whitePlayer.name}
              blackName={blackPlayer.name}
            />

            <MoveList
              plies={plies}
              classifications={classifications}
              viewPly={viewPly}
              followingLive={false}
              onSelectPly={handleSelectPly}
            />

            <div className="engine-strip">
              <span>
                {analyzingPly !== null
                  ? `Stockfish analyzing ply ${analyzingPly}...`
                  : `Analyzed all ${plies.length} positions`}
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
