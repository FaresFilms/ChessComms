import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  ScanSearch,
  Send,
  Sparkles,
  Target,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  AI_MODEL_LABELS,
  askPersonalCoachChat,
  fetchPersonalCoachReport,
  type AiCoachModel,
  type CoachBoardAnnotation,
  type CoachChatTurn,
  type CoachVisualDemo,
  type PersonalCoachReport,
} from '../analysis/aiCommentary';
import { classifyMove } from '../analysis/classify';
import { COACH_LESSONS, SLOWRUN_SOURCES } from '../analysis/coachLessons';
import {
  aggregateCoachStats,
  buildGameCoachProfile,
  findProfileForAccountGame,
  getActiveCoachAccount,
  getGamePerspectiveForAccount,
  loadCoachAccounts,
  loadCoachProfiles,
  normalizeAccountKey,
  PATTERN_TAG_LABELS,
  persistCoachAccounts,
  saveCoachProfile,
  setActiveCoachAccount,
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
import { CoachDemoBoard } from './CoachDemoBoard';

const REPORT_STORAGE_PREFIX = 'lcc-personal-coach-report';
const CHAT_STORAGE_PREFIX = 'lcc-personal-coach-chat';

const VISUAL_STARTERS = [
  'Why am I losing games? Show me proof on the board!',
  'Show me where I keep leaving pieces hanging.',
  'Show me my worst opening mistakes on the board.',
  'Which GothamChess Slowrun episode fixes my #1 flaw?',
];

interface PersonalChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  visualDemos?: CoachVisualDemo[];
  error?: boolean;
}

interface PersonalCoachViewProps {
  aiModel: AiCoachModel;
  onChangeAiModel: (next: AiCoachModel) => void;
  gradingSettings: GradingSettings;
  onOpenGameInAnalyze: (gameId: string, ply?: number) => void;
}

function getAccountStorageSuffix(account: string | null): string {
  return account ? `::${normalizeAccountKey(account)}` : '::all';
}

function loadSavedReport(account: string | null): PersonalCoachReport | null {
  try {
    const key = `${REPORT_STORAGE_PREFIX}${getAccountStorageSuffix(account)}`;
    const raw =
      window.localStorage.getItem(key) ??
      window.localStorage.getItem(REPORT_STORAGE_PREFIX);
    return raw ? (JSON.parse(raw) as PersonalCoachReport) : null;
  } catch {
    return null;
  }
}

function saveReportForAccount(account: string | null, report: PersonalCoachReport): void {
  try {
    const key = `${REPORT_STORAGE_PREFIX}${getAccountStorageSuffix(account)}`;
    window.localStorage.setItem(key, JSON.stringify(report));
  } catch {
    // Ignore storage quota issues
  }
}

function loadSavedChat(account: string | null): PersonalChatMessage[] {
  try {
    const key = `${CHAT_STORAGE_PREFIX}${getAccountStorageSuffix(account)}`;
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PersonalChatMessage[]).slice(-24) : [];
  } catch {
    return [];
  }
}

function saveChatForAccount(account: string | null, msgs: PersonalChatMessage[]): void {
  try {
    const key = `${CHAT_STORAGE_PREFIX}${getAccountStorageSuffix(account)}`;
    window.localStorage.setItem(key, JSON.stringify(msgs.slice(-24)));
  } catch {
    // Ignore storage quota issues
  }
}

