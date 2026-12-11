const DEFAULT_SERVER_URL = 'https://chesscomms-6uv5k.ondigitalocean.app';

async function getServerUrl() {
  const stored = await chrome.storage.local.get(['serverUrl']);
  const url = typeof stored.serverUrl === 'string' && stored.serverUrl.trim()
    ? stored.serverUrl.trim().replace(/\/+$/, '')
    : DEFAULT_SERVER_URL;
  return url;
}

function isPlaceholderName(name) {
  const lower = (name || '').trim().toLowerCase();
  return (
    !lower ||
    lower === 'you' ||
    lower === 'opponent' ||
    lower === 'white' ||
    lower === 'black' ||
    lower.startsWith('guest')
  );
}

async function tryFetchOfficialChessComPgn(sourceUrl, candidateUsernames, whiteName, blackName) {
  if (!sourceUrl || !/chess\.com\/(?:game\/(?:live|daily)\/\d+|play\/online)/i.test(sourceUrl)) {
    return null;
  }
  const gameIdMatch = sourceUrl.match(/\/game\/(?:live|daily)\/(\d+)/i);
  const targetId = gameIdMatch ? gameIdMatch[1] : null;
  const whiteLower = (whiteName || '').trim().toLowerCase();
  const blackLower = (blackName || '').trim().toLowerCase();

  for (const rawUser of candidateUsernames) {
    const user = (rawUser || '').trim().toLowerCase();
    if (!user || isPlaceholderName(user) || !/^[a-z0-9_-]{2,40}$/i.test(user)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const archivesRes = await fetch(
        `https://api.chess.com/pub/player/${encodeURIComponent(user)}/games/archives`,
        { signal: controller.signal },
      );
      if (!archivesRes.ok) continue;
      const archivesJson = await archivesRes.json();
      const archives = Array.isArray(archivesJson.archives) ? archivesJson.archives : [];
      if (archives.length === 0) continue;

      const latestRes = await fetch(archives[archives.length - 1], { signal: controller.signal });
      if (!latestRes.ok) continue;
      const latestJson = await latestRes.json();
      const list = Array.isArray(latestJson.games) ? latestJson.games : [];

      let found = targetId
        ? list.find((g) => typeof g.url === 'string' && g.url.endsWith(`/${targetId}`) && g.pgn)
        : null;

      if (!found && list.length > 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        found = [...list].reverse().find((g) => {
          if (!g.pgn || !g.end_time || nowSec - g.end_time > 900) return false;
          const gw = (g.white?.username || '').toLowerCase();
          const gb = (g.black?.username || '').toLowerCase();
          if (!isPlaceholderName(whiteLower) && !isPlaceholderName(blackLower)) {
            return gw === whiteLower && gb === blackLower;
          }
          return true;
        });
      }

      if (found) {
        return {
          pgn: found.pgn,
          white: found.white?.username,
          black: found.black?.username,
          whiteRating: found.white?.rating,
          blackRating: found.black?.rating,
          timeControl: found.time_control,
          url: found.url,
        };
      }
    } catch {
      // Fall back to DOM moves if Chess.com public API is slow or game is vs bot
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function recordGameToServer(payload) {
  const serverUrl = await getServerUrl();
  const candidates = [payload.white, payload.black].filter(Boolean);
  const official = await tryFetchOfficialChessComPgn(
    payload.sourceUrl,
    candidates,
    payload.white,
    payload.black,
  );

  const body = {
    pgn: official?.pgn || payload.pgn || undefined,
    moves: payload.moves,
    white: official?.white || payload.white || 'White',
    black: official?.black || payload.black || 'Black',
    whiteRating: official?.whiteRating ?? payload.whiteRating,
    blackRating: official?.blackRating ?? payload.blackRating,
    result: payload.result || '*',
    timeControl: official?.timeControl || payload.timeControl,
    playedAs: payload.playedAs === 'black' ? 'black' : 'white',
    source: 'chess.com',
    sourceUrl: official?.url || payload.sourceUrl,
    playedAt: payload.playedAt || new Date().toISOString(),
  };

  const res = await fetch(`${serverUrl}/api/games`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = await res.json();
  if (!res.ok || !data.game) {
    throw new Error(data.error || `Server responded ${res.status}`);
  }

  const analysisUrl = `${serverUrl}/?game=${encodeURIComponent(data.game.id)}`;
  const stored = await chrome.storage.local.get(['recentGames']);
  const prev = Array.isArray(stored.recentGames) ? stored.recentGames : [];
  const next = [
    { ...data.game, analysisUrl },
    ...prev.filter((g) => g.id !== data.game.id),
  ].slice(0, 10);

  await chrome.storage.local.set({ recentGames: next });

  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
    await chrome.action.setBadgeText({ text: '✓' });
    setTimeout(() => {
      void chrome.action.setBadgeText({ text: '' });
    }, 10000);
  } catch {
    // ignore badge errors
  }

  return { ok: true, game: data.game, analysisUrl };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'RECORD_GAME') {
    recordGameToServer(msg.payload)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to save game',
        }),
      );
    return true;
  }

  if (msg.type === 'GET_SERVER_URL') {
    getServerUrl().then((serverUrl) => sendResponse({ serverUrl }));
    return true;
  }

  return false;
});
