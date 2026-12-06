import { useRef } from 'react';
import { evalToWhiteWinPct, RATING_META } from '../analysis/classify';
import type { MoveClassification, PlyRecord, PositionAnalysis } from '../types';

interface EvalGraphProps {
  plies: PlyRecord[];
  analyses: Record<number, PositionAnalysis>;
  classifications: Record<number, MoveClassification>;
  viewPly: number;
  onSelectPly: (ply: number) => void;
}

const WIDTH = 640;
const HEIGHT = 112;

export function EvalGraph({
  plies,
  analyses,
  classifications,
  viewPly,
  onSelectPly,
}: EvalGraphProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  const count = plies.length;
  if (count === 0) {
    return (
      <div className="eval-graph-card empty-graph">
        <span>Evaluation graph will appear once moves load</span>
      </div>
    );
  }

  const maxIndex = Math.max(1, count - 1);
  const points = plies.map((p, idx) => {
    const analysis = analyses[p.ply];
    const pct = analysis ? evalToWhiteWinPct(analysis.eval) : 50;
    const x = count === 1 ? WIDTH / 2 : (idx / maxIndex) * WIDTH;
    const y = HEIGHT - (pct / 100) * HEIGHT;
    return { ply: p.ply, x, y, hasAnalysis: Boolean(analysis) };
  });

  const linePath = points
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    points.length > 0
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${HEIGHT} L ${points[0].x.toFixed(1)} ${HEIGHT} Z`
      : '';

  const cursorPoint = points[Math.min(viewPly, points.length - 1)];

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || count <= 1) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetPly = Math.round(relX * (count - 1));
    onSelectPly(targetPly);
  };

  return (
    <div className="eval-graph-card" title="Click anywhere to jump to a move">
      <div className="eval-graph-header">
        <span className="eval-graph-title">Advantage Graph</span>
        <span className="eval-graph-hint">Click any point to inspect</span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="eval-graph-svg"
        onClick={handleClick}
      >
        <rect x={0} y={0} width={WIDTH} height={HEIGHT} fill="#211f1c" />
        {/* 50% equal baseline */}
        <line
          x1={0}
          y1={HEIGHT / 2}
          x2={WIDTH}
          y2={HEIGHT / 2}
          stroke="#4b4742"
          strokeDasharray="4 4"
          strokeWidth={1}
        />

        {/* White advantage fill under curve */}
        {areaPath && <path d={areaPath} fill="rgba(226, 232, 240, 0.22)" />}

        {/* Main eval curve */}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#e2e8f0"
            strokeWidth={2}
            strokeLinejoin="round"
          />
        )}

        {/* Highlight notable inaccuracies / mistakes / blunders */}
        {points.map((pt) => {
          const cls = classifications[pt.ply];
          if (
            !cls ||
            (cls.rating !== 'inaccuracy' &&
              cls.rating !== 'mistake' &&
              cls.rating !== 'blunder')
          ) {
            return null;
          }
          const color = RATING_META[cls.rating].color;
          return (
            <circle
              key={pt.ply}
              cx={pt.x}
              cy={pt.y}
              r={3.8}
              fill={color}
              stroke="#0f1117"
              strokeWidth={1.2}
            />
          );
        })}

        {/* Current viewed move cursor */}
        {cursorPoint && (
          <>
            <line
              x1={cursorPoint.x}
              y1={0}
              x2={cursorPoint.x}
              y2={HEIGHT}
              stroke="#38bdf8"
              strokeWidth={1.8}
            />
            <circle
              cx={cursorPoint.x}
              cy={cursorPoint.y}
              r={4.5}
              fill="#38bdf8"
              stroke="#0f1117"
              strokeWidth={1.5}
            />
          </>
        )}
      </svg>
    </div>
  );
}
