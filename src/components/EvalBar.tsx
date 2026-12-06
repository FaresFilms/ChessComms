import { evalToWhiteWinPct, formatEval } from '../analysis/classify';
import type { EvalScore } from '../types';

interface EvalBarProps {
  evalScore?: EvalScore;
  orientation: 'white' | 'black';
}

export function EvalBar({ evalScore, orientation }: EvalBarProps) {
  const score: EvalScore = evalScore ?? { type: 'cp', value: 0 };
  const rawWinPct = evalToWhiteWinPct(score);

  // Keep a small visible sliver for non-mate positions so the bar stays legible
  const whitePct =
    score.type === 'mate'
      ? rawWinPct
      : Math.max(4, Math.min(96, rawWinPct));

  const label = formatEval(evalScore);
  const whiteWinning = whitePct >= 50;

  // When oriented as White, White's fill sits at the bottom.
  // When oriented as Black, White's fill sits at the top.
  const whiteAtBottom = orientation === 'white';

  return (
    <div
      className="eval-bar"
      aria-label={`Evaluation ${label}`}
      title={`Evaluation: ${label}`}
    >
      <div
        className={`eval-bar-fill ${whiteAtBottom ? 'from-bottom' : 'from-top'}`}
        style={{ height: `${whitePct}%` }}
      />
      <span
        className={`eval-bar-label ${
          whiteWinning
            ? whiteAtBottom
              ? 'label-bottom label-on-white'
              : 'label-top label-on-white'
            : whiteAtBottom
              ? 'label-top label-on-black'
              : 'label-bottom label-on-black'
        }`}
      >
        {label}
      </span>
    </div>
  );
}
