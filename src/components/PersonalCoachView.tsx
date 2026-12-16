import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  MessageSquarePlus,
  RefreshCw,
  ScanSearch,
  Send,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import {
  AI_MODEL_LABELS,
  askPersonalCoachChat,
  fetchPersonalCoachReport,
  type AiCoachModel,
  type CoachChatTurn,
  type PersonalCoachReport,
} from '../analysis/aiCommentary';
import { classifyMove } from '../analysis/classify';
import { COACH_LESSONS, SLOWRUN_SOURCES } from '../analysis/coachLessons';
import {
  aggregateCoachStats,
  buildGameCoachProfile,
  loadCoachProfiles,
  PATTERN_TAG_LABELS,
  saveCoachProfile,
  type GameCoachProfile,
} from '../analysis/coachMemory';
import {
  computePlayerGameGrade,
  getEloTierColor,
  saveStoredGameGrade,
} from '../analysis/eloEstimate';
import {
  fetchRecordedGames,
  importChessComUsername,
  parsePgnToPlies,
  type RecordedGame,
} from '../analysis/gamesClient';
import {
  getTargetPliesDepth,
  type GradingSettings,
} from '../analysis/gradingSettings';
import { StockfishManager } from '../engine/stockfish';
import type { MoveClassification, PositionAnalysis } from '../types';

const REPORT_STORAGE_KEY = 'lcc-personal-coach-report';

const PERSONAL_STARTERS = [
  'What is the #1 recurring habit costing me the most games right now?',
  'Which GothamChess Slowrun episode should I focus on first based on my mistakes?',
  'Why do I keep losing in the opening or middlegame across my games?',
  'Give me a concrete 15-minute daily practice plan tailored to my mistakes.',
];

interface PersonalCoachViewProps {
  aiModel: AiCoachModel;
  onChangeAiModel: (next: AiCoachModel) => void;
  gradingSettings: GradingSettings;
  onOpenGameInAnalyze: (gameId: string) => void;
}

function buildCoachPrompts(profiles: GameCoachProfile[]): {
  statsSummary: string;
  gamesDigest: string;
} {
  const stats = aggregateCoachStats(profiles);
  const patternLines = stats.topPatterns
    .slice(0, 8)
    .map(
      (p) =>
        `- ${p.label}: occurred ${p.occurrences} times across ${p.gameCount}/${stats.totalGames} games`,
    )
    .join('\n');

  const statsSummary = [
    `Total analyzed games: ${stats.totalGames}`,
    `Record: ${stats.wins} Wins, ${stats.losses} Losses, ${stats.draws} Draws`,
    `Average Estimated Game Elo: ${stats.avgElo !== null ? `~${stats.avgElo} Elo` : 'N/A'}`,
    `Average Accuracy: ${stats.avgAccuracy !== null ? `${stats.avgAccuracy}%` : 'N/A'}`,
    `Average Blunders/Game: ${stats.blundersPerGame} | Mistakes/Game: ${stats.mistakesPerGame}`,
    `Serious Errors by Phase: Opening (moves 1-10): ${stats.phaseTotals.opening} | Middlegame (11-25): ${stats.phaseTotals.middlegame} | Endgame (26+): ${stats.phaseTotals.endgame}`,
    '',
    'Most Frequent Mistake Patterns Across Games:',
    patternLines || '- None detected yet',
  ].join('\n');

  const sorted = [...profiles]
    .sort((a, b) => (b.playedAt || '').localeCompare(a.playedAt || ''))
    .slice(0, 20);

  const gamesDigest = sorted
    .map((p, idx) => {
      const opp = p.playedAs === 'white' ? p.black : p.white;
      const dateStr = p.playedAt ? p.playedAt.slice(0, 10) : '';
      const mistakes = p.topMistakes
        .slice(0, 5)
        .map((m) => {
          const tagNames = m.tags.map((t) => PATTERN_TAG_LABELS[t]).join(', ');
          return `  * Move ${m.moveNumber} (${m.phase}): ${m.san} [${m.rating.toUpperCase()} ${m.evalBefore}->${m.evalAfter}]${
            m.betterMoveSan ? ` (better: ${m.betterMoveSan})` : ''
          }${m.refutationLineSan ? ` (punished by: ${m.refutationLineSan})` : ''} — Patterns: ${tagNames}`;
        })
        .join('\n');

      return `Game #${idx + 1} (${dateStr}): vs ${opp} | Played ${p.playedAs} | ${p.outcome.toUpperCase()} (${p.result}) | ${p.moveCount} moves | ~${p.estimatedElo} Elo (${p.accuracy}% acc) | Blunders: ${p.counts.blunder}, Mistakes: ${p.counts.mistake}\n${
        mistakes || '  * No major mistakes recorded'
      }`;
    })
    .join('\n\n');

  return { statsSummary, gamesDigest };
}

