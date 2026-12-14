import { useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage, ToolActivity, TopicState } from "../../core/types.ts";
import { PHASE_META } from "../../core/types.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import type { SelectOption } from "./Select.tsx";

interface ChatPanelProps {
  topic: TopicState;
  messages: ChatMessage[];
  running: boolean;
  streamingText: string;
  liveTools: ToolActivity[];
  error: string | null;
  model: string;
  modelOptions: SelectOption[];
  onDismissError: () => void;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSkipActive: () => void;
  onRevealNext: () => void;
  onStartPractice: () => void;
  onRevealHint: () => void;
  onAddAttachment: (path: string) => void;
  onRemoveAttachment: (path: string) => void;
  onChangeModel: (model: string) => void;
}

export function ChatPanel({
  topic,
  messages,
  running,
  streamingText,
  liveTools,
  error,
  model,
  modelOptions,
  onDismissError,
  onSend,
  onCancel,
  onSkipActive,
  onRevealNext,
  onStartPractice,
  onRevealHint,
  onAddAttachment,
  onRemoveAttachment,
  onChangeModel,
}: ChatPanelProps) {
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingText, liveTools.length]);

  const activeNode = topic.nodes.find((n) => n.id === topic.activeNodeId);

  return (
    <section className="chat-panel" aria-label="Sesi Belajar">
      <div className="chat-context-strip">
        <span>
          <strong>{PHASE_META[topic.phase].label}</strong>
          {activeNode ? `: ${activeNode.title}` : ""}
        </span>
        <div className="quick-override-group">
          {activeNode && (
            <button type="button" className="btn-ghost" disabled={running} onClick={onSkipActive}>
              Skip Node
            </button>
          )}
          {topic.nodes.length > 0 && (
            <button type="button" className="btn-ghost" disabled={running} onClick={onRevealNext}>
              Buka Berikutnya
            </button>
          )}
          <button type="button" className="btn-secondary" disabled={running} onClick={onStartPractice}>
            Mulai Practice
          </button>
        </div>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="btn-ghost" onClick={onDismissError}>
            Tutup
          </button>
        </div>
      )}

      <div className="chat-messages">
        <div className="chat-stream-inner">
          {topic.practice && (
            <div className="practice-card" aria-label="Tantangan Lock-in Practice">
              <div className="practice-header">
                <span className="practice-tag">
                  {topic.practice.mode === "procedural"
                    ? "Practice Prosedural: Soal Bertahap"
                    : "Practice Konseptual: Feynman / Study Case"}
                </span>
                <span style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                  {topic.practice.status === "active"
                    ? "Sedang berlangsung"
                    : topic.practice.status === "passed"
                      ? "Teruji"
                      : "Perlu perbaikan"}
                </span>
              </div>

              <div className="prose">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{topic.practice.prompt}</ReactMarkdown>
              </div>

              {topic.practice.hints.length > 0 && topic.practice.status === "active" && (
                <div className="practice-hints">
                  {topic.practice.hints.slice(0, topic.practice.hintsRevealed).map((hint, idx) => (
                    <div key={idx} className="hint-item">
                      <strong>Hint {idx + 1}:</strong> {hint}
                    </div>
                  ))}
                  {topic.practice.hintsRevealed < topic.practice.hints.length && (
                    <div>
                      <button type="button" className="btn-ghost" onClick={onRevealHint}>
                        Buka Hint ({topic.practice.hintsRevealed}/{topic.practice.hints.length})
                      </button>
                    </div>
                  )}
                </div>
              )}

              {topic.practice.feedback && topic.practice.status !== "active" && (
                <p style={{ margin: "10px 0 0", fontSize: "13px", color: "var(--text-secondary)" }}>
                  <strong>Evaluasi:</strong> {topic.practice.feedback}
                </p>
              )}
            </div>
          )}

          {messages.map((msg) => (
            <article key={msg.id} className={`message-card ${msg.role}`}>
              <div className="message-meta">
                <span>{msg.role === "user" ? "Kamu" : "Tutor"}</span>
                <span>/</span>
                <span>{PHASE_META[msg.phase]?.shortLabel ?? msg.phase}</span>
              </div>

              {msg.toolEvents && msg.toolEvents.length > 0 && (
                <div className="tool-pills">
                  {msg.toolEvents.map((t, i) => (
                    <span key={i} className="tool-pill">
                      {t.summary}
                    </span>
                  ))}
                </div>
              )}

              <div className="prose">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
              </div>
            </article>
          ))}

          {running && (
            <article className="message-card assistant" aria-live="polite">
              <div className="message-meta">
                <span>Tutor sedang menyusun respons...</span>
              </div>
              {liveTools.length > 0 && (
                <div className="tool-pills">
                  {liveTools.map((t, i) => (
                    <span key={i} className="tool-pill">
                      {t.summary}
                    </span>
                  ))}
                </div>
              )}
              {streamingText ? (
                <div className="prose">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingText}</ReactMarkdown>
                </div>
              ) : (
                <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "13px" }}>
                  Menghubungkan ke agy dan membaca state belajar...
                </p>
              )}
            </article>
          )}

          <div ref={endRef} />
        </div>
      </div>

      <div className="composer-wrap">
        <div className="composer-inner">
          <ChatComposer
            placeholder={
              topic.phase === "practice"
                ? "Tulis jawaban atau alur penalaranmu..."
                : "Tulis pesan..."
            }
            running={running}
            attachments={topic.attachments}
            model={model}
            modelOptions={modelOptions}
            onSend={onSend}
            onCancel={onCancel}
            onAddAttachment={onAddAttachment}
            onRemoveAttachment={onRemoveAttachment}
            onChangeModel={onChangeModel}
          />
        </div>
      </div>
    </section>
  );
}
