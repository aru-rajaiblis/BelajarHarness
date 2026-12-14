import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage, ToolActivity, TopicState } from "../../core/types.ts";
import { PHASE_META } from "../../core/types.ts";
import { pickLocalPath } from "../api.ts";

interface ChatPanelProps {
  topic: TopicState;
  messages: ChatMessage[];
  running: boolean;
  streamingText: string;
  liveTools: ToolActivity[];
  error: string | null;
  onDismissError: () => void;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSkipActive: () => void;
  onRevealNext: () => void;
  onStartPractice: () => void;
  onRevealHint: () => void;
  onAddAttachment: (path: string) => void;
  onRemoveAttachment: (path: string) => void;
}

export function ChatPanel({
  topic,
  messages,
  running,
  streamingText,
  liveTools,
  error,
  onDismissError,
  onSend,
  onCancel,
  onSkipActive,
  onRevealNext,
  onStartPractice,
  onRevealHint,
  onAddAttachment,
  onRemoveAttachment,
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [showPathInput, setShowPathInput] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingText, liveTools.length]);

  const activeNode = topic.nodes.find((n) => n.id === topic.activeNodeId);

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed || running) return;
    onSend(trimmed);
    setDraft("");
  };

  const handleAttachClick = async (directory: boolean) => {
    const picked = await pickLocalPath(directory);
    if (picked) {
      onAddAttachment(picked);
      return;
    }
    setShowPathInput(true);
  };

  const commitManualPath = () => {
    const p = manualPath.trim();
    if (!p) return;
    onAddAttachment(p);
    setManualPath("");
    setShowPathInput(false);
  };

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

      <div className="chat-messages">
        {messages.length === 0 && !running && (
          <div className="empty-pane">
            <h2>Mulai Orientasi Topik</h2>
            <p>
              Agen akan membuka peta besar terlebih dahulu (apa ini, gunanya, dan bedanya) tanpa ujian mendadak.
            </p>
            <button
              type="button"
              className="btn-primary"
              style={{ width: "auto" }}
              onClick={() =>
                onSend(
                  `Mulai fase Orient untuk topik "${topic.title}". Beri peta besarnya dulu (apa ini, masalah apa yang dipecahkan, dan bedanya dengan konsep serupa) serta susun peta konsep awalnya.`,
                )
              }
            >
              Minta Peta Besar (Orient)
            </button>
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

      <div className="composer-wrap">
        {topic.attachments.length > 0 && (
          <div className="attachments-row">
            {topic.attachments.map((filePath) => (
              <span key={filePath} className="attachment-chip" title={filePath}>
                <span>{filePath.split("/").pop() || filePath}</span>
                <button
                  type="button"
                  aria-label={`Hapus lampiran ${filePath}`}
                  onClick={() => onRemoveAttachment(filePath)}
                >
                  x
                </button>
              </span>
            ))}
          </div>
        )}

        {showPathInput && (
          <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
            <input
              type="text"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              placeholder="/path/lengkap/ke/file.pdf atau /mnt/workspace/repo"
              aria-label="Path file atau folder lokal"
              style={{
                flex: 1,
                padding: "7px 10px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--border-strong)",
                background: "var(--bg-app)",
                fontSize: "12.5px",
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitManualPath();
                } else if (e.key === "Escape") {
                  setShowPathInput(false);
                }
              }}
            />
            <button type="button" className="btn-secondary" onClick={commitManualPath}>
              Tambah
            </button>
            <button type="button" className="btn-ghost" onClick={() => setShowPathInput(false)}>
              Batal
            </button>
          </div>
        )}

        <div className="composer-box">
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <button
              type="button"
              className="btn-ghost"
              disabled={running}
              onClick={() => handleAttachClick(false)}
              title="Lampirkan file lokal (PDF, Markdown, kode)"
            >
              + File
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={running}
              onClick={() => handleAttachClick(true)}
              title="Lampirkan folder repo atau materi"
            >
              + Folder
            </button>
          </div>

          <textarea
            className="composer-textarea"
            value={draft}
            disabled={running}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              topic.phase === "practice"
                ? "Tulis jawaban atau alur penalaranmu di sini... (Enter untuk kirim, Shift+Enter baris baru)"
                : "Tanya bebas, jelaskan ulang dengan bahasamu, atau minta lanjut... (Enter untuk kirim)"
            }
            aria-label="Pesan ke tutor"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />

          {running ? (
            <button type="button" className="btn-secondary" onClick={onCancel}>
              Hentikan
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              style={{ width: "auto", minWidth: "84px" }}
              disabled={!draft.trim()}
              onClick={submit}
            >
              Kirim
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
