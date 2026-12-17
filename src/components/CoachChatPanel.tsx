import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AI_MODEL_LABELS,
  askCoachChat,
  type AiCoachModel,
  type CoachChatTurn,
} from '../analysis/aiCommentary';
import { uciMoveToSan, uciPvToSan } from '../analysis/chessHelpers';
import { formatEval } from '../analysis/classify';
import type {
  MoveClassification,
  PlyRecord,
  PositionAnalysis,
} from '../types';

export interface CoachChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  ply: number;
  moveLabel: string;
  error?: boolean;
}

const sessionChatStore = new Map<string, CoachChatMessage[]>();

const STARTER_PROMPTS = [
  'Where did this game really turn, and what was my biggest mistake overall?',
  'How did I play the opening in this game, and what should I do differently next time?',
  'Looking at the current position on the board—what should my plan be right now?',
  'Nothing is happening here—how do I build up safely without blundering?',
];

interface CoachChatPanelProps {
  gameKey: string;
  aiModel: AiCoachModel;
  fen: string;
  ply: number;
  plies: PlyRecord[];
  analyses?: Record<number, PositionAnalysis>;
  classifications?: Record<number, MoveClassification>;
  whiteName?: string;
  blackName?: string;
  result?: string;
  estimatedElo?: number | null;
  whiteAccuracy?: number | null;
  blackAccuracy?: number | null;
  playedAs: 'white' | 'black';
  evalText: string;
  bestMoveSan: string | null;
  bestLineSan: string | null;
  lookaheadMoves: number | null;
  onSelectPly?: (ply: number) => void;
}

function buildFullGameAnnotated(
  plies: PlyRecord[],
  analyses?: Record<number, PositionAnalysis>,
  classifications?: Record<number, MoveClassification>,
): string {
  if (plies.length <= 1) return '';
  const parts: string[] = [];
  for (let i = 1; i < plies.length; i++) {
    const rec = plies[i];
    if (!rec?.san) continue;
    const moveNum = Math.floor((i - 1) / 2) + 1;
    const prefix = i % 2 === 1 ? `${moveNum}. ` : `${moveNum}... `;
    const cls = classifications?.[rec.ply];
    const evalAfter = analyses?.[rec.ply]?.eval;
    let tag = '';
    if (
      cls &&
      (cls.rating === 'blunder' ||
        cls.rating === 'mistake' ||
        cls.rating === 'inaccuracy')
    ) {
      tag = ` [${cls.rating.toUpperCase()} ${formatEval(evalAfter)}]`;
    } else if (cls?.rating === 'best' && evalAfter) {
      tag = ` [best ${formatEval(evalAfter)}]`;
    }
    parts.push(`${prefix}${rec.san}${tag}`);
  }
  return parts.join(' ');
}

function buildRecentMovesString(plies: PlyRecord[], upToPly: number): string {
  const end = Math.min(plies.length - 1, Math.max(0, upToPly));
  const start = Math.max(1, end - 9);
  const parts: string[] = [];
  for (let i = start; i <= end; i++) {
    const rec = plies[i];
    if (!rec?.san) continue;
    const moveNum = Math.floor((i - 1) / 2) + 1;
    if (i % 2 === 1) {
      parts.push(`${moveNum}. ${rec.san}`);
    } else if (parts.length === 0) {
      parts.push(`${moveNum}... ${rec.san}`);
    } else {
      parts.push(rec.san);
    }
  }
  return parts.join(' ');
}

