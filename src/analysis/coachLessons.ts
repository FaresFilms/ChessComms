export interface CoachLesson {
  id: string;
  number: number;
  episode: number;
  title: string;
  sourceTitle: string;
  sourceUrl: string;
  principle: string;
  commonMistake: string;
}

export const SLOWRUN_SOURCES = [
  {
    id: 'ep1',
    episode: 1,
    title: 'Ep 1 — CHESS SLOWRUN EPISODE 1',
    url: 'https://youtu.be/ItzuPvGO2Lw',
  },
  {
    id: 'ep2',
    episode: 2,
    title: 'Ep 2 — INSANE CHECKMATE',
    url: 'https://youtu.be/wlnYU3-_QjU',
  },
  {
    id: 'ep3',
    episode: 3,
    title: 'Ep 3 — LOSING To 500 Elo',
    url: 'https://youtu.be/Gy1GOYMF-8c',
  },
  {
    id: 'ep4',
    episode: 4,
    title: 'Ep 4 — HOW TO GAIN ELO FAST',
    url: 'https://youtu.be/1B4fZ64d0F0',
  },
  {
    id: 'ep5',
    episode: 5,
    title: 'Ep 5 — THE BEST BEGINNER OPENING',
    url: 'https://youtu.be/V6Ya1B2aOYk',
  },
  {
    id: 'ep6',
    episode: 6,
    title: 'Ep 6 — CHESS IS EASY. JUST DO THIS.',
    url: 'https://youtu.be/rM-NcDAeLsw',
  },
  {
    id: 'ep7',
    episode: 7,
    title: 'Ep 7 — Chess. (Slowrun)',
    url: 'https://youtu.be/dm1AUToEW7I',
  },
  {
    id: 'ep8',
    episode: 8,
    title: 'Ep 8 — WHY IS EVERYONE DOING THIS GARBAGE',
    url: 'https://youtu.be/Es4aeJYBb_Q',
  },
  {
    id: 'ep9',
    episode: 9,
    title: 'Ep 9 — 600 ELO CHECKMATED ME',
    url: 'https://youtu.be/LzosA5I06SA',
  },
  {
    id: 'ep10',
    episode: 10,
    title: 'Ep 10 — GOOFY (Slowrun Episode 10)',
    url: 'https://youtu.be/l-eMAqzGK2k',
  },
] as const;

