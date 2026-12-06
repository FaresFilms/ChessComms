import type { PlayerInfo } from '../types';

interface PlayerBarProps {
  color: 'white' | 'black';
  player: PlayerInfo;
  clockSec?: number;
  isTurn: boolean;
  isWinner: boolean;
}

function formatClock(seconds?: number): string {
  if (seconds === undefined || Number.isNaN(seconds)) return '--:--';
  const clamped = Math.max(0, seconds);
  if (clamped < 20) {
    return `${clamped.toFixed(1)}`;
  }
  const totalSec = Math.floor(clamped);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PlayerBar({
  color,
  player,
  clockSec,
  isTurn,
  isWinner,
}: PlayerBarProps) {
  const lowTime = clockSec !== undefined && clockSec < 20;

  return (
    <div className={`player-bar ${isTurn ? 'player-active' : ''}`}>
      <div className="player-identity">
        <span className={`color-pip ${color === 'white' ? 'pip-white' : 'pip-black'}`} />
        {player.title && <span className="player-title">{player.title}</span>}
        <span className="player-name">{player.name}</span>
        {player.rating !== undefined && (
          <span className="player-rating">({player.rating})</span>
        )}
        {player.ratingDiff !== undefined && player.ratingDiff !== 0 && (
          <span
            className={`player-diff ${player.ratingDiff > 0 ? 'diff-pos' : 'diff-neg'}`}
          >
            {player.ratingDiff > 0 ? `+${player.ratingDiff}` : player.ratingDiff}
          </span>
        )}
        {isWinner && <span className="winner-pill">Winner</span>}
      </div>

      <div
        className={`player-clock ${isTurn ? 'clock-active' : ''} ${
          lowTime && isTurn ? 'clock-low' : ''
        }`}
      >
        {formatClock(clockSec)}
      </div>
    </div>
  );
}
