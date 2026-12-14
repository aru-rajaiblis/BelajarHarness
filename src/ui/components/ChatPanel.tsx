import { useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { ChatMessage, ToolActivity, TopicState } from "../../core/types.ts";
import { PHASE_META } from "../../core/types.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import type { SelectOption } from "./Select.tsx";

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

/** Normalize \(...\) and \[...\] LaTeX delimiters to $...$ / $$...$$ outside fenced/inline code. */
function normalizeMathDelimiters(md: string): string {
  return md
    .split(/(```[\s\S]*?```|`[^`\n]+`)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part
            .replace(/\\\[([\s\S]*?)\\\]/g, (_, expr) => `$$${expr}$$`)
            .replace(/\\\((.+?)\\\)/g, (_, expr) => `$${expr}$`),
    )
    .join("");
}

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
  const sessionActions = [
    ...(topic.nodes.length > 0 ? [{ label: "Buka Konsep Berikutnya", onClick: onRevealNext }] : []),
    ...(activeNode ? [{ label: "Skip Konsep Aktif", onClick: onSkipActive }] : []),
    { label: "Mulai Lock-in Practice", onClick: onStartPractice },
  ];

  return (
    <section className="chat-panel" aria-label="Sesi Belajar">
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
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
                  {normalizeMathDelimiters(topic.practice.prompt)}
                </ReactMarkdown>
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
              {msg.toolEvents && msg.toolEvents.length > 0 && (
                <details className="thinking-trace">
                  <summary className="thinking-trace-summary">
                    <svg
                      className="thinking-chevron"
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M4.25 2.5L7.75 6L4.25 9.5"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>
                      {msg.toolEvents[msg.toolEvents.length - 1].summary}
                      {msg.toolEvents.length > 1 ? ` (${msg.toolEvents.length} langkah)` : ""}
                    </span>
                  </summary>
                  <ul className="thinking-trace-list">
                    {msg.toolEvents.map((t, i) => (
                      <li key={i}>{t.summary}</li>
                    ))}
                  </ul>
                </details>
              )}

              <div className="prose">
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
                  {normalizeMathDelimiters(msg.content)}
                </ReactMarkdown>
              </div>
            </article>
          ))}

          {running && (
            <article className="message-card assistant" aria-live="polite">
              {!streamingText ? (
                <div className="thinking-live">
                  <span className="thinking-spinner" aria-hidden="true" />
                  <span className="thinking-shimmer-text">
                    {liveTools.length > 0
                      ? `${liveTools[liveTools.length - 1].summary}...`
                      : "Thinking..."}
                  </span>
                </div>
              ) : (
                <>
                  {liveTools.length > 0 && (
                    <details className="thinking-trace">
                      <summary className="thinking-trace-summary">
                        <svg
                          className="thinking-chevron"
                          width="12"
                          height="12"
                          viewBox="0 0 12 12"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M4.25 2.5L7.75 6L4.25 9.5"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <span>
                          {liveTools[liveTools.length - 1].summary}
                          {liveTools.length > 1 ? ` (${liveTools.length} langkah)` : ""}
                        </span>
                      </summary>
                      <ul className="thinking-trace-list">
                        {liveTools.map((t, i) => (
                          <li key={i}>{t.summary}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div className="prose">
                    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
                      {normalizeMathDelimiters(streamingText)}
                    </ReactMarkdown>
                  </div>
                </>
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
            sessionActions={sessionActions}
            footerHint={`${PHASE_META[topic.phase].label}${activeNode ? `: ${activeNode.title}` : ""}`}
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
