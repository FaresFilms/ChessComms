export interface CoachLesson {
  id: string;
  number: number;
  title: string;
  sourceTitle: string;
  sourceUrl: string;
  principle: string;
  commonMistake: string;
}

export const SLOWRUN_SOURCES = [
  {
    id: 'ep1',
    title: 'GothamChess — Chess Slowrun Episode 1',
    url: 'https://youtu.be/ItzuPvGO2Lw',
  },
  {
    id: 'insane-mate',
    title: 'GothamChess — INSANE CHECKMATE (Chess Slowrun)',
    url: 'https://youtu.be/wlnYU3-_QjU',
  },
] as const;

export const COACH_LESSONS: CoachLesson[] = [
  {
    id: 'control-center',
    number: 1,
    title: 'Control the Center First',
    sourceTitle: 'Chess Slowrun Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Claim central squares (e4, d4, e5, d5) early with pawns and pieces so your knights and bishops have active outposts and space.',
    commonMistake:
      'Pushing random flank pawns (a3/h3/h6) or neglecting central tension while the opponent takes over the board.',
  },
  {
    id: 'minor-pieces-before-queen',
    number: 2,
    title: 'Develop Minor Pieces Before the Queen',
    sourceTitle: 'Chess Slowrun Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Bring knights and bishops into active squares before launching early queen raids. Developed minor pieces control the board and protect each other.',
    commonMistake:
      'Bringing the queen out on move 2–4 for cheap attacks, only for it to get chased around with tempo while your minor pieces sleep on the back rank.',
  },
  {
    id: 'castle-early',
    number: 3,
    title: 'Castle Early — Never Leave Your King Stranded',
    sourceTitle: 'INSANE CHECKMATE (Chess Slowrun)',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Clear your minor pieces and castle promptly to tuck your king behind pawns and connect your rooks.',
    commonMistake:
      'Leaving the king uncastled in the center while chasing pawns or pushing flank attacks, inviting pins, checks, and sudden collapses down the e-file or d-file.',
  },
  {
    id: 'scan-cct',
    number: 4,
    title: 'Scan Checks, Captures & Threats Every Move',
    sourceTitle: 'Chess Slowrun Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Before playing a move, check forcing moves (checks, captures, and threats) for BOTH yourself and your opponent.',
    commonMistake:
      'Playing on autopilot without checking what your opponent threatens next or missing an immediate tactical shot.',
  },
  {
    id: 'patience-punish-blunders',
    number: 5,
    title: 'Patience & Punishing Hanging Material',
    sourceTitle: 'Chess Slowrun Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Stay calm, keep your pieces defended, and wait for opponents to hang pieces or weaken squares—then punish undefended targets ruthlessly.',
    commonMistake:
      'Forcing unsound sacrifices or overlooking free, undefended enemy pieces.',
  },
  {
    id: 'opening-fundamentals',
    number: 6,
    title: "Don't Reinvent the Wheel in the Opening",
    sourceTitle: 'INSANE CHECKMATE (Chess Slowrun)',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Follow sound opening structure: pawns in the center, knights/bishops out once, king castled. Avoid weird, unmotivated setups.',
    commonMistake:
      'Moving the same piece multiple times in the opening or playing bizarre edge moves that ruin pawn structure and lose development.',
  },
  {
    id: 'multi-purpose-forks',
    number: 7,
    title: 'Look for Multi-Purpose Moves & Double Attacks',
    sourceTitle: 'INSANE CHECKMATE (Chess Slowrun)',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'The strongest tactical moves attack two targets at once (forks, pins, skewers, or defending while attacking) so the opponent cannot answer both.',
    commonMistake:
      'Tunnel-visioning on one threat and walking into a knight fork or double attack that wins material.',
  },
  {
    id: 'think-in-bunches',
    number: 8,
    title: 'Think in Move Bunches, Not Single Moves',
    sourceTitle: 'INSANE CHECKMATE (Chess Slowrun)',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Calculate exchanges and recaptures 2–4 plies ahead as a whole sequence rather than stopping after your first move.',
    commonMistake:
      'Making a capture or check without calculating the opponent’s recapture or intermediate reply.',
  },
  {
    id: 'opposite-side-castling',
    number: 9,
    title: 'Opposite-Side Castling Means an Attacking Race',
    sourceTitle: 'INSANE CHECKMATE (Chess Slowrun)',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'When kings are castled on opposite flanks, rip open lines toward the enemy king with pawns and piece trades against their defenders.',
    commonMistake:
      'Playing slow defensive moves in opposite-side castling while the opponent opens files and lines directly onto your king.',
  },
  {
    id: 'convert-advantage',
    number: 10,
    title: 'Convert a Material Advantage Cleanly',
    sourceTitle: 'Chess Slowrun Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'When ahead in material, trade pieces (especially queens), keep your king safe, activate rooks, and deny counterplay.',
    commonMistake:
      'Getting careless when winning—leaving pieces undefended or allowing unnecessary complications that let the opponent back in.',
  },
];

export function formatLessonsForPrompt(): string {
  return COACH_LESSONS.map(
    (l) => `- [${l.id}] Lesson ${l.number}: ${l.title} — ${l.principle}`,
  ).join('\n');
}

export function findLessonById(id: string | null | undefined): CoachLesson | null {
  if (!id) return null;
  const normalized = id.trim().toLowerCase();
  return COACH_LESSONS.find((l) => l.id === normalized) ?? null;
}
