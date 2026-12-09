# ChessComms — Chess.com Game Recorder Extension (Firefox & Chrome)

Automatically records your finished Chess.com games (live, rapid, blitz, bullet, daily, and bot games) and sends them straight to **ChessComms** for full Stockfish + DeepSeek AI analysis.

---

## Install on Firefox

### Quickest Way (Temporary Add-on — works immediately)
1. Open **`about:debugging#/runtime/this-firefox`** in Firefox.
2. Click **Load Temporary Add-on...**
3. Select `extension/manifest.json` (or `extension/chesscomms-firefox.xpi`).
4. Click the ChessComms puzzle/extension icon in Firefox's toolbar — if it shows **"Enable Chess.com & ChessComms Access"**, click it once to grant site permissions.

### Permanent Install (survives Firefox restarts)
Firefox requires add-ons loaded permanently in standard Firefox to be signed by Mozilla (takes ~2 minutes for free):
1. Go to [addons.mozilla.org/developers](https://addons.mozilla.org/developers/addon/submit/distribution) (free Mozilla account).
2. Choose **On your own** (unlisted / self-distributed) and upload `extension/chesscomms-firefox.xpi`.
3. Mozilla auto-signs it within ~2 minutes and lets you download the signed `.xpi` — drag & drop that signed `.xpi` into Firefox (or open it with `Ctrl+O`) and it stays installed permanently!
*(Alternatively, if you use **Firefox Developer Edition** or **Nightly**, set `xpinstall.signatures.required` to `false` in `about:config` and install `extension/chesscomms-firefox.xpi` directly via `about:addons` → Gear icon → **Install Add-on From File...**.)*

---

## Install on Chrome / Edge / Brave
1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this `extension/` folder.

---

## How to Use
1. Play any game on `chess.com` as usual.
2. When the game finishes, a toast appears in the bottom-right corner:
   **`✓ Game saved to ChessComms`** with a one-click **`Open Analysis →`** button.
3. Or open **ChessComms → Analyze Games** anytime to inspect all your recorded games with Stockfish + DeepSeek AI!
