import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FolderKanban,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { getEloTierColor, type StoredGameGrade } from '../analysis/eloEstimate';
import { formatRelativeDate, type RecordedGame } from '../analysis/gamesClient';

export type GameOutcomeKind = 'win' | 'loss' | 'draw';
type OutcomeFilter = 'all' | GameOutcomeKind;
type ColorFilter = 'all' | 'white' | 'black';
type SourceFilter = 'all' | 'chess.com' | 'pgn';
type GroupByMode = 'date' | 'outcome' | 'none';
type SortByMode = 'newest' | 'oldest' | 'highest-elo' | 'lowest-elo' | 'longest';

export function getGameOutcome(g: RecordedGame): GameOutcomeKind {
  const won =
    (g.result === '1-0' && g.playedAs === 'white') ||
    (g.result === '0-1' && g.playedAs === 'black');
  if (won) return 'win';
  const lost =
    (g.result === '1-0' && g.playedAs === 'black') ||
    (g.result === '0-1' && g.playedAs === 'white');
  if (lost) return 'loss';
  return 'draw';
}

export function getOutcomeVisual(outcome: GameOutcomeKind): {
  label: string;
  cls: string;
} {
  if (outcome === 'win') return { label: 'WIN', cls: 'result-win' };
  if (outcome === 'loss') return { label: 'LOSS', cls: 'result-loss' };
  return { label: 'DRAW', cls: 'result-draw' };
}

function getDateBucketLabel(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'Unknown Date';
  const d = new Date(ts);
  const now = new Date();

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 6 * 86_400_000;

  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfYesterday) return 'Yesterday';
  if (ts >= startOfWeek) return 'Last 7 Days';
  return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

interface GameBrowserPanelProps {
  games: RecordedGame[];
  selectedId: string | null;
  storedGrades: Record<string, StoredGameGrade>;
  expanded: boolean;
  onToggleExpanded: () => void;
  onSelectGame: (id: string, closeDrawer?: boolean) => void;
  onDeleteGame: (id: string) => void;
}

