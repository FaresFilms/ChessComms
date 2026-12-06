import type { PlyRecord, StreamState } from '../types';

export interface LocalGameSnapshot {
  gameId: string;
  white: { name: string; joined: boolean };
  black: { name: string; joined: boolean };
  timeControl: { initialSec: number; incrementSec: number };
  plies: PlyRecord[];
  status?: { id: number; name: string };
  winner?: 'white' | 'black';
}

export interface LocalServerInfo {
  port: number;
  lanUrls: string[];
}

export const TIME_CONTROL_PRESETS = [
  { label: '3+2 Blitz', initialSec: 180, incrementSec: 2 },
  { label: '5+0 Blitz', initialSec: 300, incrementSec: 0 },
  { label: '5+3 Blitz', initialSec: 300, incrementSec: 3 },
  { label: '10+0 Rapid', initialSec: 600, incrementSec: 0 },
  { label: '15+10 Rapid', initialSec: 900, incrementSec: 10 },
  { label: 'Unlimited', initialSec: 0, incrementSec: 0 },
] as const;

async function postJson<T = unknown>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchLocalInfo(): Promise<LocalServerInfo> {
  const res = await fetch('/api/local/info', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as LocalServerInfo;
}

export function createLocalGame(opts: {
  whiteName?: string;
  blackName?: string;
  initialSec?: number;
  incrementSec?: number;
}): Promise<{ ok: boolean; gameId: string }> {
  return postJson('/api/local/new', opts);
}

export function joinLocalGame(color: 'white' | 'black', name: string): Promise<{ ok: boolean }> {
  return postJson('/api/local/join', { color, name });
}

export function sendLocalMove(move: {
  from: string;
  to: string;
  promotion?: string;
  color: 'white' | 'black';
}): Promise<{ ok: boolean; san: string; ply: number }> {
  return postJson('/api/local/move', move);
}

export function resignLocalGame(color: 'white' | 'black'): Promise<{ ok: boolean }> {
  return postJson('/api/local/resign', { color });
}

export function drawLocalGame(): Promise<{ ok: boolean }> {
  return postJson('/api/local/draw', {});
}

export function takebackLocalGame(): Promise<{ ok: boolean; ply: number }> {
  return postJson('/api/local/takeback', {});
}

export function connectLocalStream(
  onSnapshot: (snapshot: LocalGameSnapshot) => void,
  onStateChange: (state: StreamState, message?: string) => void,
): () => void {
  onStateChange('connecting');
  const source = new EventSource('/api/local/stream');

  source.onopen = () => {
    onStateChange('live');
  };

  source.onmessage = (event) => {
    try {
      const snapshot = JSON.parse(event.data) as LocalGameSnapshot;
      onSnapshot(snapshot);
      onStateChange(snapshot.status ? 'finished' : 'live');
    } catch {
      // ignore malformed frames
    }
  };

  source.onerror = () => {
    onStateChange('reconnecting', 'Reconnecting to local match server...');
  };

  return () => {
    source.close();
  };
}
