import { RATING_META } from '../analysis/classify';
import type { MoveClassification, MoveRating, PlyRecord } from '../types';

interface AccuracyPanelProps {
  plies: PlyRecord[];
  classifications: Record<number, MoveClassification>;
  whiteName: string;
  blackName: string;
}

const COUNT_RATINGS: MoveRating[] = ['best', 'inaccuracy', 'mistake', 'blunder'];

export function AccuracyPanel({
  plies,
  classifications,
  whiteName,
  blackName,
}: AccuracyPanelProps) {
  let whiteSum = 0;
  let whiteCount = 0;
  let blackSum = 0;
  let blackCount = 0;

  const whiteBadges: Record<MoveRating, number> = {
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };
  const blackBadges: Record<MoveRating, number> = {
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };

  for (let i = 1; i < plies.length; i++) {
    const cls = classifications[plies[i].ply];
    if (!cls) continue;
    const isWhiteMove = i % 2 === 1;
    if (isWhiteMove) {
      whiteSum += cls.accuracy;
      whiteCount += 1;
      whiteBadges[cls.rating] += 1;
    } else {
      blackSum += cls.accuracy;
      blackCount += 1;
      blackBadges[cls.rating] += 1;
    }
  }

  const whiteAcc = whiteCount > 0 ? whiteSum / whiteCount : null;
  const blackAcc = blackCount > 0 ? blackSum / blackCount : null;

  const renderPlayerSummary = (
    label: string,
    acc: number | null,
    counts: Record<MoveRating, number>,
    isWhite: boolean,
  ) => (
    <div className="acc-side">
      <div className="acc-top">
        <span className="acc-player">
          <span className={`color-pip ${isWhite ? 'pip-white' : 'pip-black'}`} />
          <span className="acc-name">{label}</span>
        </span>
        <span className="acc-value">{acc !== null ? `${acc.toFixed(1)}%` : '--'}</span>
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

  return (
    <div className="accuracy-card">
      <div className="accuracy-title">Player Accuracy</div>
      <div className="accuracy-grid">
        {renderPlayerSummary(whiteName, whiteAcc, whiteBadges, true)}
        {renderPlayerSummary(blackName, blackAcc, blackBadges, false)}
      </div>
    </div>
  );
}