export function GameBrowserPanel({
  games,
  selectedId,
  storedGrades,
  expanded,
  onToggleExpanded,
  onSelectGame,
  onDeleteGame,
}: GameBrowserPanelProps) {
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [colorFilter, setColorFilter] = useState<ColorFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [groupBy, setGroupBy] = useState<GroupByMode>('date');
  const [sortBy, setSortBy] = useState<SortByMode>('newest');

  const selectedGame = useMemo(
    () => games.find((g) => g.id === selectedId) ?? null,
    [games, selectedId],
  );

  const filteredGames = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = games.filter((g) => {
      const outcome = getGameOutcome(g);
      if (outcomeFilter !== 'all' && outcome !== outcomeFilter) return false;
      if (colorFilter !== 'all' && g.playedAs !== colorFilter) return false;
      if (sourceFilter === 'chess.com' && g.source !== 'chess.com') return false;
      if (sourceFilter === 'pgn' && g.source === 'chess.com') return false;
      if (q) {
        const hay = `${g.white} ${g.black} ${g.timeControl ?? ''} ${g.result}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const timeA = Date.parse(a.playedAt || a.recordedAt) || 0;
      const timeB = Date.parse(b.playedAt || b.recordedAt) || 0;
      const eloA = storedGrades[a.id]?.elo ?? -1;
      const eloB = storedGrades[b.id]?.elo ?? -1;

      switch (sortBy) {
        case 'oldest':
          return timeA - timeB;
        case 'highest-elo':
          return eloB - eloA || timeB - timeA;
        case 'lowest-elo':
          return (eloA === -1 ? 99999 : eloA) - (eloB === -1 ? 99999 : eloB) || timeB - timeA;
        case 'longest':
          return b.moveCount - a.moveCount || timeB - timeA;
        case 'newest':
        default:
          return timeB - timeA;
      }
    });

    return list;
  }, [games, search, outcomeFilter, colorFilter, sourceFilter, sortBy, storedGrades]);

  const stats = useMemo(() => {
    let wins = 0;
    let losses = 0;
    let draws = 0;
    let eloSum = 0;
    let eloCount = 0;

    for (const g of filteredGames) {
      const o = getGameOutcome(g);
      if (o === 'win') wins += 1;
      else if (o === 'loss') losses += 1;
      else draws += 1;

      const grade = storedGrades[g.id];
      if (grade?.elo) {
        eloSum += grade.elo;
        eloCount += 1;
      }
    }

    const total = filteredGames.length;
    const winPct = total > 0 ? Math.round((wins / total) * 100) : 0;
    const avgElo = eloCount > 0 ? Math.round(eloSum / eloCount / 50) * 50 : null;
    return { total, wins, losses, draws, winPct, avgElo };
  }, [filteredGames, storedGrades]);

  const groupedSections = useMemo(() => {
    if (groupBy === 'none') {
      return [{ label: 'All Matching Games', items: filteredGames }];
    }

    const map = new Map<string, RecordedGame[]>();
    if (groupBy === 'outcome') {
      map.set('Victories', []);
      map.set('Losses', []);
      map.set('Draws', []);
      for (const g of filteredGames) {
        const o = getGameOutcome(g);
        const key = o === 'win' ? 'Victories' : o === 'loss' ? 'Losses' : 'Draws';
        map.get(key)!.push(g);
      }
    } else {
      for (const g of filteredGames) {
        const key = getDateBucketLabel(g.playedAt || g.recordedAt);
        const bucket = map.get(key);
        if (bucket) bucket.push(g);
        else map.set(key, [g]);
      }
    }

    return Array.from(map.entries())
      .filter(([, items]) => items.length > 0)
      .map(([label, items]) => ({ label, items }));
  }, [filteredGames, groupBy]);

  const currentIdx = filteredGames.findIndex((g) => g.id === selectedId);
  const prevGame = currentIdx > 0 ? filteredGames[currentIdx - 1] : null;
  const nextGame =
    currentIdx >= 0 && currentIdx < filteredGames.length - 1
      ? filteredGames[currentIdx + 1]
      : null;

  const selectedOutcome = selectedGame ? getOutcomeVisual(getGameOutcome(selectedGame)) : null;
  const selectedGrade = selectedGame ? storedGrades[selectedGame.id] : undefined;

  return (
    <div className="game-browser-wrap">
      {/* Active Game Summary & Quick Switcher Strip */}
      <div className="game-browser-active-bar">
        {selectedGame ? (
          <div className="active-game-summary">
            {selectedOutcome && (
              <span className={`result-pill ${selectedOutcome.cls}`}>
                {selectedOutcome.label}
              </span>
            )}
            <span className="active-game-matchup">
              <strong>{selectedGame.white}</strong>
              {selectedGame.whiteRating ? ` (${selectedGame.whiteRating})` : ''} vs{' '}
              <strong>{selectedGame.black}</strong>
              {selectedGame.blackRating ? ` (${selectedGame.blackRating})` : ''}
            </span>
            <span className="active-game-sub">
              Played {selectedGame.playedAs} • {selectedGame.moveCount} moves •{' '}
              {formatRelativeDate(selectedGame.playedAt || selectedGame.recordedAt)}
            </span>
            {selectedGrade && (
              <span
                className="game-card-elo-pill"
                style={{
                  color: getEloTierColor(selectedGrade.elo),
                  borderColor: `${getEloTierColor(selectedGrade.elo)}55`,
                }}
              >
                ~{selectedGrade.elo} Elo
              </span>
            )}
          </div>
        ) : (
          <div className="active-game-summary">
            <span className="active-game-sub">
              {games.length === 0
                ? 'No recorded games yet — play on Chess.com or import below.'
                : 'Select a game below to start analyzing.'}
            </span>
          </div>
        )}

        <div className="game-browser-bar-controls">
          {games.length > 1 && (
            <div className="game-step-btns">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!prevGame}
                onClick={() => prevGame && onSelectGame(prevGame.id, false)}
                title="Previous game in list"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!nextGame}
                onClick={() => nextGame && onSelectGame(nextGame.id, false)}
                title="Next game in list"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            className={`btn btn-secondary btn-sm ${expanded ? 'btn-active' : ''}`}
            onClick={onToggleExpanded}
          >
            <FolderKanban size={14} />
            <span>Browse Games ({games.length})</span>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {/* Expandable Full Categorized Browser */}
      {expanded && games.length > 0 && (
        <div className="game-browser-drawer">
          <div className="game-browser-stats-row">
            <div className="browser-stat-chip">
              <span>Showing</span>
              <strong>{stats.total} games</strong>
            </div>
            <div className="browser-stat-chip">
              <span>Record</span>
              <strong>
                <span className="stat-win">{stats.wins}W</span> –{' '}
                <span className="stat-loss">{stats.losses}L</span> –{' '}
                <span>{stats.draws}D</span> ({stats.winPct}%)
              </strong>
            </div>
            {stats.avgElo !== null && (
              <div className="browser-stat-chip">
                <span>Avg Performance</span>
                <strong style={{ color: getEloTierColor(stats.avgElo) }}>
                  ~{stats.avgElo} Elo
                </strong>
              </div>
            )}
          </div>

          <div className="game-browser-filters">
            <div className="browser-search-box">
              <Search size={14} className="browser-search-icon" />
              <input
                type="text"
                className="url-input browser-search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search player, opponent, or time control..."
              />
              {search && (
                <button
                  type="button"
                  className="browser-clear-btn"
                  onClick={() => setSearch('')}
                  title="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div className="practice-side-toggle">
              {(['all', 'win', 'loss', 'draw'] as OutcomeFilter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`side-chip ${outcomeFilter === f ? 'side-active' : ''}`}
                  onClick={() => setOutcomeFilter(f)}
                >
                  {f === 'all'
                    ? 'All Results'
                    : f === 'win'
                      ? 'Wins'
                      : f === 'loss'
                        ? 'Losses'
                        : 'Draws'}
                </button>
              ))}
            </div>

            <div className="practice-side-toggle">
              {(['all', 'white', 'black'] as ColorFilter[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`side-chip ${colorFilter === c ? 'side-active' : ''}`}
                  onClick={() => setColorFilter(c)}
                >
                  {c === 'all' ? 'Both Colors' : c === 'white' ? 'White' : 'Black'}
                </button>
              ))}
            </div>

            <div className="practice-side-toggle">
              {(['all', 'chess.com', 'pgn'] as SourceFilter[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`side-chip ${sourceFilter === s ? 'side-active' : ''}`}
                  onClick={() => setSourceFilter(s)}
                >
                  {s === 'all' ? 'All Sources' : s === 'chess.com' ? 'Chess.com' : 'PGN'}
                </button>
              ))}
            </div>

            <select
              className="tc-select browser-select"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as GroupByMode)}
              aria-label="Group games by"
            >
              <option value="date">Group: By Date</option>
              <option value="outcome">Group: By Win / Loss</option>
              <option value="none">Group: Flat List</option>
            </select>

            <select
              className="tc-select browser-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortByMode)}
              aria-label="Sort games by"
            >
              <option value="newest">Sort: Newest First</option>
              <option value="oldest">Sort: Oldest First</option>
              <option value="highest-elo">Sort: Highest Game Elo</option>
              <option value="lowest-elo">Sort: Lowest Game Elo</option>
              <option value="longest">Sort: Most Moves</option>
            </select>
          </div>

          {groupedSections.length === 0 ? (
            <div className="analysis-empty-library">
              No games match your current search or filters.
            </div>
          ) : (
            <div className="game-browser-sections">
              {groupedSections.map((section) => (
                <div key={section.label} className="game-browser-section">
                  {groupBy !== 'none' && (
                    <div className="game-browser-section-head">
                      <span>{section.label}</span>
                      <span className="analysis-count-pill">{section.items.length}</span>
                    </div>
                  )}

                  <div className="game-browser-grid">
                    {section.items.map((g) => {
                      const outcome = getGameOutcome(g);
                      const badge = getOutcomeVisual(outcome);
                      const active = g.id === selectedId;
                      const grade = storedGrades[g.id];
                      const opponent =
                        g.playedAs === 'white'
                          ? `${g.black}${g.blackRating ? ` (${g.blackRating})` : ''}`
                          : `${g.white}${g.whiteRating ? ` (${g.whiteRating})` : ''}`;

                      return (
                        <div
                          key={g.id}
                          role="button"
                          tabIndex={0}
                          className={`browser-game-card ${
                            active ? 'browser-game-card-active' : ''
                          }`}
                          onClick={() => onSelectGame(g.id, true)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectGame(g.id, true);
                            }
                          }}
                        >
                          <div className="recorded-chip-top">
                            <span className={`result-pill ${badge.cls}`}>
                              {badge.label}
                            </span>
                            <span className="recorded-chip-source">
                              {g.source === 'chess.com' ? 'Chess.com' : 'PGN'}
                              {g.timeControl ? ` • ${g.timeControl}` : ''}
                            </span>
                            <span className="recorded-chip-time">
                              {formatRelativeDate(g.playedAt || g.recordedAt)}
                            </span>
                          </div>

                          <div className="browser-card-vs">
                            <span
                              className={`color-pip ${
                                g.playedAs === 'white' ? 'pip-white' : 'pip-black'
                              }`}
                            />
                            <span className="recorded-chip-players" title={`${g.white} vs ${g.black}`}>
                              vs {opponent}
                            </span>
                          </div>

                          <div className="browser-card-footer">
                            <span className="recorded-chip-meta">
                              {g.moveCount} moves • {g.result}
                            </span>

                            <div className="browser-card-right">
                              {grade && (
                                <span
                                  className="game-card-elo-pill"
                                  style={{
                                    color: getEloTierColor(grade.elo),
                                    borderColor: `${getEloTierColor(grade.elo)}55`,
                                  }}
                                >
                                  ~{grade.elo} Elo
                                </span>
                              )}
                              <button
                                type="button"
                                className="saved-game-icon-btn saved-game-delete-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteGame(g.id);
                                }}
                                title="Delete game"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
