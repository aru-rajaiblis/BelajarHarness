import { useEffect, useRef, useState } from "react";
import { pickLocalPath } from "../api.ts";
import { Select, type SelectOption } from "./Select.tsx";

export interface ComposerActionItem {
  label: string;
  onClick: () => void;
}

interface ChatComposerProps {
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  running?: boolean;
  attachments: string[];
  model: string;
  modelOptions: SelectOption[];
  footerHint?: string;
  sessionActions?: ComposerActionItem[];
  onSend: (text: string) => void;
  onCancel?: () => void;
  onAddAttachment: (path: string) => void;
  onRemoveAttachment: (path: string) => void;
  onChangeModel: (model: string) => void;
}

export function ChatComposer({
  placeholder = "Tulis pesan...",
  autoFocus = false,
  disabled = false,
  running = false,
  attachments,
  model,
  modelOptions,
  footerHint = "BelajarHarness menyinkronkan peta konsep dan catatan ke Vault Obsidian secara otomatis.",
  sessionActions,
  onSend,
  onCancel,
  onAddAttachment,
  onRemoveAttachment,
  onChangeModel,
}: ChatComposerProps) {
  const [text, setText] = useState("");
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [showPathInput, setShowPathInput] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Auto-grow textarea cleanly from 1 line up to 160px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(24, el.scrollHeight))}px`;
  }, [text]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAttachMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [attachMenuOpen]);

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled || running) return;
    onSend(trimmed);
    setText("");
  };

  const handleAttach = async (directory: boolean) => {
    setAttachMenuOpen(false);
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
    <div className="pill-composer-outer">
      {attachments.length > 0 && (
        <div className="attachments-row">
          {attachments.map((filePath) => (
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
        <div className="manual-path-row">
          <input
            type="text"
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            placeholder="/path/lengkap/ke/file.pdf atau /mnt/workspace/repo"
            aria-label="Path file atau folder lokal"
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

      <div className="pill-composer">
        <div ref={menuRef} className="attach-popover-wrap">
          <button
            type="button"
            className="pill-icon-btn"
            disabled={disabled || running}
            aria-label="Lampirkan file atau folder"
            aria-expanded={attachMenuOpen}
            title="Lampirkan file atau folder"
            onClick={() => setAttachMenuOpen((o) => !o)}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path
                d="M9 3.75V14.25M3.75 9H14.25"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>

          {attachMenuOpen && (
            <div className="attach-popover" role="menu">
              <button
                type="button"
                role="menuitem"
                className="custom-select-option"
                onClick={() => void handleAttach(false)}
              >
                Lampirkan File (PDF / Catatan)
              </button>
              <button
                type="button"
                role="menuitem"
                className="custom-select-option"
                onClick={() => void handleAttach(true)}
              >
                Lampirkan Folder / Repo
              </button>
              {sessionActions && sessionActions.length > 0 && (
                <>
                  <div className="popover-divider" role="separator" />
                  {sessionActions.map((act) => (
                    <button
                      key={act.label}
                      type="button"
                      role="menuitem"
                      className="custom-select-option"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        act.onClick();
                      }}
                    >
                      {act.label}
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        <textarea
          ref={textareaRef}
          rows={1}
          autoFocus={autoFocus}
          className="pill-textarea"
          disabled={disabled || running}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          aria-label="Tulis pesan"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />

        {running && onCancel ? (
          <button
            type="button"
            className="pill-send-btn stop"
            onClick={onCancel}
            aria-label="Hentikan respons"
            title="Hentikan"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
              <rect x="2" y="2" width="8" height="8" rx="1.5" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className="pill-send-btn"
            disabled={disabled || !text.trim()}
            onClick={submit}
            aria-label="Kirim pesan"
            title="Kirim (Enter)"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 12.5V3.5M4 7.25L8 3.25L12 7.25"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>

      <div className="pill-composer-footer">
        <span className="pill-footer-note">{footerHint}</span>
        <div className="pill-footer-model">
          <Select
            compact
            variant="ghost"
            dropUp
            align="right"
            disabled={disabled || running}
            ariaLabel="Pilih model agen"
            value={model}
            options={modelOptions}
            onChange={onChangeModel}
          />
        </div>
      </div>
    </div>
  );
}
