const DEFAULT_SERVER_URL = 'https://chesscomms-6uv5k.ondigitalocean.app';

const statusDot = document.getElementById('status-dot');
const openSiteLink = document.getElementById('open-site-link');
const grantPermsBtn = document.getElementById('grant-perms-btn');
const captureBtn = document.getElementById('capture-btn');
const captureMsg = document.getElementById('capture-msg');
const recentList = document.getElementById('recent-list');
const serverInput = document.getElementById('server-url-input');
const saveUrlBtn = document.getElementById('save-url-btn');

function showMsg(text, isError = false) {
  captureMsg.textContent = text;
  captureMsg.className = `capture-msg ${isError ? 'error' : ''}`;
}

async function loadState() {
  const stored = await chrome.storage.local.get(['serverUrl', 'recentGames']);
  const serverUrl =
    typeof stored.serverUrl === 'string' && stored.serverUrl.trim()
      ? stored.serverUrl.trim().replace(/\/+$/, '')
      : DEFAULT_SERVER_URL;

  serverInput.value = serverUrl;
  openSiteLink.href = `${serverUrl}/?tab=analyze`;

  // In Firefox MV3, host permissions may need a one-time user click to grant
  try {
    const requiredOrigins = ['https://www.chess.com/*', `${serverUrl}/*`];
    const hasPerms = await chrome.permissions.contains({ origins: requiredOrigins });
    if (!hasPerms) {
      grantPermsBtn.classList.remove('hidden');
    } else {
      grantPermsBtn.classList.add('hidden');
    }
  } catch {
    grantPermsBtn.classList.add('hidden');
  }

  // Ping server & sync recent games
  let games = Array.isArray(stored.recentGames) ? stored.recentGames : [];
  try {
    const res = await fetch(`${serverUrl}/api/games`, { cache: 'no-store' });
    if (res.ok) {
      statusDot.classList.add('online');
      const data = await res.json();
      if (Array.isArray(data.games)) {
        games = data.games.slice(0, 10).map((g) => ({
          ...g,
          analysisUrl: `${serverUrl}/?game=${encodeURIComponent(g.id)}`,
        }));
      }
    }
  } catch {
    statusDot.classList.remove('online');
  }

  renderRecent(games, serverUrl);
}

function renderRecent(games, serverUrl) {
  recentList.innerHTML = '';
  if (!games || games.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = 'No games recorded yet. Finish a game on Chess.com or click Capture above.';
    recentList.appendChild(empty);
    return;
  }

  for (const g of games) {
    const item = document.createElement('div');
    item.className = 'recent-item';

    const info = document.createElement('div');
    info.className = 'recent-info';

    const players = document.createElement('div');
    players.className = 'recent-players';
    players.textContent = `${g.white} vs ${g.black}`;

    const meta = document.createElement('div');
    meta.className = 'recent-meta';
    meta.textContent = `${g.result || '*'} • Played ${g.playedAs || 'white'} • ${g.moveCount || '?'}m`;

    info.appendChild(players);
    info.appendChild(meta);

    const link = document.createElement('a');
    link.className = 'analyze-link';
    link.href = g.analysisUrl || `${serverUrl}/?game=${encodeURIComponent(g.id)}`;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = 'Analyze →';

    item.appendChild(info);
    item.appendChild(link);
    recentList.appendChild(item);
  }
}

grantPermsBtn.addEventListener('click', async () => {
  const serverUrl = serverInput.value.trim().replace(/\/+$/, '') || DEFAULT_SERVER_URL;
  try {
    const granted = await chrome.permissions.request({
      origins: [
        'https://www.chess.com/*',
        'https://api.chess.com/*',
        `${serverUrl}/*`,
      ],
    });
    if (granted) {
      grantPermsBtn.classList.add('hidden');
      showMsg('Permissions enabled! Reload any open Chess.com tab once.');
      void loadState();
    } else {
      showMsg('Permission prompt was dismissed.', true);
    }
  } catch (err) {
    showMsg(err instanceof Error ? err.message : 'Could not request permissions.', true);
  }
});

captureBtn.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.includes('chess.com')) {
    showMsg('Open a Chess.com game tab first.', true);
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: 'CAPTURE_NOW' }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      showMsg(res?.error || 'Could not capture game from this tab.', true);
      return;
    }
    showMsg('Saving game to ChessComms...');
    setTimeout(() => void loadState(), 1200);
  });
});

saveUrlBtn.addEventListener('click', async () => {
  const clean = serverInput.value.trim().replace(/\/+$/, '') || DEFAULT_SERVER_URL;
  await chrome.storage.local.set({ serverUrl: clean });
  showMsg('Server URL saved.');
  void loadState();
});

void loadState();
