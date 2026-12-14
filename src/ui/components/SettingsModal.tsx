import { useEffect, useState } from "react";
import type { AgyModelInfo, AppSettings } from "../../core/types.ts";
import { Select } from "./Select.tsx";

interface SettingsModalProps {
  settings: AppSettings;
  models: AgyModelInfo[];
  onRefreshModels: () => Promise<void>;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  models,
  onRefreshModels,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [defaultModel, setDefaultModel] = useState(settings.defaultModel);
  const [vaultDir, setVaultDir] = useState(settings.vaultDir);
  const [theme, setTheme] = useState<"light" | "dark">(settings.theme);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({ defaultModel, vaultDir: vaultDir.trim() || settings.vaultDir, theme });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const modelOptions =
    models.length > 0
      ? models.map((m) => ({ value: m.id, label: m.label }))
      : [{ value: defaultModel, label: defaultModel }];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-heading"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-header">
          <h2 id="settings-heading">Pengaturan BelajarHarness</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Tutup pengaturan">
            x
          </button>
        </div>

        <div className="field">
          <label htmlFor="settings-model">Model Default (agy CLI)</label>
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Select
                id="settings-model"
                value={defaultModel}
                options={modelOptions}
                onChange={setDefaultModel}
              />
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  await onRefreshModels();
                } finally {
                  setRefreshing(false);
                }
              }}
            >
              {refreshing ? "..." : "Segarkan"}
            </button>
          </div>
        </div>

        <div className="field">
          <label htmlFor="settings-vault">Folder Obsidian Vault (008 - LearnHarness)</label>
          <input
            id="settings-vault"
            type="text"
            value={vaultDir}
            onChange={(e) => setVaultDir(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="settings-theme">Tema Tampilan</label>
          <Select
            id="settings-theme"
            value={theme}
            options={[
              { value: "dark", label: "Gelap (Obsidian Slate)" },
              { value: "light", label: "Terang (Warm Paper)" },
            ]}
            onChange={(v) => setTheme(v as "light" | "dark")}
          />
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Batal
          </button>
          <button type="submit" className="btn-primary" style={{ width: "auto" }} disabled={saving}>
            {saving ? "Menyimpan..." : "Simpan Pengaturan"}
          </button>
        </div>
      </form>
    </div>
  );
}