function buildFallbackDemosFromProfiles(profiles: GameCoachProfile[]): CoachVisualDemo[] {
  const candidates: Array<{
    winLoss: number;
    demo: CoachVisualDemo;
  }> = [];

  for (const p of profiles) {
    const opp = p.playedAs === 'white' ? p.black : p.white;
    for (const m of p.topMistakes) {
      const annotations: CoachBoardAnnotation[] = [];
      if (m.playedUci && m.playedUci.length >= 4) {
        annotations.push({
          type: 'circle',
          from: m.playedUci.slice(2, 4),
          color: 'red',
        });
      }
      if (m.refutationUci && m.refutationUci.length >= 4) {
        annotations.push({
          type: 'arrow',
          from: m.refutationUci.slice(0, 2),
          to: m.refutationUci.slice(2, 4),
          color: 'red',
        });
      }
      if (m.betterMoveUci && m.betterMoveUci.length >= 4) {
        annotations.push({
          type: 'arrow',
          from: m.betterMoveUci.slice(0, 2),
          to: m.betterMoveUci.slice(2, 4),
          color: 'green',
        });
      }
      const firstTag = m.tags[0] ? PATTERN_TAG_LABELS[m.tags[0]] : 'Big Evaluation Drop';
      candidates.push({
        winLoss: m.winLoss,
        demo: {
          gameId: p.gameId,
          opponent: opp,
          moveNumber: m.moveNumber,
          ply: m.ply,
          title: `${firstTag} (${m.san})`,
          caption: `${m.san} dropped ${m.winLoss.toFixed(0)}% win chance (${m.evalBefore} → ${m.evalAfter}).${
            m.betterMoveSan ? ` Better was ${m.betterMoveSan}.` : ''
          }${m.refutationLineSan ? ` Punished by ${m.refutationLineSan}.` : ''}`,
          showStage: 'animate',
          annotations,
        },
      });
    }
  }

  return candidates
    .sort((a, b) => b.winLoss - a.winLoss)
    .slice(0, 6)
    .map((c) => c.demo);
}

function buildCoachPrompts(
  profiles: GameCoachProfile[],
  accountUsername: string | null,
): {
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
    accountUsername ? `Player Account: ${accountUsername}` : 'Player Account: All Recorded Games',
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
          const metaParts = [
            `gameId=${p.gameId}`,
            `ply=${m.ply}`,
            m.playedUci ? `playedUci=${m.playedUci}` : null,
            m.betterMoveUci ? `betterUci=${m.betterMoveUci}` : null,
            m.refutationUci ? `refutationUci=${m.refutationUci}` : null,
          ]
            .filter(Boolean)
            .join(' ');
          return `  * [${metaParts}] Move ${m.moveNumber} (${m.phase}): ${m.san} [${m.rating.toUpperCase()} ${m.evalBefore}->${m.evalAfter}]${
            m.betterMoveSan ? ` (better: ${m.betterMoveSan})` : ''
          }${m.refutationLineSan ? ` (punished by: ${m.refutationLineSan})` : ''} — Patterns: ${tagNames}`;
        })
        .join('\n');

      return `Game #${idx + 1} [gameId=${p.gameId}] (${dateStr}): vs ${opp} | Played ${p.playedAs} | ${p.outcome.toUpperCase()} (${p.result}) | ${p.moveCount} moves | ~${p.estimatedElo} Elo (${p.accuracy}% acc) | Blunders: ${p.counts.blunder}, Mistakes: ${p.counts.mistake}\n${
        mistakes || '  * No major mistakes recorded'
      }`;
    })
    .join('\n\n');

  return { statsSummary, gamesDigest };
}

function analyzeSingleGameWithStockfish(
  game: RecordedGame,
  targetDepthPlies: number,
  accountUsername: string | null,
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

    const perspective = getGamePerspectiveForAccount(game, accountUsername);
    const effectiveSide: 'white' | 'black' = perspective ?? game.playedAs;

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
        side: effectiveSide,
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
        accountUsername: accountUsername ?? undefined,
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
    }, Math.min(targetDepthPlies, 6));

    manager.syncPositions(plies);
  });
}

