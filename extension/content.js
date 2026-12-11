(() => {
  const sentGameKeys = new Set();
  let lastSnapshot = null;
  let pendingTimer = null;

  function cleanText(el) {
    return (el?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function detectPlayedAs() {
    const board = document.querySelector('wc-chess-board, chess-board, .board');
    if (!board) return 'white';
    return board.classList.contains('flipped') ? 'black' : 'white';
  }

  function extractPlayerFromContainer(container) {
    if (!container) return { name: null, rating: undefined };
    const nameEl = container.querySelector(
      '.user-username-component, [data-test-element="user-tagline-username"], .cc-user-username-component, .user-tagline-username',
    );
    const ratingEl = container.querySelector(
      '.user-tagline-rating, .cc-user-rating-component, [data-test-element="user-tagline-rating"]',
    );
    const name = cleanText(nameEl) || null;
    const rawRating = cleanText(ratingEl).replace(/[^\d]/g, '');
    const rating = rawRating ? Number(rawRating) : undefined;
    return {
      name,
      rating: Number.isFinite(rating) && rating > 0 ? rating : undefined,
    };
  }

  function extractPlayers(playedAs) {
    const topEl = document.querySelector(
      '#board-layout-player-top, .board-player-top, [data-cy="board-player-top"]',
    );
    const bottomEl = document.querySelector(
      '#board-layout-player-bottom, .board-player-bottom, [data-cy="board-player-bottom"]',
    );
    const top = extractPlayerFromContainer(topEl);
    const bottom = extractPlayerFromContainer(bottomEl);

    if (playedAs === 'black') {
      return {
        white: top.name || 'Opponent',
        black: bottom.name || 'You',
        whiteRating: top.rating,
        blackRating: bottom.rating,
      };
    }
    return {
      white: bottom.name || 'You',
      black: top.name || 'Opponent',
      whiteRating: bottom.rating,
      blackRating: top.rating,
    };
  }

  const UNICODE_FIGURINES = {
    '♔': 'K',
    '♚': 'K',
    '♕': 'Q',
    '♛': 'Q',
    '♖': 'R',
    '♜': 'R',
    '♗': 'B',
    '♝': 'B',
    '♘': 'N',
    '♞': 'N',
    '♙': '',
    '♟': '',
  };

  function extractSanFromNode(node) {
    const moveTarget =
      node.querySelector?.('.node-highlight-content, .move-text-component') || node;
    const clone = moveTarget.cloneNode(true);
    clone
      .querySelectorAll(
        '.move-time, .clock, .node-time, .time-text, .move-feedback-icon, time, [data-test-element*="time"], [class*="clock"], [class*="time"]',
      )
      .forEach((el) => el.remove());
    clone.querySelectorAll('[data-figurine]').forEach((fig) => {
      const piece = fig.getAttribute('data-figurine') || '';
      fig.replaceWith(document.createTextNode(piece));
    });
    let raw = (clone.textContent || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, '')
      .trim();
    for (const [sym, letter] of Object.entries(UNICODE_FIGURINES)) {
      if (raw.includes(sym)) {
        raw = raw.split(sym).join(letter);
      }
    }
    const cleaned = raw
      .replace(/^\d+\.{1,3}/, '')
      .replace(/^0-0-0/, 'O-O-O')
      .replace(/^0-0/, 'O-O')
      .replace(/[!?]+$/, '');
    if (
      !cleaned ||
      cleaned === '1-0' ||
      cleaned === '0-1' ||
      cleaned === '1/2-1/2' ||
      cleaned === '*'
    ) {
      return null;
    }
    const sanMatch = cleaned.match(
      /^(O-O-O|O-O|[KQRBN][a-h1-8]{0,2}x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?[+#]?)/,
    );
    return sanMatch ? sanMatch[1] : null;
  }

  function extractMoves() {
    const listRoot = document.querySelector(
      'wc-simple-move-list, wc-move-list, .move-list, [data-cy="move-list"]',
    );
    if (!listRoot) return [];
    const searchRoot = listRoot.shadowRoot || listRoot;

    const plyNodes = Array.from(searchRoot.querySelectorAll('[data-ply]'));
    if (plyNodes.length > 0) {
      const byPly = new Map();
      for (const node of plyNodes) {
        const ply = Number(node.getAttribute('data-ply'));
        const san = extractSanFromNode(node);
        if (Number.isFinite(ply) && ply > 0 && san) {
          byPly.set(ply, san);
        }
      }
      if (byPly.size > 0) {
        return Array.from(byPly.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, san]) => san);
      }
    }

    const fallbackNodes = Array.from(
      searchRoot.querySelectorAll('.main-line-ply, .node, [data-node], .move-text-component'),
    );
    const moves = [];
    for (const node of fallbackNodes) {
      const san = extractSanFromNode(node);
      if (san) moves.push(san);
    }
    return moves;
  }

  function detectResult(playedAs) {
    const modal = document.querySelector(
      '.game-over-modal-content, [data-cy="game-over-modal"], .game-over-header-component',
    );
    const resultRow = document.querySelector(
      '.game-result, .result-row, .game-over-message-component',
    );
    const combinedText = `${cleanText(modal)} ${cleanText(resultRow)}`.toLowerCase();

    if (!modal && !combinedText) return null;

    if (/\b1\s*-\s*0\b/.test(combinedText) || combinedText.includes('white won')) {
      return '1-0';
    }
    if (/\b0\s*-\s*1\b/.test(combinedText) || combinedText.includes('black won')) {
      return '0-1';
    }
    if (
      combinedText.includes('1/2') ||
      combinedText.includes('draw') ||
      combinedText.includes('stalemate') ||
      combinedText.includes('repetition') ||
      combinedText.includes('insufficient')
    ) {
      return '1/2-1/2';
    }
    if (combinedText.includes('you won')) {
      return playedAs === 'white' ? '1-0' : '0-1';
    }
    if (combinedText.includes('you lost') || combinedText.includes('bot won')) {
      return playedAs === 'white' ? '0-1' : '1-0';
    }
    if (modal) {
      return '*';
    }
    return null;
  }

  function buildSnapshot() {
    const playedAs = detectPlayedAs();
    const moves = extractMoves();
    const players = extractPlayers(playedAs);
    const result = detectResult(playedAs);
    return {
      ...players,
      playedAs,
      moves,
      result,
      sourceUrl: window.location.href.split('?')[0],
      playedAt: new Date().toISOString(),
    };
  }

  function showToast(title, subtitle, analysisUrl, isError) {
    const existing = document.getElementById('chesscomms-recorder-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'chesscomms-recorder-toast';
    Object.assign(toast.style, {
      position: 'fixed',
      bottom: '20px',
      right: '20px',
      zIndex: '2147483647',
      background: '#1c1b19',
      color: '#f3f1ee',
      border: `1px solid ${isError ? 'rgba(239,68,68,0.65)' : 'rgba(129,182,76,0.75)'}`,
      borderRadius: '12px',
      padding: '12px 15px',
      boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      maxWidth: '360px',
    });

    const textWrap = document.createElement('div');
    const titleEl = document.createElement('div');
    titleEl.textContent = title;
    Object.assign(titleEl.style, {
      fontSize: '13px',
      fontWeight: '700',
      color: isError ? '#fca5a5' : '#b7e18a',
    });
    const subEl = document.createElement('div');
    subEl.textContent = subtitle;
    Object.assign(subEl.style, { fontSize: '12px', color: '#a8a49e', marginTop: '2px' });
    textWrap.appendChild(titleEl);
    textWrap.appendChild(subEl);
    toast.appendChild(textWrap);

    if (analysisUrl) {
      const link = document.createElement('a');
      link.href = analysisUrl;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = 'Open Analysis →';
      Object.assign(link.style, {
        background: '#81b64c',
        color: '#11160c',
        padding: '6px 10px',
        borderRadius: '7px',
        fontSize: '12px',
        fontWeight: '700',
        textDecoration: 'none',
        whiteSpace: 'nowrap',
      });
      toast.appendChild(link);
    }

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    Object.assign(closeBtn.style, {
      background: 'transparent',
      border: 'none',
      color: '#a8a49e',
      fontSize: '16px',
      cursor: 'pointer',
      padding: '0 2px',
    });
    closeBtn.onclick = () => toast.remove();
    toast.appendChild(closeBtn);

    document.body.appendChild(toast);
    setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, 15000);
  }

  function getGameKey(snap) {
    return `${snap.sourceUrl}|${snap.moves.slice(0, 12).join(' ')}|${snap.moves.length}`;
  }

  function sendSnapshot(snap, forceManual) {
    if (!snap || snap.moves.length < 4) {
      if (forceManual) {
        showToast(
          'No game moves found yet',
          'Play at least 2 full moves before capturing.',
          null,
          true,
        );
      }
      return;
    }

    const key = getGameKey(snap);
    if (!forceManual && sentGameKeys.has(key)) return;
    sentGameKeys.add(key);

    chrome.runtime.sendMessage({ type: 'RECORD_GAME', payload: snap }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        sentGameKeys.delete(key);
        showToast(
          'Could not save game',
          res?.error || chrome.runtime.lastError?.message || 'Check ChessComms server URL.',
          null,
          true,
        );
        return;
      }
      showToast(
        '✓ Game saved to ChessComms',
        `${snap.white} vs ${snap.black} (${snap.moves.length} plies)`,
        res.analysisUrl,
        false,
      );
    });
  }

  function checkState() {
    const snap = buildSnapshot();
    if (snap.moves.length >= 4) {
      lastSnapshot = snap;
    }

    if (snap.result && snap.moves.length >= 4) {
      const key = getGameKey(snap);
      if (!sentGameKeys.has(key) && !pendingTimer) {
        pendingTimer = setTimeout(() => {
          pendingTimer = null;
          const finalSnap = buildSnapshot();
          const chosen = finalSnap.moves.length >= 4 ? finalSnap : lastSnapshot;
          sendSnapshot(chosen, false);
        }, 2000);
      }
    }
  }

  const observer = new MutationObserver(() => {
    checkState();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setInterval(checkState, 2000);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'CAPTURE_NOW') {
      const snap = buildSnapshot();
      const chosen = snap.moves.length >= 4 ? snap : lastSnapshot;
      if (!chosen || chosen.moves.length < 4) {
        sendResponse({ ok: false, error: 'No finished or active game moves found on this page.' });
        return false;
      }
      sendSnapshot(chosen, true);
      sendResponse({ ok: true });
    }
    return false;
  });
})();