export function CoachChatPanel({
  gameKey,
  aiModel,
  fen,
  ply,
  plies,
  analyses,
  classifications,
  whiteName,
  blackName,
  result,
  estimatedElo,
  whiteAccuracy,
  blackAccuracy,
  playedAs,
  evalText,
  bestMoveSan,
  bestLineSan,
  lookaheadMoves,
  onSelectPly,
}: CoachChatPanelProps) {
  const [messages, setMessages] = useState<CoachChatMessage[]>(
    () => sessionChatStore.get(gameKey) ?? [],
  );
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    setLoading(false);
    setMessages(sessionChatStore.get(gameKey) ?? []);
  }, [gameKey]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, loading]);

  const sideToMove: 'white' | 'black' =
    fen.split(' ')[1] === 'b' ? 'black' : 'white';
  const moveNumber = ply > 0 ? Math.floor((ply - 1) / 2) + 1 : 1;
  const lastMoveSan = ply > 0 ? plies[ply]?.san ?? plies[ply]?.uci ?? null : null;

  const currentMoveLabel = useMemo(() => {
    if (ply <= 0 || !lastMoveSan) return 'Start Position';
    return `Move ${moveNumber}${ply % 2 === 0 ? '...' : '.'} ${lastMoveSan}`;
  }, [ply, moveNumber, lastMoveSan]);

  const updateMessages = (updater: (prev: CoachChatMessage[]) => CoachChatMessage[]) => {
    setMessages((prev) => {
      const next = updater(prev);
      sessionChatStore.set(gameKey, next);
      return next;
    });
  };

  const handleSend = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || loading) return;

    const historySnapshot: CoachChatTurn[] = messages
      .filter((m) => !m.error)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: CoachChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: question,
      ply,
      moveLabel: currentMoveLabel,
    };

    setInput('');
    updateMessages((prev) => [...prev, userMsg]);
    setLoading(true);

    const controller = new AbortController();
    abortRef.current = controller;

    const fullGameAnnotated = buildFullGameAnnotated(plies, analyses, classifications);
    const beforeFen = ply > 0 ? plies[ply - 1]?.fen ?? null : null;
    const playedUci = ply > 0 ? plies[ply]?.uci ?? null : null;
    const beforeAnalysis = ply > 0 ? analyses?.[ply - 1] : undefined;
    const betterMoveBeforeSan =
      beforeFen && beforeAnalysis?.bestMove
        ? uciMoveToSan(beforeFen, beforeAnalysis.bestMove)
        : null;
    const betterLineBeforeSan =
      beforeFen && beforeAnalysis?.pv?.length
        ? uciPvToSan(beforeFen, beforeAnalysis.pv, 6)
        : betterMoveBeforeSan;

    const answer = await askCoachChat({
      model: aiModel,
      fen,
      beforeFen,
      playedUci,
      betterMoveBeforeSan,
      betterLineBeforeSan,
      ply,
      moveNumber,
      lastMoveSan,
      sideToMove,
      playedAs,
      whiteName,
      blackName,
      result,
      estimatedElo: estimatedElo ?? null,
      whiteAccuracy: whiteAccuracy ?? null,
      blackAccuracy: blackAccuracy ?? null,
      fullGameAnnotated,
      evalText,
      bestMoveSan,
      bestLineSan,
      recentMovesSan: buildRecentMovesString(plies, ply),
      lookaheadMoves,
      question,
      history: historySnapshot,
      signal: controller.signal,
    });

    if (controller.signal.aborted) return;
    setLoading(false);

    if (answer) {
      updateMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: answer,
          ply,
          moveLabel: currentMoveLabel,
        },
      ]);
    } else {
      updateMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content:
            'DeepSeek Coach could not answer right now. Try asking again in a moment.',
          ply,
          moveLabel: currentMoveLabel,
          error: true,
        },
      ]);
    }
  };

  const handleClear = () => {
    abortRef.current?.abort();
    setLoading(false);
    sessionChatStore.delete(gameKey);
    setMessages([]);
  };

  return (
    <div className="coach-chat-card">
      <div className="coach-chat-header">
        <div className="coach-chat-title">
          <Sparkles size={15} className="coach-chat-icon" />
          <span>Ask DeepSeek Coach</span>
          <span className="coach-ai-badge coach-ai-ready">
            {AI_MODEL_LABELS[aiModel]}
          </span>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            className="saved-game-icon-btn"
            onClick={handleClear}
            title="Clear conversation"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>

      <div className="coach-chat-context-pill">
        <Compass size={13} />
        <span>
          <strong>Full Game ({Math.max(0, Math.ceil((plies.length - 1) / 2))} moves)</strong> +{' '}
          <strong>{currentMoveLabel}</strong> • Eval {evalText}
        </span>
      </div>

      <div className="coach-chat-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="coach-chat-empty">
            <p className="coach-chat-empty-lead">
              DeepSeek sees your <strong>entire game</strong> (all moves &amp; blunders), the
              current board position, and all 10 GothamChess Slowrun episodes. Ask anything:
            </p>
            <div className="coach-chat-starters">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="coach-starter-chip"
                  onClick={() => void handleSend(prompt)}
                >
                  <MessageSquarePlus size={13} />
                  <span>{prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`coach-msg coach-msg-${msg.role} ${
                msg.error ? 'coach-msg-error' : ''
              }`}
            >
              <div className="coach-msg-meta">
                <span className="coach-msg-author">
                  {msg.role === 'user' ? 'You' : `Coach (${AI_MODEL_LABELS[aiModel]})`}
                </span>
                {onSelectPly ? (
                  <button
                    type="button"
                    className="coach-msg-ply-chip"
                    onClick={() => onSelectPly(msg.ply)}
                    title="Jump board back to this turn"
                  >
                    {msg.moveLabel}
                  </button>
                ) : (
                  <span className="coach-msg-ply-chip">{msg.moveLabel}</span>
                )}
              </div>
              <div className="coach-msg-body">{msg.content}</div>
            </div>
          ))
        )}

        {loading && (
          <div className="coach-msg coach-msg-assistant coach-msg-loading">
            <Sparkles size={13} />
            <span>
              DeepSeek is studying {currentMoveLabel} and building a concrete answer...
            </span>
          </div>
        )}
      </div>

      <form
        className="coach-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend(input);
        }}
      >
        <input
          type="text"
          className="url-input coach-chat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about the whole game or this turn (e.g. 'Where did I go wrong?')"
          disabled={loading}
        />
        <button
          type="submit"
          className="btn btn-primary btn-sm coach-chat-send"
          disabled={loading || !input.trim()}
          title="Send question"
        >
          <Send size={14} />
          <span>Ask</span>
        </button>
      </form>
    </div>
  );
}
