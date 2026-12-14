import { useEffect, useState } from "react";
import type { AgyModelInfo, SubjectType } from "../../core/types.ts";
import { pickLocalPath } from "../api.ts";

interface NewTopicModalProps {
  models: AgyModelInfo[];
  defaultModel: string;
  onClose: () => void;
  onCreate: (payload: {
    title: string;
    goal: string;
    subjectType: SubjectType;
    attachments: string[];
    model: string;
    autoStart: boolean;
  }) => Promise<void>;
}

export function NewTopicModal({ models, defaultModel, onClose, onCreate }: NewTopicModalProps) {
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [subjectType, setSubjectType] = useState<SubjectType>("auto");
  const [model, setModel] = useState(defaultModel);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [pathDraft, setPathDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const addAttachment = (p: string) => {
    const clean = p.trim();
    if (!clean || attachments.includes(clean)) return;
    setAttachments((prev) => [...prev, clean]);
  };

  const handleBrowse = async (directory: boolean) => {
    const picked = await pickLocalPath(directory);
    if (picked) addAttachment(picked);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Judul topik wajib diisi.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        title: title.trim(),
        goal: goal.trim(),
        subjectType,
        attachments,
        model,
        autoStart: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-topic-heading"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-header">
          <h2 id="new-topic-heading">Topik Belajar Baru</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Tutup dialog">
            x
          </button>
        </div>

        {error && (
          <div className="error-banner" style={{ margin: 0 }} role="alert">
            <span>{error}</span>
          </div>
        )}

        <div className="field">
          <label htmlFor="topic-title">Judul Topik</label>
          <input
            id="topic-title"
            type="text"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Tulis topik atau konsep yang ingin dipelajari"
          />
        </div>

        <div className="field">
          <label htmlFor="topic-goal">Tujuan Belajar (opsional)</label>
          <textarea
            id="topic-goal"
            rows={2}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Apa yang ingin bisa kamu jelaskan atau kerjakan setelah sesi ini?"
          />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
          <div className="field">
            <label htmlFor="topic-subject">Jenis Subjek (Practice)</label>
            <select
              id="topic-subject"
              value={subjectType}
              onChange={(e) => setSubjectType(e.target.value as SubjectType)}
            >
              <option value="auto">Otomatis (sesuaikan materi)</option>
              <option value="conceptual">Konseptual (Feynman & Study Case)</option>
              <option value="procedural">Prosedural / Eksak (Soal Bertahap)</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="topic-model">Model agy</label>
            <select id="topic-model" value={model} onChange={(e) => setModel(e.target.value)}>
              {models.length === 0 ? (
                <option value={defaultModel}>{defaultModel}</option>
              ) : (
                models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        <div className="field">
          <label htmlFor="topic-attachment">Sumber Materi Lokal (opsional: PDF, catatan Vault, folder kode)</label>
          <div style={{ display: "flex", gap: "6px" }}>
            <input
              id="topic-attachment"
              type="text"
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              placeholder="/path/ke/file-atau-folder"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addAttachment(pathDraft);
                  setPathDraft("");
                }
              }}
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                addAttachment(pathDraft);
                setPathDraft("");
              }}
            >
              Tambah
            </button>
          </div>
          <div style={{ display: "flex", gap: "6px", marginTop: "4px" }}>
            <button type="button" className="btn-ghost" onClick={() => handleBrowse(false)}>
              Pilih File...
            </button>
            <button type="button" className="btn-ghost" onClick={() => handleBrowse(true)}>
              Pilih Folder...
            </button>
          </div>
          {attachments.length > 0 && (
            <div className="attachments-row" style={{ marginTop: "6px", marginBottom: 0 }}>
              {attachments.map((p) => (
                <span key={p} className="attachment-chip" title={p}>
                  <span>{p.split("/").pop() || p}</span>
                  <button
                    type="button"
                    aria-label={`Hapus ${p}`}
                    onClick={() => setAttachments((prev) => prev.filter((x) => x !== p))}
                  >
                    x
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Batal
          </button>
          <button type="submit" className="btn-primary" style={{ width: "auto" }} disabled={submitting}>
            {submitting ? "Membuat..." : "Buat & Mulai Orientasi"}
          </button>
        </div>
      </form>
    </div>
  );
}
