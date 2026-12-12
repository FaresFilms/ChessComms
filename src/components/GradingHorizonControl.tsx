import { Compass } from 'lucide-react';
import {
  describeLookaheadHorizon,
  MAX_LOOKAHEAD_MOVES,
  MIN_LOOKAHEAD_MOVES,
  type GradingSettings,
} from '../analysis/gradingSettings';

interface GradingHorizonControlProps {
  settings: GradingSettings;
  onChange: (next: GradingSettings) => void;
  compact?: boolean;
}

export function GradingHorizonControl({
  settings,
  onChange,
  compact = false,
}: GradingHorizonControlProps) {
  return (
    <div className={`grading-horizon-box ${compact ? 'grading-horizon-compact' : ''}`}>
      <div className="grading-horizon-top">
        <span className="grading-horizon-label">
          <Compass size={14} />
          <span>
            Grading:{' '}
            <strong>
              {settings.beginnerMode
                ? `Beginner (${settings.lookaheadMoves} ${settings.lookaheadMoves === 1 ? 'move' : 'moves'} ahead)`
                : 'Full Engine (d18)'}
            </strong>
          </span>
        </span>

        <div className="practice-side-toggle">
          <button
            type="button"
            className={`side-chip ${settings.beginnerMode ? 'side-active' : ''}`}
            onClick={() => onChange({ ...settings, beginnerMode: true })}
            title="Only grade moves on tactics and threats within a human lookahead window"
          >
            Beginner
          </button>
          <button
            type="button"
            className={`side-chip ${!settings.beginnerMode ? 'side-active' : ''}`}
            onClick={() => onChange({ ...settings, beginnerMode: false })}
            title="Grade moves using full 18-ply Stockfish search"
          >
            Full d18
          </button>
        </div>
      </div>

      {settings.beginnerMode && (
        <div className="grading-slider-wrap">
          <div className="grading-slider-row">
            <span className="grading-bound-label">1m</span>
            <input
              type="range"
              min={MIN_LOOKAHEAD_MOVES}
              max={MAX_LOOKAHEAD_MOVES}
              step={1}
              value={settings.lookaheadMoves}
              onChange={(e) =>
                onChange({
                  ...settings,
                  lookaheadMoves: Number(e.target.value),
                })
              }
              className="elo-slider grading-slider"
              aria-label="Moves ahead lookahead horizon"
            />
            <span className="grading-bound-label">{MAX_LOOKAHEAD_MOVES}m</span>
          </div>
          {!compact && (
            <div className="grading-horizon-desc">
              {describeLookaheadHorizon(settings)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
