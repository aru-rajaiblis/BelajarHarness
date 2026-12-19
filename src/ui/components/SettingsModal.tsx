import { useEffect, useState } from "react";
import type {
  AppSettings,
  CompactionConfig,
  EngineDescriptor,
  EngineId,
  ModelInfo,
  SourcePolicy,
} from "../../core/types.ts";
import { Select } from "./Select.tsx";

export type ChatWidthPreset = "compact" | "medium" | "wide";

interface SettingsModalProps {
  settings: AppSettings;
  engines: EngineDescriptor[];
  chatWidth: ChatWidthPreset;
  models: ModelInfo[];
  onLoadModels: (engine: EngineId, refresh?: boolean) => Promise<ModelInfo[]>;
  onSave: (patch: Partial<AppSettings>, chatWidth: ChatWidthPreset) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  engines,
  chatWidth: initialChatWidth,
  models,
  onLoadModels,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [engine, setEngine] = useState<EngineId>(settings.engine);
  const [modelsByEngine, setModelsByEngine] = useState<Record<string, string>>(settings.modelsByEngine);
  const [engineModels, setEngineModels] = useState<ModelInfo[]>(models);
  const [compaction, setCompaction] = useState<CompactionConfig>(settings.compaction);
  const [vaultDir, setVaultDir] = useState(settings.vaultDir);
  const [theme, setTheme] = useState<"light" | "dark">(settings.theme);
  const [sourcePolicy, setSourcePolicy] = useState<SourcePolicy>(settings.sourcePolicy);
  const [chatWidth, setChatWidth] = useState<ChatWidthPreset>(initialChatWidth);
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
      await onSave(
        {
          engine,
          modelsByEngine,
          compaction,
          vaultDir: vaultDir.trim() || settings.vaultDir,
          theme,
          sourcePolicy,
        },
        chatWidth,
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const engineDefaultModel = engines.find((e) => e.id === engine)?.defaultModel ?? "";
  const activeModel = modelsByEngine[engine] || engineDefaultModel;
  const activeEngineLabel = engines.find((e) => e.id === engine)?.label ?? engine;
  const setActiveModel = (value: string) => {
    setModelsByEngine((prev) => ({ ...prev, [engine]: value }));
  };
  const modelOptions =
    engineModels.length > 0
      ? engineModels.map((m) => ({ value: m.id, label: m.label }))
      : [{ value: activeModel, label: activeModel }];
  const engineOptions =
    engines.length > 0
      ? engines.map((e) => ({ value: e.id, label: e.label }))
      : [{ value: engine, label: engine }];

  const loadEngineModels = async (nextEngine: EngineId, refresh = false) => {
    const next = await onLoadModels(nextEngine, refresh);
    setEngineModels(next);
  };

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
          <label htmlFor="settings-engine">Engine LLM</label>
          <Select
            id="settings-engine"
            value={engine}
            options={engineOptions}
            onChange={(value) => {
              const nextEngine = value;
              setEngine(nextEngine);
              void loadEngineModels(nextEngine);
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="settings-model">
            Model Default ({activeEngineLabel})
          </label>
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Select
                id="settings-model"
                value={activeModel}
                options={modelOptions}
                onChange={setActiveModel}
              />
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  await loadEngineModels(engine, true);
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
          <label htmlFor="settings-source-policy">Sumber Informasi Tutor</label>
          <Select
            id="settings-source-policy"
            value={sourcePolicy}
            options={[
              { value: "search_first", label: "Search-First (Riset Web + Memori Vault)" },
              { value: "vault_only", label: "Vault & Lampiran Saja (Tanpa Web)" },
              { value: "auto", label: "Bebas (Otomatis)" },
            ]}
            onChange={(v) => setSourcePolicy(v as SourcePolicy)}
          />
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
          <label htmlFor="settings-compaction-enabled">Auto-Compaction Riwayat Chat</label>
          <Select
            id="settings-compaction-enabled"
            value={compaction.enabled ? "on" : "off"}
            options={[
              { value: "on", label: "Aktif (ringkas thread & reset konteks engine)" },
              { value: "off", label: "Nonaktif" },
            ]}
            onChange={(v) => setCompaction((prev) => ({ ...prev, enabled: v === "on" }))}
          />
        </div>

        {compaction.enabled && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <div className="field">
                <label htmlFor="settings-compaction-strategy">Strategi Summarizer</label>
                <Select
                  id="settings-compaction-strategy"
                  value={compaction.strategy}
                  options={[
                    { value: "auto", label: "Auto (LLM → fallback lokal)" },
                    { value: "llm-ephemeral", label: "LLM sekali pakai" },
                    { value: "deterministic", label: "Lokal deterministik" },
                  ]}
                  onChange={(v) =>
                    setCompaction((prev) => ({ ...prev, strategy: v as CompactionConfig["strategy"] }))
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="settings-compaction-read-context">Konteks Bacaan</label>
                <Select
                  id="settings-compaction-read-context"
                  value={compaction.readContext}
                  options={[
                    { value: "sidecar", label: "Sidecar context pack (graph + Vault)" },
                    { value: "none", label: "Hanya transkrip chat" },
                  ]}
                  onChange={(v) =>
                    setCompaction((prev) => ({
                      ...prev,
                      readContext: v as CompactionConfig["readContext"],
                    }))
                  }
                />
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <div className="field">
                <label htmlFor="settings-compaction-turns">Trigger Giliran</label>
                <input
                  id="settings-compaction-turns"
                  type="number"
                  min={1}
                  value={compaction.triggerTurns}
                  onChange={(e) =>
                    setCompaction((prev) => ({
                      ...prev,
                      triggerTurns: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                    }))
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="settings-compaction-tokens">Batas Token Input</label>
                <input
                  id="settings-compaction-tokens"
                  type="number"
                  min={500}
                  step={500}
                  value={compaction.maxInputTokens}
                  onChange={(e) =>
                    setCompaction((prev) => ({
                      ...prev,
                      maxInputTokens: Math.max(500, Math.floor(Number(e.target.value) || 500)),
                    }))
                  }
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="settings-compaction-model">Model Summarizer (opsional)</label>
              <input
                id="settings-compaction-model"
                type="text"
                placeholder="Kosongkan = ikut model sesi aktif"
                value={compaction.summarizerModel ?? ""}
                onChange={(e) =>
                  setCompaction((prev) => ({
                    ...prev,
                    summarizerModel: e.target.value.trim() ? e.target.value : null,
                  }))
                }
              />
            </div>
          </>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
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

          <div className="field">
            <label htmlFor="settings-chat-width">Lebar Kolom Chat</label>
            <Select
              id="settings-chat-width"
              value={chatWidth}
              options={[
                { value: "compact", label: "Ringkas (680px)" },
                { value: "medium", label: "Sedang (860px)" },
                { value: "wide", label: "Lebar (Penuh)" },
              ]}
              onChange={(v) => setChatWidth(v as ChatWidthPreset)}
            />
          </div>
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
