import type { PlyRecord } from '../types';

export const SAVES_KEY = 'lcc-practice-saves';
export const ACTIVE_SAVE_KEY = 'lcc-practice-active-id';
export const LAST_MODE_KEY = 'lcc-last-mode';

const MAX_SAVES = 50;

export type AppMode = 'lichess' | 'local' | 'practice' | 'analyze' | 'coach';

export interface SavedPracticeGame {
  id: string;
  name: string;
  isAutoName?: boolean;
  createdAt: string;
  updatedAt: string;
  playerColor: 'white' | 'black';
  botElo: number;
  botEnabled: boolean;
  plies: PlyRecord[];
  status?: { id: number; name: string };
  winner?: 'white' | 'black';
}

export function createPracticeSaveId(): string {
  return `ps-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadSavedPracticeGames(): SavedPracticeGame[] {
  try {
    const raw = window.localStorage.getItem(SAVES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedPracticeGame =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          Array.isArray(item.plies) &&
          item.plies.length > 0,
      )
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, MAX_SAVES);
  } catch {
    return [];
  }
}

export function persistSavedPracticeGames(games: SavedPracticeGame[]): void {
  try {
    window.localStorage.setItem(SAVES_KEY, JSON.stringify(games.slice(0, MAX_SAVES)));
  } catch {
    // ignore storage quota errors
  }
}

export function getActivePracticeSaveId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_SAVE_KEY);
  } catch {
    return null;
  }
}

export function setActivePracticeSaveId(id: string | null): void {
  try {
    if (id) {
      window.localStorage.setItem(ACTIVE_SAVE_KEY, id);
    } else {
      window.localStorage.removeItem(ACTIVE_SAVE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getLastAppMode(): AppMode | null {
  try {
    const val = window.localStorage.getItem(LAST_MODE_KEY);
    if (
      val === 'lichess' ||
      val === 'local' ||
      val === 'practice' ||
      val === 'analyze' ||
      val === 'coach'
    ) {
      return val;
    }
    return null;
  } catch {
    return null;
  }
}

export function setLastAppMode(mode: AppMode): void {
  try {
    window.localStorage.setItem(LAST_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function buildAutoSaveName(params: {
  plies: PlyRecord[];
  botEnabled: boolean;
  botElo: number;
  playerColor: 'white' | 'black';
}): string {
  const { plies, botEnabled, botElo, playerColor } = params;
  const movePlies = plies.slice(1, 5);
  let base: string;
  if (movePlies.length === 0) {
    base = `New Game (${playerColor === 'white' ? 'White' : 'Black'})`;
  } else {
    const parts: string[] = [];
    for (let i = 0; i < movePlies.length; i++) {
      const san = movePlies[i].san ?? movePlies[i].uci ?? '?';
      if (i % 2 === 0) {
        parts.push(`${Math.floor(i / 2) + 1}. ${san}`);
      } else {
        parts.push(san);
      }
    }
    base = parts.join(' ');
  }
  const suffix = botEnabled ? `vs ${botElo}` : 'Both Sides';
  return `${base} • ${suffix}`;
}

export function upsertPracticeSave(
  games: SavedPracticeGame[],
  next: SavedPracticeGame,
): SavedPracticeGame[] {
  const filtered = games.filter((g) => g.id !== next.id);
  const merged = [next, ...filtered]
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
    .slice(0, MAX_SAVES);
  persistSavedPracticeGames(merged);
  return merged;
}

export function deletePracticeSave(games: SavedPracticeGame[], id: string): SavedPracticeGame[] {
  const next = games.filter((g) => g.id !== id);
  persistSavedPracticeGames(next);
  return next;
}

export function renamePracticeSave(
  games: SavedPracticeGame[],
  id: string,
  name: string,
): SavedPracticeGame[] {
  const trimmed = name.trim();
  if (!trimmed) return games;
  const next = games.map((g) =>
    g.id === id ? { ...g, name: trimmed, isAutoName: false } : g,
  );
  persistSavedPracticeGames(next);
  return next;
}

export function formatSaveRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