export function PersonalCoachView({
  aiModel,
  onChangeAiModel,
  gradingSettings,
  onOpenGameInAnalyze,
}: PersonalCoachViewProps) {
  const [accounts, setAccounts] = useState<string[]>(() => loadCoachAccounts());
  const [activeAccount, setActiveAccount] = useState<string | null>(() => {
    const saved = getActiveCoachAccount();
    if (saved) return saved;
    return loadCoachAccounts()[0] ?? null;
  });
  const [addingAccount, setAddingAccount] = useState(false);
  const [newAccountInput, setNewAccountInput] = useState('');

  const [games, setGames] = useState<RecordedGame[]>([]);
  const [profilesMap, setProfilesMap] = useState<Record<string, GameCoachProfile>>(() =>
    loadCoachProfiles(),
  );
  const [loadingGames, setLoadingGames] = useState(true);
  const [syncingChessCom, setSyncingChessCom] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const scanAbortRef = useRef({ current: false });

  const [report, setReport] = useState<PersonalCoachReport | null>(() =>
    loadSavedReport(getActiveCoachAccount() ?? loadCoachAccounts()[0] ?? null),
  );
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState(false);

  const [chatMessages, setChatMessages] = useState<PersonalChatMessage[]>(() =>
    loadSavedChat(getActiveCoachAccount() ?? loadCoachAccounts()[0] ?? null),
  );
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);

  const [activeDemos, setActiveDemos] = useState<CoachVisualDemo[]>([]);
  const [activeDemoIndex, setActiveDemoIndex] = useState(0);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const refreshGames = useCallback(async () => {
    setLoadingGames(true);
    const list = await fetchRecordedGames();
    setGames(list);
    setProfilesMap(loadCoachProfiles());
    setLoadingGames(false);
  }, []);

  useEffect(() => {
    void refreshGames();
    return () => {
      scanAbortRef.current.current = true;
    };
  }, [refreshGames]);

  // Games belonging to the active account (or all games if no account is selected)
  const accountGames = useMemo(() => {
    if (!activeAccount) return games;
    return games.filter((g) => getGamePerspectiveForAccount(g, activeAccount) !== null);
  }, [games, activeAccount]);

  const activeProfiles = useMemo(() => {
    const list: GameCoachProfile[] = [];
    for (const g of accountGames) {
      const p = findProfileForAccountGame(profilesMap, g.id, activeAccount);
      if (p) list.push(p);
    }
    return list;
  }, [accountGames, profilesMap, activeAccount]);

  const unscannedGames = useMemo(
    () =>
      accountGames.filter(
        (g) => !findProfileForAccountGame(profilesMap, g.id, activeAccount),
      ),
    [accountGames, profilesMap, activeAccount],
  );

  const stats = useMemo(() => aggregateCoachStats(activeProfiles), [activeProfiles]);

  // Fallback demos built from worst scanned blunders so the Demo Board is always live
  const fallbackDemos = useMemo(
    () => buildFallbackDemosFromProfiles(activeProfiles),
    [activeProfiles],
  );

  // Switch account: load per-account report, chat, and reset board demos
  const handleSelectAccount = useCallback(
    (username: string | null) => {
      setActiveAccount(username);
      setActiveCoachAccount(username);
      setSyncNotice(null);
      const nextReport = loadSavedReport(username);
      const nextChat = loadSavedChat(username);
      setReport(nextReport);
      setChatMessages(nextChat);
      setReportError(false);

      // Pick the freshest visual demos from chat or report if any
      const latestChatDemos = [...nextChat]
        .reverse()
        .find((m) => m.visualDemos && m.visualDemos.length > 0)?.visualDemos;
      const firstReportDemos = nextReport?.recurringHabits.find(
        (h) => h.visualDemos && h.visualDemos.length > 0,
      )?.visualDemos;

      if (latestChatDemos && latestChatDemos.length > 0) {
        setActiveDemos(latestChatDemos);
        setActiveDemoIndex(0);
      } else if (firstReportDemos && firstReportDemos.length > 0) {
        setActiveDemos(firstReportDemos);
        setActiveDemoIndex(0);
      } else {
        setActiveDemos([]);
        setActiveDemoIndex(0);
      }
    },
    [],
  );

  // If no explicit demos loaded yet, display fallback demos from worst blunders
  const displayedDemos = activeDemos.length > 0 ? activeDemos : fallbackDemos;

  const showDemosOnBoard = useCallback((demos: CoachVisualDemo[], startIndex = 0) => {
    if (!demos || demos.length === 0) return;
    setActiveDemos(demos);
    setActiveDemoIndex(Math.max(0, Math.min(startIndex, demos.length - 1)));
  }, []);

  const syncAccountGames = useCallback(
    async (username: string) => {
      const trimmed = username.trim();
      if (!trimmed) return;
      setSyncingChessCom(true);
      setSyncNotice(`Syncing ${trimmed} from Chess.com...`);
      try {
        window.localStorage.setItem('lcc-chesscom-user', trimmed);
        const res = await importChessComUsername(trimmed);
        if (res.ok) {
          setSyncNotice(
            res.importedCount > 0
              ? `Synced ${res.importedCount} new game${res.importedCount === 1 ? '' : 's'} for ${trimmed}!`
              : `${trimmed} is up to date (${res.games.length} total games).`,
          );
          await refreshGames();
        } else {
          setSyncNotice(res.error ?? `Could not sync ${trimmed}.`);
        }
      } finally {
        setSyncingChessCom(false);
      }
    },
    [refreshGames],
  );

  const handleAddAccount = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = newAccountInput.trim();
      if (!trimmed) return;

      const norm = normalizeAccountKey(trimmed);
      const exists = accounts.find((a) => normalizeAccountKey(a) === norm);
      const nextList = exists ? accounts : [...accounts, trimmed];
      const targetName = exists ?? trimmed;

      setAccounts(nextList);
      persistCoachAccounts(nextList);
      handleSelectAccount(targetName);
      setNewAccountInput('');
      setAddingAccount(false);

      await syncAccountGames(targetName);
    },
    [newAccountInput, accounts, handleSelectAccount, syncAccountGames],
  );

  const handleRemoveAccount = useCallback(
    (username: string) => {
      const norm = normalizeAccountKey(username);
      const nextList = accounts.filter((a) => normalizeAccountKey(a) !== norm);
      setAccounts(nextList);
      persistCoachAccounts(nextList);
      if (activeAccount && normalizeAccountKey(activeAccount) === norm) {
        handleSelectAccount(nextList[0] ?? null);
      }
    },
    [accounts, activeAccount, handleSelectAccount],
  );

  const generateReportFromProfiles = useCallback(
    async (profiles: GameCoachProfile[], accountForSave: string | null) => {
      if (profiles.length === 0) return;
      setReportLoading(true);
      setReportError(false);
      const { statsSummary, gamesDigest } = buildCoachPrompts(profiles, accountForSave);
      const result = await fetchPersonalCoachReport({
        model: aiModel,
        statsSummary,
        gamesDigest,
      });
      setReportLoading(false);
      if (result) {
        setReport(result);
        saveReportForAccount(accountForSave, result);
        const firstHabitDemos = result.recurringHabits.find(
          (h) => h.visualDemos && h.visualDemos.length > 0,
        )?.visualDemos;
        if (firstHabitDemos && firstHabitDemos.length > 0) {
          showDemosOnBoard(firstHabitDemos, 0);
        }
      } else {
        setReportError(true);
      }
    },
    [aiModel, showDemosOnBoard],
  );

  const handleScanAllAndCoach = useCallback(async () => {
    if (scanning) return;
    scanAbortRef.current.current = false;
    setScanning(true);
    setReportError(false);

    const targetDepth = getTargetPliesDepth(gradingSettings);
    const toScan = accountGames.filter(
      (g) => !findProfileForAccountGame(profilesMap, g.id, activeAccount),
    );
    const updatedMap = { ...profilesMap };

    for (let idx = 0; idx < toScan.length; idx++) {
      if (scanAbortRef.current.current) break;
      const g = toScan[idx];
      const side = getGamePerspectiveForAccount(g, activeAccount) ?? g.playedAs;
      const opp = side === 'white' ? g.black : g.white;
      setScanProgress({
        current: idx + 1,
        total: toScan.length,
        label: `Scanning vs ${opp} (${idx + 1}/${toScan.length})...`,
      });
      const profile = await analyzeSingleGameWithStockfish(
        g,
        targetDepth,
        activeAccount,
        scanAbortRef.current,
      );
      if (profile) {
        saveCoachProfile(profile);
        const nextProfiles = loadCoachProfiles();
        Object.assign(updatedMap, nextProfiles);
        setProfilesMap(nextProfiles);
      }
    }

    setScanning(false);
    setScanProgress(null);

    const finalProfiles = accountGames
      .map((g) => findProfileForAccountGame(updatedMap, g.id, activeAccount))
      .filter((p): p is GameCoachProfile => Boolean(p));

    if (finalProfiles.length > 0) {
      await generateReportFromProfiles(finalProfiles, activeAccount);
    }
  }, [
    scanning,
    gradingSettings,
    accountGames,
    profilesMap,
    activeAccount,
    generateReportFromProfiles,
  ]);

  const sendPersonalChat = useCallback(
    async (rawText: string) => {
      const q = rawText.trim();
      if (!q || chatLoading || activeProfiles.length === 0) return;

      const userMsg: PersonalChatMessage = {
        id: `pc-u-${Date.now()}`,
        role: 'user',
        content: q,
      };
      const priorHistory: CoachChatTurn[] = chatMessages
        .filter((m) => !m.error)
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content }));

      const nextWithUser = [...chatMessages, userMsg];
      setChatMessages(nextWithUser);
      saveChatForAccount(activeAccount, nextWithUser);
      setChatInput('');
      setChatLoading(true);

      const { statsSummary, gamesDigest } = buildCoachPrompts(activeProfiles, activeAccount);
      const reportSummary = report
        ? `Diagnosis: ${report.overallDiagnosis}\nRecurring Habits: ${report.recurringHabits
            .map((h) => `${h.title} (${h.frequency})`)
            .join('; ')}`
        : undefined;

      const reply = await askPersonalCoachChat({
        model: aiModel,
        statsSummary,
        gamesDigest,
        reportSummary,
        question: q,
        history: priorHistory,
      });

      setChatLoading(false);

      const assistantMsg: PersonalChatMessage = reply
        ? {
            id: `pc-a-${Date.now()}`,
            role: 'assistant',
            content: reply.answer,
            visualDemos: reply.visualDemos,
          }
        : {
            id: `pc-e-${Date.now()}`,
            role: 'assistant',
            content: 'Coach could not respond right now — please try again.',
            error: true,
          };

      const nextFinal = [...nextWithUser, assistantMsg];
      setChatMessages(nextFinal);
      saveChatForAccount(activeAccount, nextFinal);

      if (reply && reply.visualDemos.length > 0) {
        showDemosOnBoard(reply.visualDemos, 0);
      }

      window.setTimeout(() => {
        chatScrollRef.current?.scrollTo({
          top: chatScrollRef.current.scrollHeight,
          behavior: 'smooth',
        });
      }, 60);
    },
    [chatLoading, activeProfiles, chatMessages, activeAccount, report, aiModel, showDemosOnBoard],
  );

  const handleClearChat = useCallback(() => {
    setChatMessages([]);
    saveChatForAccount(activeAccount, []);
  }, [activeAccount]);

  return (
    <div className="personal-coach-page">
      {/* Compact Header + Multi-Account Switcher */}
      <div className="pc-top-bar">
        <div className="pc-top-row">
          <div className="pc-brand">
            <div className="pc-brand-title">
              <Award size={20} className="pc-brand-icon" />
              <h2>Visual Personal Coach</h2>
              <span className="pc-model-pill">
                DeepSeek {AI_MODEL_LABELS[aiModel]} • Slowrun Ep. 1–10
              </span>
            </div>
          </div>

          <div className="pc-top-actions">
            <select
              className="select-input compact"
              value={aiModel}
              onChange={(e) => onChangeAiModel(e.target.value as AiCoachModel)}
              title="DeepSeek model"
            >
              <option value="deepseek-flash">DeepSeek V4.1 1214 (Fast)</option>
              <option value="deepseek-v4-pro">DeepSeek V4 Pro</option>
            </select>

            {activeAccount && (
              <button
                type="button"
                className="btn-secondary"
                disabled={syncingChessCom}
                onClick={() => void syncAccountGames(activeAccount)}
                title={`Sync latest Chess.com games for ${activeAccount}`}
              >
                <Download size={14} />
                {syncingChessCom ? 'Syncing...' : `Sync ${activeAccount}`}
              </button>
            )}

            <button
              type="button"
              className="btn-primary"
              disabled={scanning || reportLoading || accountGames.length === 0}
              onClick={() => void handleScanAllAndCoach()}
            >
              <ScanSearch size={14} />
              {scanning
                ? `Scanning (${scanProgress?.current ?? 0}/${scanProgress?.total ?? 0})...`
                : unscannedGames.length > 0
                  ? `Scan ${unscannedGames.length} New & Coach`
                  : reportLoading
                    ? 'Coaching...'
                    : 'Refresh Coach Report'}
            </button>
          </div>
        </div>

        {/* Multi-Account Switcher Bar */}
        <div className="pc-accounts-bar">
          <span className="pc-accounts-label">
            <User size={13} />
            Accounts:
          </span>

          <div className="pc-account-chips">
            {accounts.map((acc) => {
              const isActive =
                activeAccount !== null &&
                normalizeAccountKey(activeAccount) === normalizeAccountKey(acc);
              return (
                <div key={acc} className={`pc-account-chip ${isActive ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="pc-account-chip-btn"
                    onClick={() => handleSelectAccount(acc)}
                  >
                    {acc}
                  </button>
                  <button
                    type="button"
                    className="pc-account-remove-btn"
                    onClick={() => handleRemoveAccount(acc)}
                    title={`Remove ${acc}`}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              className={`pc-account-chip-all ${activeAccount === null ? 'active' : ''}`}
              onClick={() => handleSelectAccount(null)}
            >
              All Games ({games.length})
            </button>

            {addingAccount ? (
              <form className="pc-add-account-form" onSubmit={(e) => void handleAddAccount(e)}>
                <input
                  type="text"
                  className="text-input pc-add-account-input"
                  placeholder="Chess.com username..."
                  value={newAccountInput}
                  onChange={(e) => setNewAccountInput(e.target.value)}
                  autoFocus
                />
                <button
                  type="submit"
                  className="btn-primary pc-add-account-submit"
                  disabled={!newAccountInput.trim() || syncingChessCom}
                >
                  Add &amp; Sync
                </button>
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => {
                    setAddingAccount(false);
                    setNewAccountInput('');
                  }}
                >
                  <X size={13} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="pc-add-account-btn"
                onClick={() => setAddingAccount(true)}
              >
                <Plus size={13} />
                Add Account
              </button>
            )}
          </div>

          {syncNotice && <span className="pc-sync-notice">{syncNotice}</span>}
        </div>

        {/* Scanning progress bar */}
        {scanning && scanProgress && (
          <div className="pc-scan-progress">
            <div className="pc-scan-progress-text">
              <RefreshCw size={13} className="spin" />
              <span>{scanProgress.label}</span>
            </div>
            <div className="pc-scan-bar">
              <div
                className="pc-scan-bar-fill"
                style={{
                  width: `${Math.round((scanProgress.current / Math.max(1, scanProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Compact KPI Strip */}
        <div className="pc-kpi-strip">
          <div className="pc-kpi-item">
            <span className="pc-kpi-label">Games ({activeAccount ?? 'All'})</span>
            <strong>
              {activeProfiles.length}
              <span className="pc-kpi-sub"> / {accountGames.length} scanned</span>
            </strong>
          </div>
          <div className="pc-kpi-item">
            <span className="pc-kpi-label">Record</span>
            <strong>
              <span className="pc-win">{stats.wins}W</span> –{' '}
              <span className="pc-loss">{stats.losses}L</span> – {stats.draws}D
            </strong>
          </div>
          <div className="pc-kpi-item">
            <span className="pc-kpi-label">Avg Game Elo</span>
            <strong
              style={{
                color: stats.avgElo !== null ? getEloTierColor(stats.avgElo) : undefined,
              }}
            >
              {stats.avgElo !== null ? `~${stats.avgElo}` : '—'}
            </strong>
          </div>
          <div className="pc-kpi-item">
            <span className="pc-kpi-label">Blunders / Game</span>
            <strong className={stats.blundersPerGame >= 2 ? 'pc-loss' : ''}>
              {activeProfiles.length > 0 ? stats.blundersPerGame : '—'}
            </strong>
          </div>
        </div>
      </div>

      {/* Empty state if account has no synced games yet */}
      {!loadingGames && accountGames.length === 0 ? (
        <div className="pc-empty-state">
          <Award size={32} />
          <h3>
            {activeAccount
              ? `No games synced yet for ${activeAccount}`
              : 'No recorded games found yet'}
          </h3>
          <p>
            {activeAccount
              ? `Click "Sync ${activeAccount}" above to pull their latest Chess.com games, or add another Chess.com username.`
              : 'Click "+ Add Account" above to enter your (or a friend’s) Chess.com username and sync games automatically.'}
          </p>
        </div>
      ) : (
        /* Main Visual-First 2-Column Workspace */
        <div className="pc-visual-grid">
          {/* LEFT COLUMN: Interactive Demo Board + Visual Habit Cards */}
          <div className="pc-stage-col">
            <CoachDemoBoard
              demos={displayedDemos}
              activeIndex={activeDemoIndex}
              onChangeIndex={setActiveDemoIndex}
              games={accountGames}
              profilesMap={profilesMap}
              accountUsername={activeAccount}
              onOpenGameAtPly={(gid, ply) => onOpenGameInAnalyze(gid, ply)}
            />

            {/* Compact Coach Diagnosis & Checklist */}
            {reportError && (
              <div className="pc-error-banner">
                <AlertTriangle size={15} />
                <span>Could not generate coach report right now. Click Refresh Coach Report to retry.</span>
              </div>
            )}

            {report && (
              <div className="pc-diagnosis-compact">
                <div className="pc-diagnosis-head">
                  <Sparkles size={15} />
                  <strong>Coach Diagnosis</strong>
                </div>
                <p className="pc-diagnosis-text">{report.overallDiagnosis}</p>

                {report.nextFiveGamesChecklist.length > 0 && (
                  <div className="pc-checklist-pills">
                    {report.nextFiveGamesChecklist.map((rule, i) => (
                      <span key={i} className="pc-check-pill">
                        <CheckCircle2 size={12} />
                        {rule}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Visual Recurring Habits Cards */}
            {report && report.recurringHabits.length > 0 && (
              <div className="pc-habits-section">
                <div className="pc-section-head">
                  <Target size={15} />
                  <h3>Recurring Habits to Fix</h3>
                  <span className="pc-section-hint">Click any example to watch it on the board</span>
                </div>

                <div className="pc-habits-list">
                  {report.recurringHabits.map((habit, idx) => (
                    <div key={idx} className="pc-habit-card">
                      <div className="pc-habit-head">
                        <strong>{habit.title}</strong>
                        <span className="pc-habit-freq">{habit.frequency}</span>
                      </div>

                      <div className="pc-habit-compact-lines">
                        {habit.whyItHurts && (
                          <p className="pc-habit-why">
                            <strong>Why:</strong> {habit.whyItHurts}
                          </p>
                        )}
                        <p className="pc-habit-fix">
                          <strong>Fix:</strong> {habit.concreteFix}
                        </p>
                      </div>

                      <div className="pc-habit-actions">
                        {habit.visualDemos && habit.visualDemos.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="btn-primary pc-show-board-btn"
                              onClick={() => showDemosOnBoard(habit.visualDemos!, 0)}
                            >
                              <Eye size={13} />
                              Show on Board ({habit.visualDemos.length})
                            </button>
                            {habit.visualDemos.map((d, dIdx) => (
                              <button
                                key={`${d.gameId}-${d.ply}-${dIdx}`}
                                type="button"
                                className="pc-game-link-chip"
                                onClick={() => onOpenGameInAnalyze(d.gameId, d.ply)}
                                title={`Open Move ${d.moveNumber} vs ${d.opponent} in Analyze Games`}
                              >
                                <ExternalLink size={11} />
                                Move {d.moveNumber} vs {d.opponent}
                              </button>
                            ))}
                          </>
                        )}

                        {habit.slowrunLesson && (
                          <a
                            href={habit.slowrunLesson.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="pc-slowrun-chip"
                          >
                            <BookOpen size={11} />
                            Slowrun Ep.{habit.slowrunLesson.episode}: {habit.slowrunLesson.title}
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Quick Clickable Links to Account's Games */}
            {accountGames.length > 0 && (
              <div className="pc-recent-games-card">
                <div className="pc-section-head">
                  <ExternalLink size={14} />
                  <h3>Jump to Any Game ({accountGames.length})</h3>
                </div>
                <div className="pc-recent-games-list">
                  {accountGames.slice(0, 12).map((g) => {
                    const side = getGamePerspectiveForAccount(g, activeAccount) ?? g.playedAs;
                    const opp = side === 'white' ? g.black : g.white;
                    const prof = findProfileForAccountGame(profilesMap, g.id, activeAccount);
                    const worstPly = prof?.topMistakes[0]?.ply;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        className="pc-recent-game-pill"
                        onClick={() => onOpenGameInAnalyze(g.id, worstPly)}
                      >
                        <span className={`pc-outcome-dot ${prof?.outcome ?? 'unknown'}`} />
                        <span className="pc-rg-opp">vs {opp}</span>
                        {prof && (
                          <span className="pc-rg-meta">
                            ~{prof.estimatedElo} • {prof.counts.blunder}B
                          </span>
                        )}
                        <ExternalLink size={11} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Collapsible Slowrun Ep. 1–10 Reference */}
            <div className="pc-slowrun-drawer">
              <button
                type="button"
                className="pc-slowrun-toggle"
                onClick={() => setEpisodesOpen((v) => !v)}
              >
                <BookOpen size={14} />
                <span>
                  GothamChess Slowrun Context ({SLOWRUN_SOURCES.length} Episodes •{' '}
                  {COACH_LESSONS.length} Lessons Loaded)
                </span>
                <span className="pc-toggle-caret">{episodesOpen ? '▲' : '▼'}</span>
              </button>
              {episodesOpen && (
                <div className="pc-slowrun-links">
                  {SLOWRUN_SOURCES.map((ep) => (
                    <a
                      key={ep.episode}
                      href={ep.url}
                      target="_blank"
                      rel="noreferrer"
                      className="pc-slowrun-ep-link"
                    >
                      Ep.{ep.episode}: {ep.title}
                      <ExternalLink size={11} />
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: Sticky Visual Coach Chat */}
          <div className="pc-chat-col">
            <div className="pc-chat-card">
              <div className="pc-chat-header">
                <div className="pc-chat-title">
                  <MessageSquarePlus size={16} />
                  <div>
                    <strong>Ask Your Visual Coach</strong>
                    <span className="pc-chat-sub">
                      {activeAccount ? `Coaching ${activeAccount}` : 'All accounts'} • Controls the
                      board live
                    </span>
                  </div>
                </div>
                {chatMessages.length > 0 && (
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    onClick={handleClearChat}
                    title="Clear conversation"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>

              <div className="pc-chat-messages" ref={chatScrollRef}>
                {chatMessages.length === 0 ? (
                  <div className="pc-chat-empty">
                    <p>
                      Ask anything about your games! Say <strong>&ldquo;Prove it&rdquo;</strong> or{' '}
                      <strong>&ldquo;Show me&rdquo;</strong> and your coach will load the exact
                      position on the board, animate your move, and draw arrows &amp; circles.
                    </p>
                    <div className="pc-starter-grid">
                      {VISUAL_STARTERS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          className="pc-starter-chip"
                          disabled={activeProfiles.length === 0 || chatLoading}
                          onClick={() => void sendPersonalChat(prompt)}
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                    {activeProfiles.length === 0 && (
                      <p className="pc-chat-scan-hint">
                        Click <strong>Scan New &amp; Coach</strong> above first so the coach can see
                        your mistakes!
                      </p>
                    )}
                  </div>
                ) : (
                  chatMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`pc-chat-bubble ${msg.role} ${msg.error ? 'error' : ''}`}
                    >
                      <div className="pc-chat-bubble-text">{msg.content}</div>

                      {msg.visualDemos && msg.visualDemos.length > 0 && (
                        <div className="pc-chat-demos">
                          {msg.visualDemos.map((demo, dIdx) => (
                            <div
                              key={`${demo.gameId}-${demo.ply}-${dIdx}`}
                              className="pc-chat-demo-row"
                            >
                              <button
                                type="button"
                                className="pc-chat-demo-show-btn"
                                onClick={() => showDemosOnBoard(msg.visualDemos!, dIdx)}
                              >
                                <Eye size={12} />
                                Show: Move {demo.moveNumber} vs {demo.opponent}
                              </button>
                              <button
                                type="button"
                                className="pc-chat-demo-open-btn"
                                onClick={() => onOpenGameInAnalyze(demo.gameId, demo.ply)}
                                title="Open this game at this move in Analyze Games"
                              >
                                <ExternalLink size={12} />
                                Open Game
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}

                {chatLoading && (
                  <div className="pc-chat-bubble assistant loading">
                    <Sparkles size={14} className="spin" />
                    <span>Coach is reviewing your games &amp; preparing the board...</span>
                  </div>
                )}
              </div>

              <form
                className="pc-chat-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendPersonalChat(chatInput);
                }}
              >
                <input
                  type="text"
                  className="text-input pc-chat-input"
                  placeholder={
                    activeProfiles.length === 0
                      ? 'Scan your games first...'
                      : 'Ask e.g. "Prove it, show me where I hang pieces"...'
                  }
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  disabled={activeProfiles.length === 0 || chatLoading}
                />
                <button
                  type="submit"
                  className="btn-primary pc-chat-send"
                  disabled={activeProfiles.length === 0 || chatLoading || !chatInput.trim()}
                >
                  <Send size={14} />
                </button>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