function analyzeSingleGameWithStockfish(
  game: RecordedGame,
  targetDepthPlies: number,
  abortRef: { current: boolean },
): Promise<GameCoachProfile | null> {
  return new Promise((resolve) => {
    let plies;
    try {
      plies = parsePgnToPlies(game.pgn).plies;
    } catch {
      resolve(null);
      return;
    }
    if (plies.length < 3) {
      resolve(null);
      return;
    }

    let settled = false;
    let manager: StockfishManager | null = null;
    const timeoutId = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        manager?.destroy();
        resolve(null);
      }
    }, 30000);

    const finish = (analyses: Record<number, PositionAnalysis> | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      manager?.destroy();

      if (!analyses) {
        resolve(null);
        return;
      }

      const classifications: Record<number, MoveClassification> = {};
      for (let i = 1; i < plies.length; i++) {
        const curr = plies[i];
        const before = analyses[i - 1];
        const after = analyses[i];
        if (!curr.uci || !before?.final || !after?.final) continue;
        const mover: 'white' | 'black' = i % 2 === 1 ? 'white' : 'black';
        classifications[curr.ply] = classifyMove(curr.uci, mover, before, after);
      }

      const grade = computePlayerGameGrade({
        plies,
        classifications,
        side: game.playedAs,
        targetDepthPlies,
      });
      if (grade && grade.moveCount >= 2) {
        saveStoredGameGrade(game.id, grade);
      }

      const profile = buildGameCoachProfile({
        game,
        plies,
        analyses,
        classifications,
        targetDepthPlies,
      });
      resolve(profile);
    };

    manager = new StockfishManager((nextAnalyses) => {
      if (abortRef.current) {
        finish(null);
        return;
      }
      const doneCount = plies.reduce(
        (acc, p) => (nextAnalyses[p.ply]?.final ? acc + 1 : acc),
        0,
      );
      if (doneCount >= plies.length) {
        finish(nextAnalyses);
      }
    }, Math.min(targetDepthPlies, 6)); // Fast batch scan (capped at depth 6 for rapid multi-game profiling)

    manager.syncPositions(plies);
  });
}

