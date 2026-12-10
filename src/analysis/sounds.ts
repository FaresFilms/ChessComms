const SOUND_STORAGE_KEY = 'lcc-sound-enabled';

export type SoundEffect = 'move' | 'capture' | 'check' | 'castle' | 'notify' | 'error';

const SOUND_URLS: Record<SoundEffect, string> = {
  move: '/sounds/move.mp3',
  capture: '/sounds/capture.mp3',
  check: '/sounds/check.mp3',
  castle: '/sounds/castle.mp3',
  notify: '/sounds/notify.mp3',
  error: '/sounds/error.mp3',
};

const baseAudioCache = new Map<SoundEffect, HTMLAudioElement>();

function getBaseAudio(effect: SoundEffect): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  let audio = baseAudioCache.get(effect);
  if (!audio) {
    audio = new Audio(SOUND_URLS[effect]);
    audio.preload = 'auto';
    baseAudioCache.set(effect, audio);
  }
  return audio;
}

export function preloadSounds(): void {
  if (typeof Audio === 'undefined') return;
  (Object.keys(SOUND_URLS) as SoundEffect[]).forEach((effect) => {
    getBaseAudio(effect);
  });
}

export function isSoundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, String(enabled));
  } catch {
    // ignore storage errors
  }
}

export function playSound(
  effect: SoundEffect,
  options?: { playbackRate?: number; volume?: number }
): void {
  if (!isSoundEnabled()) return;
  const base = getBaseAudio(effect);
  if (!base) return;
  try {
    const node = base.cloneNode(true) as HTMLAudioElement;
    if (options?.playbackRate && Number.isFinite(options.playbackRate)) {
      node.playbackRate = options.playbackRate;
    }
    node.volume = options?.volume ?? 0.85;
    void node.play().catch(() => {
      // ignore browser autoplay rejections before user gesture
    });
  } catch {
    // ignore audio decode/playback errors
  }
}

export function playMoveSound(opts: { san?: string | null; isOpponent?: boolean }): void {
  const san = (opts.san ?? '').trim();
  const isCheckOrMate = san.includes('#') || san.includes('+');
  const isCapture = san.includes('x');
  const isCastle = san.startsWith('O-O');
  const isPromote = san.includes('=');

  if (isCheckOrMate) {
    playSound('check', { volume: 0.9 });
    return;
  }
  if (isCapture) {
    playSound('capture', { playbackRate: opts.isOpponent ? 0.96 : 1.02 });
    return;
  }
  if (isCastle) {
    playSound('castle');
    return;
  }
  if (isPromote) {
    playSound('notify', { playbackRate: 1.15, volume: 0.8 });
    return;
  }
  playSound('move', { playbackRate: opts.isOpponent ? 0.92 : 1.0 });
}

export function playGameStartSound(): void {
  playSound('notify', { volume: 0.75 });
}

export function playGameEndSound(): void {
  playSound('notify', { playbackRate: 0.9, volume: 0.85 });
}
