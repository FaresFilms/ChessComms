import { RATING_META } from '../analysis/classify';
import {
  computePlayerGameGrade,
  getEloTierColor,
  type PlayerGameGrade,
} from '../analysis/eloEstimate';
import type { MoveClassification, MoveRating, PlyRecord } from '../types';

interface AccuracyPanelProps {
  plies: PlyRecord[];
  classifications: Record<number, MoveClassification>;
  whiteName: string;
  blackName: string;
  highlightSide?: 'white' | 'black';
  targetDepthPlies?: number;
}

const COUNT_RATINGS: MoveRating[] = ['best', 'inaccuracy', 'mistake', 'blunder'];

export function AccuracyPanel({
  plies,
  classifications,
  whiteName,
  blackName,
  highlightSide,
  targetDepthPlies = 18,
}: AccuracyPanelProps) {
  const whiteGrade = computePlayerGameGrade({
    plies,
    classifications,
    side: 'white',
    targetDepthPlies,
  });
  const blackGrade = computePlayerGameGrade({
    plies,
    classifications,
    side: 'black',
    targetDepthPlies,
  });

  const renderPlayerSummary = (
    label: string,
    grade: PlayerGameGrade | null,
    isWhite: boolean,
  ) => {
    const side: 'white' | 'black' = isWhite ? 'white' : 'black';
    const isHighlighted = highlightSide === side;
    const acc = grade?.accuracy ?? null;
    const counts: Record<MoveRating, number> = grade?.counts ?? {
      best: 0,
      excellent: 0,
      good: 0,
      inaccuracy: 0,
      mistake: 0,
      blunder: 0,
    };

    return (
      <div className={`acc-side ${isHighlighted ? 'acc-side-highlight' : ''}`}>
        <div className="acc-top">
          <span className="acc-player">
            <span className={`color-pip ${isWhite ? 'pip-white' : 'pip-black'}`} />
            <span className="acc-name" title={label}>
              {label}
            </span>
          </span>
          <span className="acc-value">{acc !== null ? `${acc.toFixed(1)}%` : '--'}</span>
        </div>

        <div className="acc-elo-row">
          {grade && grade.moveCount >= 2 ? (
            <>
              <span
                className="acc-elo-badge"
                style={{
                  color: getEloTierColor(grade.elo),
                  borderColor: `${getEloTierColor(grade.elo)}55`,
                }}
              >
                ~{grade.elo} Elo
              </span>
              <span className="acc-elo-tier">{grade.tier} play</span>
            </>
          ) : (
            <span className="acc-elo-tier">Play 2+ moves for Elo grade</span>
          )}
        </div>

        <div className="acc-bar-track">
          <div
            className={`acc-bar-fill ${isWhite ? 'acc-fill-white' : 'acc-fill-black'}`}
            style={{ width: `${acc ?? 0}%` }}
          />
        </div>

        <div className="acc-counts">
          {COUNT_RATINGS.map((r) => {
            const meta = RATING_META[r];
            return (
              <span
                key={r}
                className="acc-count-chip"
                title={meta.label}
                style={{ color: meta.color }}
              >
                {meta.symbol} {counts[r]}
              </span>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="accuracy-card">
      <div className="accuracy-title-row">
        <span className="accuracy-title">Game Performance &amp; Elo Grade</span>
        <span className="accuracy-depth-tag">
          {targetDepthPlies < 18 ? `${Math.round(targetDepthPlies / 2)}m horizon` : 'Full d18'}
        </span>
      </div>
      <div className="accuracy-grid">
        {renderPlayerSummary(whiteName, whiteGrade, true)}
        {renderPlayerSummary(blackName, blackGrade, false)}
      </div>
    </div>
  );
}
