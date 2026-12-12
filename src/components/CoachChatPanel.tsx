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
import type { PlyRecord } from '../types';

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
  'What should my plan be in this exact position?',
  'Nothing is happening right now—how do I build up safely?',
  'I keep getting stuck in layouts like this—how do I get out of trouble?',
  'What threats or undefended pieces do I need to watch out for right now?',
];

interface CoachChatPanelProps {
  gameKey: string;
  aiModel: AiCoachModel;
  fen: string;
  ply: number;
  plies: PlyRecord[];
  playedAs: 'white' | 'black';
  evalText: string;
  bestMoveSan: string | null;
  bestLineSan: string | null;
  lookaheadMoves: number | null;
  onSelectPly?: (ply: number) => void;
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

    const answer = await askCoachChat({
      model: aiModel,
      fen,
      ply,
      moveNumber,
      lastMoveSan,
      sideToMove,
      playedAs,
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
          Position: <strong>{currentMoveLabel}</strong> •{' '}
          {sideToMove === 'white' ? 'White' : 'Black'} to move • Eval {evalText}
        </span>
      </div>

      <div className="coach-chat-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="coach-chat-empty">
            <p className="coach-chat-empty-lead">
              Step to any turn on the board and ask DeepSeek anything about this exact
              layout—plans, threats, or how to build up when nothing is happening:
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
          placeholder={`Ask about ${currentMoveLabel} (e.g. "What do I do here?")`}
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
