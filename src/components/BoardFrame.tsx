import type { ReactNode } from 'react';

interface BoardFrameProps {
  orientation: 'white' | 'black';
  children: ReactNode;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

export function BoardFrame({ orientation, children }: BoardFrameProps) {
  const ranks = orientation === 'white' ? RANKS : [...RANKS].reverse();
  const files = orientation === 'white' ? FILES : [...FILES].reverse();

  return (
    <div className="board-with-coords">
      <div className="coord-ranks" aria-hidden="true">
        {ranks.map((r) => (
          <span key={r}>{r}</span>
        ))}
      </div>

      <div className="board-frame-cell">{children}</div>

      <div className="coord-corner" aria-hidden="true" />

      <div className="coord-files" aria-hidden="true">
        {files.map((f) => (
          <span key={f}>{f}</span>
        ))}
      </div>
    </div>
  );
}