export function PersonalCoachView({
  aiModel,
  onChangeAiModel,
  gradingSettings,
  onOpenGameInAnalyze,
}: PersonalCoachViewProps) {
  const [games, setGames] = useState<RecordedGame[]>([]);
  const [profilesMap, setProfilesMap] = useState<Record<string, GameCoachProfile>>(() =>
    loadCoachProfiles(),
  );
  const [loadingGames, setLoadingGames] = useState(true);
  const [syncingChessCom, setSyncingChessCom] = useState(false);
  const [chesscomUser, setChesscomUser] = useState(
    () => window.localStorage.getItem('lcc-chesscom-user') ?? '',
  );
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const scanAbortRef = useRef({ current: false });

  const [report, setReport] = useState<PersonalCoachReport | null>(() => {
    try {
      const raw = window.localStorage.getItem(REPORT_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PersonalCoachReport) : null;
    } catch {
      return null;
    }
  });
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState(false);

  const [chatMessages, setChatMessages] = useState<
    Array<{ id: string; role: 'user' | 'assistant'; content: string; error?: boolean }>
  >([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const targetDepthPlies = getTargetPliesDepth(gradingSettings);

  useEffect(() => {
    return () => {
      scanAbortRef.current.current = true;
    };
  }, []);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatLoading]);

  const loadAllGames = useCallback(async () => {
    setLoadingGames(true);
    const list = await fetchRecordedGames();
    setGames(list);
    setProfilesMap(loadCoachProfiles());
    setLoadingGames(false);
  }, []);

  useEffect(() => {
    void loadAllGames();
  }, [loadAllGames]);

  const activeProfiles = useMemo(() => {
    const byId = new Set(games.map((g) => g.id));
    const list = Object.values(profilesMap).filter(
      (p) => byId.size === 0 || byId.has(p.gameId),
    );
    return list.sort((a, b) => (b.playedAt || '').localeCompare(a.playedAt || ''));
  }, [games, profilesMap]);

  const unscannedGames = useMemo(
    () => games.filter((g) => !profilesMap[g.id]),
    [games, profilesMap],
  );

  const stats = useMemo(
    () => aggregateCoachStats(activeProfiles),
    [activeProfiles],
  );

  const { statsSummary, gamesDigest } = useMemo(
    () => buildCoachPrompts(activeProfiles),
    [activeProfiles],
  );

  const handleSyncChessCom = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = chesscomUser.trim();
    if (!user) return;
    window.localStorage.setItem('lcc-chesscom-user', user);
    setSyncingChessCom(true);
    setSyncNotice(null);
    const res = await importChessComUsername(user);
    setSyncingChessCom(false);
    if (!res.ok) {
      setSyncNotice(res.error ?? 'Failed to sync Chess.com games');
      return;
    }
    setGames(res.games);
    setSyncNotice(
      res.importedCount > 0
        ? `Synced ${res.importedCount} new game${res.importedCount === 1 ? '' : 's'} from Chess.com!`
        : 'Your Chess.com games are already up to date.',
    );
  };

  const handleGenerateReport = useCallback(
    async (profilesOverride?: GameCoachProfile[]) => {
      const target = profilesOverride ?? activeProfiles;
      if (target.length === 0) return;
      setReportLoading(true);
      setReportError(false);

      const prompts = buildCoachPrompts(target);
      const res = await fetchPersonalCoachReport({
        model: aiModel,
        statsSummary: prompts.statsSummary,
        gamesDigest: prompts.gamesDigest,
      });

      setReportLoading(false);
      if (res) {
        setReport(res);
        try {
          window.localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(res));
        } catch {
          // ignore storage quota
        }
      } else {
        setReportError(true);
      }
    },
    [activeProfiles, aiModel],
  );

  const handleScanAllGames = async () => {
    if (scanning || unscannedGames.length === 0) return;
    scanAbortRef.current = { current: false };
    setScanning(true);

    let latestMap = loadCoachProfiles();
    const batch = unscannedGames.slice(0, 20);
    for (let i = 0; i < batch.length; i++) {
      if (scanAbortRef.current.current) break;
      const g = batch[i];
      setScanProgress({
        current: i + 1,
        total: batch.length,
        label: `${g.white} vs ${g.black}`,
      });
      const profile = await analyzeSingleGameWithStockfish(
        g,
        targetDepthPlies,
        scanAbortRef.current,
      );
      if (profile) {
        latestMap = saveCoachProfile(profile);
        setProfilesMap(latestMap);
      }
    }

    setScanning(false);
    setScanProgress(null);

    if (!scanAbortRef.current.current) {
      const updatedProfiles = Object.values(latestMap).sort((a, b) =>
        (b.playedAt || '').localeCompare(a.playedAt || ''),
      );
      if (updatedProfiles.length > 0) {
        void handleGenerateReport(updatedProfiles);
      }
    }
  };

  const handleAskPersonalCoach = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || chatLoading) return;

    const history: CoachChatTurn[] = chatMessages
      .filter((m) => !m.error)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setChatInput('');
    setChatMessages((prev) => [
      ...prev,
      { id: `pu-${Date.now()}`, role: 'user', content: question },
    ]);
    setChatLoading(true);

    const answer = await askPersonalCoachChat({
      model: aiModel,
      statsSummary,
      gamesDigest,
      reportSummary: report?.overallDiagnosis,
      question,
      history,
    });

    setChatLoading(false);
    if (answer) {
      setChatMessages((prev) => [
        ...prev,
        { id: `pa-${Date.now()}`, role: 'assistant', content: answer },
      ]);
    } else {
      setChatMessages((prev) => [
        ...prev,
        {
          id: `pe-${Date.now()}`,
          role: 'assistant',
          content: 'Personal Coach could not respond right now. Please try again.',
          error: true,
        },
      ]);
    }
  };

  const totalPhaseErrs = Math.max(
    1,
    stats.phaseTotals.opening + stats.phaseTotals.middlegame + stats.phaseTotals.endgame,
  );

  return (
    <div className="personal-coach-shell">
      {/* Top Personal Coach Header & Controls */}
      <section className="panel-card personal-coach-hero">
        <div className="personal-coach-hero-top">
          <div className="personal-coach-title-wrap">
            <div className="brand-mark">
              <Award size={20} className="brand-icon" />
            </div>
            <div>
              <h2 className="personal-coach-heading">Personal Chess Coach</h2>
              <p className="personal-coach-sub">
                Analyzes ALL your games together to spot repeated mistakes, backed by
                GothamChess’s first 10 Slowrun episodes &amp; DeepSeek{' '}
                <strong>{AI_MODEL_LABELS[aiModel]}</strong>.
              </p>
            </div>
          </div>

          <div className="personal-coach-hero-actions">
            <div className="practice-side-toggle">
              <button
                type="button"
                className={`side-chip ${aiModel === 'deepseek-flash' ? 'side-active' : ''}`}
                onClick={() => onChangeAiModel('deepseek-flash')}
              >
                V4.1 1214
              </button>
              <button
                type="button"
                className={`side-chip ${aiModel === 'deepseek-v4-pro' ? 'side-active' : ''}`}
                onClick={() => onChangeAiModel('deepseek-v4-pro')}
              >
                V4 Pro
              </button>
            </div>

            <button
              type="button"
              className={`btn btn-secondary btn-sm ${episodesOpen ? 'btn-active' : ''}`}
              onClick={() => setEpisodesOpen((v) => !v)}
            >
              <BookOpen size={14} />
              <span>Slowrun Ep 1–10 ({COACH_LESSONS.length})</span>
            </button>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loadingGames}
              onClick={() => void loadAllGames()}
            >
              <RefreshCw size={14} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Sync Chess.com + Scan All Games Bar */}
        <div className="personal-coach-sync-bar">
          <form className="personal-sync-form" onSubmit={handleSyncChessCom}>
            <input
              type="text"
              className="url-input browser-search-input"
              style={{ paddingLeft: '11px' }}
              value={chesscomUser}
              onChange={(e) => setChesscomUser(e.target.value)}
              placeholder="Chess.com username (e.g. FaresFilms)"
            />
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              disabled={syncingChessCom || !chesscomUser.trim()}
            >
              <Download size={14} />
              <span>{syncingChessCom ? 'Syncing...' : 'Sync Last 25 Games'}</span>
            </button>
          </form>

          <div className="personal-scan-actions">
            {unscannedGames.length > 0 && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={scanning}
                onClick={() => void handleScanAllGames()}
              >
                <ScanSearch size={15} />
                <span>
                  {scanning
                    ? `Scanning ${scanProgress?.current ?? 1}/${scanProgress?.total ?? unscannedGames.length}...`
                    : `Scan ${unscannedGames.length} Unanalyzed Game${unscannedGames.length === 1 ? '' : 's'}`}
                </span>
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={reportLoading || activeProfiles.length === 0}
              onClick={() => void handleGenerateReport()}
            >
              <Sparkles size={14} />
              <span>
                {reportLoading
                  ? 'Analyzing Patterns...'
                  : report
                    ? 'Update Coaching Report'
                    : 'Generate Coaching Report'}
              </span>
            </button>
          </div>
        </div>

        {syncNotice && <div className="import-status-msg">{syncNotice}</div>}

        {scanning && scanProgress && (
          <div className="analysis-progress-bar">
            <div className="analysis-progress-text">
              Scanning game {scanProgress.current}/{scanProgress.total}: {scanProgress.label}...
            </div>
            <div className="analysis-progress-track">
              <div
                className="analysis-progress-fill"
                style={{
                  width: `${Math.round((scanProgress.current / scanProgress.total) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {episodesOpen && (
          <div className="lessons-drawer">
            <div className="lessons-drawer-header">
              <div>
                <strong>GothamChess Slowrun Curriculum (Episodes 1–10 Loaded in DeepSeek Context)</strong>
                <p className="lessons-drawer-sub">
                  All {COACH_LESSONS.length} extracted principles from Episodes 1–10 are actively
                  referenced by your Personal Coach and Move Coach.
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
                    <ExternalLink size={11} />
                  </a>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Cross-Game Statistics Strip */}
      <section className="personal-stats-grid">
        <div className="personal-stat-card">
          <span className="personal-stat-label">Games Scanned</span>
          <strong className="personal-stat-value">
            {stats.totalGames} <span className="personal-stat-muted">/ {games.length}</span>
          </strong>
          <span className="personal-stat-sub">
            {stats.wins}W – {stats.losses}L – {stats.draws}D
          </span>
        </div>

        <div className="personal-stat-card">
          <span className="personal-stat-label">Average Game Elo</span>
          <strong
            className="personal-stat-value"
            style={{
              color: stats.avgElo ? getEloTierColor(stats.avgElo) : undefined,
            }}
          >
            {stats.avgElo ? `~${stats.avgElo} Elo` : '--'}
          </strong>
          <span className="personal-stat-sub">
            {stats.avgAccuracy !== null ? `${stats.avgAccuracy}% avg accuracy` : 'Scan games to grade'}
          </span>
        </div>

        <div className="personal-stat-card">
          <span className="personal-stat-label">Errors per Game</span>
          <strong className="personal-stat-value">
            {stats.totalGames > 0 ? `${stats.blundersPerGame} ??` : '--'}
          </strong>
          <span className="personal-stat-sub">
            {stats.totalGames > 0
              ? `${stats.mistakesPerGame} mistakes/game avg`
              : 'No data yet'}
          </span>
        </div>

        <div className="personal-stat-card">
          <span className="personal-stat-label">Where Mistakes Happen</span>
          <div className="phase-bars">
            <div className="phase-bar-row">
              <span>Opening (1–10)</span>
              <div className="phase-bar-track">
                <div
                  className="phase-bar-fill phase-opening"
                  style={{
                    width: `${Math.round((stats.phaseTotals.opening / totalPhaseErrs) * 100)}%`,
                  }}
                />
              </div>
              <strong>{stats.phaseTotals.opening}</strong>
            </div>
            <div className="phase-bar-row">
              <span>Middle (11–25)</span>
              <div className="phase-bar-track">
                <div
                  className="phase-bar-fill phase-middle"
                  style={{
                    width: `${Math.round((stats.phaseTotals.middlegame / totalPhaseErrs) * 100)}%`,
                  }}
                />
              </div>
              <strong>{stats.phaseTotals.middlegame}</strong>
            </div>
            <div className="phase-bar-row">
              <span>Endgame (26+)</span>
              <div className="phase-bar-track">
                <div
                  className="phase-bar-fill phase-endgame"
                  style={{
                    width: `${Math.round((stats.phaseTotals.endgame / totalPhaseErrs) * 100)}%`,
                  }}
                />
              </div>
              <strong>{stats.phaseTotals.endgame}</strong>
            </div>
          </div>
        </div>
      </section>

      {/* Main 2-Column Personal Coach Body */}
      <div className="personal-coach-grid">
        {/* Left: Recurring Mistakes & Personal Coaching Report */}
        <div className="personal-coach-main">
          {stats.topPatterns.length > 0 && (
            <section className="panel-card">
              <div className="personal-section-head">
                <AlertTriangle size={15} style={{ color: '#fb923c' }} />
                <span>Detected Repeated Mistake Patterns (Stockfish)</span>
              </div>
              <div className="pattern-chips-grid">
                {stats.topPatterns.slice(0, 6).map((pat) => (
                  <div key={pat.tag} className="pattern-stat-chip">
                    <span className="pattern-chip-title">{pat.label}</span>
                    <span className="pattern-chip-count">
                      {pat.gameCount}/{stats.totalGames} games ({pat.occurrences}×)
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="game-review-card">
            <div className="game-review-header">
              <span className="game-review-title">
                <Sparkles size={15} />
                <span>DeepSeek Personal Coaching Report</span>
              </span>
              {activeProfiles.length > 0 && (
                <button
                  type="button"
                  className="coach-hint-reveal-btn"
                  disabled={reportLoading}
                  onClick={() => void handleGenerateReport()}
                >
                  {reportLoading ? 'Analyzing...' : report ? 'Regenerate' : 'Generate'}
                </button>
              )}
            </div>

            {activeProfiles.length === 0 ? (
              <p className="game-review-muted">
                {games.length === 0
                  ? 'Enter your Chess.com username above and click "Sync Last 25 Games" (or play with the extension), then click "Scan Games" so your Personal Coach can study all of your mistakes.'
                  : `You have ${games.length} recorded game${games.length === 1 ? '' : 's'} ready. Click "Scan ${unscannedGames.length} Unanalyzed Games" above and DeepSeek will build your personalized improvement plan!`}
              </p>
            ) : reportLoading ? (
              <p className="game-review-muted">
                DeepSeek {AI_MODEL_LABELS[aiModel]} is reviewing all {activeProfiles.length} of
                your analyzed games against GothamChess’s 10 Slowrun episodes...
              </p>
            ) : report ? (
              <div className="game-review-body">
                <div className="personal-diagnosis-box">
                  <span className="specific-lesson-sublabel">Overall Diagnosis</span>
                  <p>{report.overallDiagnosis}</p>
                </div>

                {report.recurringHabits.length > 0 && (
                  <div className="personal-habits-stack">
                    {report.recurringHabits.map((h, idx) => (
                      <div key={`${idx}-${h.title}`} className="specific-lesson-card specific-lesson-main">
                        <div className="specific-lesson-top">
                          <span className="specific-lesson-tag tag-main">
                            Repeated Habit #{idx + 1} • {h.frequency}
                          </span>
                          {h.slowrunLesson && (
                            <a
                              href={h.slowrunLesson.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="lesson-jump-btn"
                              style={{ textDecoration: 'none' }}
                            >
                              <span>Slowrun Ep {h.slowrunLesson.episode}</span>
                              <ExternalLink size={11} />
                            </a>
                          )}
                        </div>

                        <h4 className="specific-lesson-title">{h.title}</h4>

                        {h.examples.length > 0 && (
                          <div className="specific-lesson-block">
                            <span className="specific-lesson-sublabel">Where you did this:</span>
                            <ul className="game-review-list">
                              {h.examples.map((ex, i) => (
                                <li key={i}>{ex}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {h.whyItHurts && (
                          <div className="specific-lesson-block">
                            <span className="specific-lesson-sublabel">Why it keeps costing you:</span>
                            <p>{h.whyItHurts}</p>
                          </div>
                        )}

                        <div className="specific-lesson-rule-box">
                          <span className="specific-lesson-sublabel">
                            <Target size={12} />
                            <span>How to fix it for good:</span>
                          </span>
                          <p>{h.concreteFix}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {report.nextFiveGamesChecklist.length > 0 && (
                  <div className="personal-checklist-box">
                    <span className="specific-lesson-sublabel" style={{ color: '#86efac' }}>
                      <CheckCircle2 size={13} />
                      <span>Checklist for Your Next 5 Games</span>
                    </span>
                    <ul className="game-review-list">
                      {report.nextFiveGamesChecklist.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {report.strengths.length > 0 && (
                  <div className="game-review-section">
                    <strong>What You’re Already Doing Well</strong>
                    <ul className="game-review-list">
                      {report.strengths.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : reportError ? (
              <p className="commentary-error">
                Could not generate Personal Coach report right now. Click Generate to retry.
              </p>
            ) : (
              <p className="game-review-muted">
                {activeProfiles.length} games scanned and ready! Click{' '}
                <strong>Generate Coaching Report</strong> above to see your repeated habits.
              </p>
            )}
          </section>

          {/* Analyzed Games Quick List */}
          {activeProfiles.length > 0 && (
            <section className="panel-card">
              <div className="personal-section-head">
                <Award size={15} style={{ color: '#81b64c' }} />
                <span>Scanned Games History ({activeProfiles.length})</span>
              </div>
              <div className="personal-games-mini-list">
                {activeProfiles.slice(0, 12).map((p) => {
                  const opp = p.playedAs === 'white' ? p.black : p.white;
                  return (
                    <button
                      key={p.gameId}
                      type="button"
                      className="personal-mini-game-row"
                      onClick={() => onOpenGameInAnalyze(p.gameId)}
                    >
                      <span
                        className={`result-pill ${
                          p.outcome === 'win'
                            ? 'result-win'
                            : p.outcome === 'loss'
                              ? 'result-loss'
                              : 'result-draw'
                        }`}
                      >
                        {p.outcome.toUpperCase()}
                      </span>
                      <span className="personal-mini-opp">
                        vs {opp} ({p.moveCount}m)
                      </span>
                      <span
                        className="game-card-elo-pill"
                        style={{
                          color: getEloTierColor(p.estimatedElo),
                          borderColor: `${getEloTierColor(p.estimatedElo)}55`,
                        }}
                      >
                        ~{p.estimatedElo} Elo
                      </span>
                      <span className="personal-mini-blunders">
                        {p.counts.blunder} ?? • {p.counts.mistake} ?
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* Right: Cross-Game Personal Coach Chat */}
        <aside className="personal-coach-side">
          <div className="coach-chat-card personal-chat-card">
            <div className="coach-chat-header">
              <div className="coach-chat-title">
                <Sparkles size={15} className="coach-chat-icon" />
                <span>Chat With Your Personal Coach</span>
                <span className="coach-ai-badge coach-ai-ready">
                  {AI_MODEL_LABELS[aiModel]}
                </span>
              </div>
              {chatMessages.length > 0 && (
                <button
                  type="button"
                  className="saved-game-icon-btn"
                  onClick={() => setChatMessages([])}
                  title="Clear chat"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>

            <div className="coach-chat-context-pill">
              <span>
                Memory: <strong>{activeProfiles.length} analyzed games</strong> +{' '}
                <strong>10 GothamChess Slowrun episodes</strong>
              </span>
            </div>

            <div className="coach-chat-messages" ref={chatScrollRef}>
              {chatMessages.length === 0 ? (
                <div className="coach-chat-empty">
                  <p className="coach-chat-empty-lead">
                    Ask your Personal Coach anything about your overall play, repeated habits,
                    Elo progress, or what to practice next:
                  </p>
                  <div className="coach-chat-starters">
                    {PERSONAL_STARTERS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="coach-starter-chip"
                        disabled={activeProfiles.length === 0 || chatLoading}
                        onClick={() => void handleAskPersonalCoach(prompt)}
                      >
                        <MessageSquarePlus size={13} />
                        <span>{prompt}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                chatMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`coach-msg coach-msg-${msg.role} ${
                      msg.error ? 'coach-msg-error' : ''
                    }`}
                  >
                    <div className="coach-msg-meta">
                      <span className="coach-msg-author">
                        {msg.role === 'user'
                          ? 'You'
                          : `Personal Coach (${AI_MODEL_LABELS[aiModel]})`}
                      </span>
                    </div>
                    <div className="coach-msg-body">{msg.content}</div>
                  </div>
                ))
              )}

              {chatLoading && (
                <div className="coach-msg coach-msg-assistant coach-msg-loading">
                  <Sparkles size={13} />
                  <span>Personal Coach is reviewing your game history...</span>
                </div>
              )}
            </div>

            <form
              className="coach-chat-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleAskPersonalCoach(chatInput);
              }}
            >
              <input
                type="text"
                className="url-input coach-chat-input"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={
                  activeProfiles.length === 0
                    ? 'Scan at least 1 game first...'
                    : 'Ask your Personal Coach anything...'
                }
                disabled={chatLoading || activeProfiles.length === 0}
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm coach-chat-send"
                disabled={chatLoading || !chatInput.trim() || activeProfiles.length === 0}
              >
                <Send size={14} />
                <span>Ask</span>
              </button>
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
}