export const COACH_LESSONS: CoachLesson[] = [
  {
    id: 'control-center',
    number: 1,
    episode: 1,
    title: 'Control the Center First',
    sourceTitle: 'Slowrun Ep 1 — Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Claim central squares (e4, d4, e5, d5) early with pawns and minor pieces so your knights and bishops have active outposts and space.',
    commonMistake:
      'Pushing random flank pawns (a3/h3/h6) or neglecting the center while your opponent takes over the middle of the board.',
  },
  {
    id: 'minor-pieces-before-queen',
    number: 2,
    episode: 1,
    title: 'Develop Minor Pieces Before the Queen',
    sourceTitle: 'Slowrun Ep 1 — Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Bring knights and bishops to active squares before launching queen raids. Developed minor pieces control key squares and defend each other.',
    commonMistake:
      'Bringing the queen out on moves 2–4 for cheap attacks, only for her to get chased around with tempo while your minor pieces stay undeveloped.',
  },
  {
    id: 'scan-cct',
    number: 3,
    episode: 1,
    title: 'Scan Checks, Captures & Threats Every Move',
    sourceTitle: 'Slowrun Ep 1 — Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Before every move, scan all forcing moves—Checks, Captures, and Threats—for BOTH yourself and your opponent.',
    commonMistake:
      'Playing on autopilot without checking what your opponent’s last move just attacked or missing an immediate free capture.',
  },
  {
    id: 'patience-punish-blunders',
    number: 4,
    episode: 1,
    title: 'Patience & Punishing Hanging Material',
    sourceTitle: 'Slowrun Ep 1 — Episode 1',
    sourceUrl: 'https://youtu.be/ItzuPvGO2Lw',
    principle:
      'Keep your own pieces defended, stay patient, and wait for your opponent to leave a piece undefended—then capture hanging material cleanly.',
    commonMistake:
      'Forcing unsound attacks or failing to notice an enemy piece sitting completely undefended.',
  },
  {
    id: 'castle-early',
    number: 5,
    episode: 2,
    title: 'Castle Early — Never Leave Your King Stranded',
    sourceTitle: 'Slowrun Ep 2 — INSANE CHECKMATE',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Clear your minor pieces and castle within the first 8–10 moves to tuck your king behind pawns and connect your rooks.',
    commonMistake:
      'Leaving the king uncastled on e1/e8 while chasing pawns, inviting pins, checks, and sudden collapses down the e-file or d-file.',
  },
  {
    id: 'opening-fundamentals',
    number: 6,
    episode: 2,
    title: "Don't Reinvent the Wheel in the Opening",
    sourceTitle: 'Slowrun Ep 2 — INSANE CHECKMATE',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Stick to sound opening structure: pawns in the center, each minor piece developed once, king castled. Avoid weird unmotivated setups.',
    commonMistake:
      'Moving the same piece repeatedly in the opening or playing bizarre edge moves that ruin pawn structure and fall behind in development.',
  },
  {
    id: 'multi-purpose-forks',
    number: 7,
    episode: 2,
    title: 'Look for Multi-Purpose Moves, Pins & Double Attacks',
    sourceTitle: 'Slowrun Ep 2 — INSANE CHECKMATE',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Look for moves that attack two targets at once (forks, pins to the king/queen, skewers, or defending while attacking) so the opponent cannot save both.',
    commonMistake:
      'Tunnel-visioning on one threat and walking into a knight fork or pinning your own queen/piece on the same line as your king.',
  },
  {
    id: 'think-in-bunches',
    number: 8,
    episode: 2,
    title: 'Think in Move Bunches, Not Single Moves',
    sourceTitle: 'Slowrun Ep 2 — INSANE CHECKMATE',
    sourceUrl: 'https://youtu.be/wlnYU3-_QjU',
    principle:
      'Calculate captures and checks as a short 2-move sequence (your move → their reply → your reply → their reply) before touching a piece.',
    commonMistake:
      'Making a capture or check without noticing the opponent’s immediate recapture or counter-attack.',
  },
  {
    id: 'trade-when-up-material',
    number: 9,
    episode: 3,
    title: 'When Up Material, Use Your Pieces & Trade Down',
    sourceTitle: 'Slowrun Ep 3 — LOSING To 500 Elo',
    sourceUrl: 'https://youtu.be/Gy1GOYMF-8c',
    principle:
      'Once you are ahead in material, bring your remaining pieces out and trade equal pieces (especially queens/rooks) to kill your opponent’s counterplay.',
    commonMistake:
      'Playing passively or refusing clean equal trades when ahead, letting the opponent build a messy attack or trick you.',
  },
  {
    id: 'two-pieces-beat-rook-pawn',
    number: 10,
    episode: 3,
    title: 'Two Minor Pieces Beat a Rook and a Pawn',
    sourceTitle: 'Slowrun Ep 3 — LOSING To 500 Elo',
    sourceUrl: 'https://youtu.be/Gy1GOYMF-8c',
    principle:
      'Do not trade both a knight and a bishop (6 points of active pieces) just to win a rook and a pawn—two coordinated minor pieces dominate in the middlegame.',
    commonMistake:
      'Grabbing a rook + f7/f2 pawn by giving up both your bishop and knight early in the game.',
  },
  {
    id: 'queens-pawn-c-pawn',
    number: 11,
    episode: 4,
    title: 'Support Center Pawns & Don’t Block the c-Pawn in d4 Games',
    sourceTitle: 'Slowrun Ep 4 — HOW TO GAIN ELO FAST',
    sourceUrl: 'https://youtu.be/1B4fZ64d0F0',
    principle:
      'Put pawns in the center only where they are defended, and in Queen’s Pawn openings (d4/d5), keep your c-pawn free to support the center before putting a knight on c3/c6.',
    commonMistake:
      'Pushing an unsupported center pawn that gets captured for free, or blocking your c-pawn and cramping your own center.',
  },
  {
    id: 'open-center-against-uncastled-king',
    number: 12,
    episode: 5,
    title: 'Open the Center When You Are Castled and They Are Not',
    sourceTitle: 'Slowrun Ep 5 — THE BEST BEGINNER OPENING',
    sourceUrl: 'https://youtu.be/V6Ya1B2aOYk',
    principle:
      'Once your king is castled and your pieces are developed while the opponent’s king is still stuck in the center, strike with a central pawn break (like e5 or d5) to blast open files at their king.',
    commonMistake:
      'Waiting slowly on the wings while your opponent is uncastled, giving them free turns to castle and escape danger.',
  },
  {
    id: 'solid-opening-blueprint',
    number: 13,
    episode: 6,
    title: 'Follow a Simple, Repeatable Opening Blueprint',
    sourceTitle: 'Slowrun Ep 6 — CHESS IS EASY. JUST DO THIS.',
    sourceUrl: 'https://youtu.be/rM-NcDAeLsw',
    principle:
      'Use a simple, consistent setup (like striking the center, developing both knights and bishops, and castling) instead of guessing random moves—and stay principled even after queens are traded.',
    commonMistake:
      'Improvising random moves in the first 8 turns or thinking principles stop mattering once queens leave the board.',
  },
  {
    id: 'never-attack-with-queen-alone',
    number: 14,
    episode: 7,
    title: 'Never Attack With Just Your Queen — Bring Helpers',
    sourceTitle: 'Slowrun Ep 7 — Chess. (Slowrun)',
    sourceUrl: 'https://youtu.be/dm1AUToEW7I',
    principle:
      'A solo queen cannot checkmate a defended position; attacking with only the queen helps your opponent develop their pieces with tempo while chasing her away.',
    commonMistake:
      'Launching one-piece queen attacks while your knights, bishops, and rooks are still on the starting rank.',
  },
  {
    id: 'flank-breaks-against-center',
    number: 15,
    episode: 7,
    title: 'Challenge the Center Instead of Sitting Passively',
    sourceTitle: 'Slowrun Ep 7 — Chess. (Slowrun)',
    sourceUrl: 'https://youtu.be/dm1AUToEW7I',
    principle:
      'When nothing immediate is happening, improve your worst piece or prepare a supported pawn break (c4/c5, d4/d5, e4/e5, or f4/f5) to open lines for your rooks and bishops.',
    commonMistake:
      'Shuffling pieces back and forth passively with no pawn break while the opponent builds an overwhelming attack.',
  },
  {
    id: 'avoid-trapped-bishops-and-useless-checks',
    number: 16,
    episode: 8,
    title: 'Watch for Pawns Trapping Your Bishop & Skip Useless Checks',
    sourceTitle: 'Slowrun Ep 8 — WHY IS EVERYONE DOING THIS GARBAGE',
    sourceUrl: 'https://youtu.be/Es4aeJYBb_Q',
    principle:
      'Before putting a bishop deep on the rim/enemy camp, verify it has a retreat square against enemy pawn pushes—and only give a check if it wins material, forces a weakness, or improves your piece.',
    commonMistake:
      'Giving "spite checks" that just help the opponent block and develop, or getting a bishop trapped by a4/b4/a5/b5 pawn advances.',
  },
  {
    id: 'avoid-knight-fork-squares',
    number: 17,
    episode: 9,
    title: 'Beware Knight Fork Squares (Especially Against King & Rook)',
    sourceTitle: 'Slowrun Ep 9 — 600 ELO CHECKMATED ME',
    sourceUrl: 'https://youtu.be/LzosA5I06SA',
    principle:
      'Always check where enemy knights can jump next—rooks, queens, and kings placed on the same color square two steps apart are prime knight-fork targets.',
    commonMistake:
      'Moving a rook to chase a knight or leaving c7/f7/c2/f2 undefended and walking straight into a royal or rook fork.',
  },
  {
    id: 'capture-toward-center-and-pawn-color',
    number: 18,
    episode: 9,
    title: 'Capture Toward the Center & Coordinate Pawns With Your Bishop',
    sourceTitle: 'Slowrun Ep 9 — 600 ELO CHECKMATED ME',
    sourceUrl: 'https://youtu.be/LzosA5I06SA',
    principle:
      'Recapturing toward the center (such as with an f-pawn) often opens a file for your rook and controls central squares; when you lose one bishop, place pawns to cover that color complex.',
    commonMistake:
      'Weakening one color complex permanently after trading your bishop, or missing that capturing toward the middle activates your rook.',
  },
  {
    id: 'develop-with-tempo-knights-first',
    number: 19,
    episode: 10,
    title: 'Develop Knights First & Win Time With Tempo',
    sourceTitle: 'Slowrun Ep 10 — GOOFY (Slowrun Episode 10)',
    sourceUrl: 'https://youtu.be/l-eMAqzGK2k',
    principle:
      'Knights usually have one clear best square (f3/c3 or f6/c6), while bishops have several choices—develop knights first and look for developing moves that attack an enemy piece ("with tempo").',
    commonMistake:
      'Committing a bishop awkwardly before knights are out, or losing tempos by moving already-developed pieces unnecessarily.',
  },
  {
    id: 'king-getaway-luft',
    number: 20,
    episode: 10,
    title: 'Give Your Castled King a Getaway Square ("Luft")',
    sourceTitle: 'Slowrun Ep 10 — GOOFY (Slowrun Episode 10)',
    sourceUrl: 'https://youtu.be/l-eMAqzGK2k',
    principle:
      'Once rooks and queens are active on open files, create an escape square (like h3/g3 or h6/g6) for your castled king so you never get instantly back-rank checkmated.',
    commonMistake:
      'Keeping all three pawns glued on the 2nd/7th rank in the middlegame/endgame and getting checkmated on the back rank in 1 move.',
  },
];

export function formatLessonsForPrompt(): string {
  return COACH_LESSONS.map(
    (l) =>
      `[${l.id}] (Ep ${l.episode}) #${l.number} ${l.title}: ${l.principle} (Avoid: ${l.commonMistake})`,
  ).join('\n');
}

export function findLessonById(id: string | null | undefined): CoachLesson | null {
  if (!id) return null;
  const normalized = id.trim().toLowerCase();
  return COACH_LESSONS.find((l) => l.id === normalized) ?? null;
}
