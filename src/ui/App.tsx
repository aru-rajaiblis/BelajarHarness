import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgyModelInfo,
  AppSettings,
  ChatMessage,
  DueReviewItem,
  GraphMode,
  ToolActivity,
  TopicState,
  TopicSummary,
} from "../core/types.ts";
import { API_BASE, api, pickLocalPath } from "./api.ts";
import { ChatPanel } from "./components/ChatPanel.tsx";
import { GraphPanel } from "./components/GraphPanel.tsx";
import { Select } from "./components/Select.tsx";
import { SettingsModal } from "./components/SettingsModal.tsx";
import { Sidebar } from "./components/Sidebar.tsx";

function deriveTopicTitle(firstMessage: string): string {
  const firstLine = firstMessage.trim().split(/\r?\n/)[0] || "Topik Belajar";
  const stripped = firstLine
    .replace(
      /^(tolong\s+)?(ajarin|ajarkan|jelasin|jelaskan|bantu\s+belajar|mau\s+belajar|ingin\s+belajar|belajar)\s+(aku\s+|saya\s+|tentang\s+|soal\s+)?/i,
      "",
    )
    .replace(/[?!.]+$/, "")
    .trim();
  const base = stripped || firstLine;
  const clipped = base.length > 64 ? `${base.slice(0, 61).trim()}...` : base;
  return clipped.charAt(0).toUpperCase() + clipped.slice(1);
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>({
    vaultDir: "/home/aru-rajaiblis/Media/AgentMemory/008 - LearnHarness",
    defaultModel: "gemini-4-neon-high",
    theme: "dark",
  });
  const [models, setModels] = useState<AgyModelInfo[]>([]);
  const [topics, setTopics] = useState<TopicSummary[]>([]);
  const [dueItems, setDueItems] = useState<DueReviewItem[]>([]);
  const [loadingSidebar, setLoadingSidebar] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);
  const [topic, setTopic] = useState<TopicState | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [running, setRunning] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [liveTools, setLiveTools] = useState<ToolActivity[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);

  // Draft new-chat state (no modal — type directly like a normal LLM chat)
  const [draftText, setDraftText] = useState("");
  const [draftAttachments, setDraftAttachments] = useState<string[]>([]);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [draftPathInputOpen, setDraftPathInputOpen] = useState(false);
  const [draftManualPath, setDraftManualPath] = useState("");
  const [startingDraft, setStartingDraft] = useState(false);

  const [showSettings, setShowSettings] = useState(false);

  // Resizable & minimizable Knowledge Graph pane
  const [graphOpen, setGraphOpen] = useState(true);
  const [graphWidthPct, setGraphWidthPct] = useState(42);
  const [resizingSplit, setResizingSplit] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!resizingSplit) return;
    const onMove = (e: MouseEvent) => {
      const rect = splitRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const rightPx = rect.right - e.clientX;
      const pct = Math.min(68, Math.max(22, (rightPx / rect.width) * 100));
      setGraphWidthPct(pct);
    };
    const onUp = () => setResizingSplit(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
  }, [resizingSplit]);

  const refreshSidebar = useCallback(async () => {
    const [tRes, dRes] = await Promise.all([api.listTopics(), api.listDue()]);
    setTopics(tRes.topics);
    setDueItems(dRes.items);
  }, []);

  // Boot: load settings, models, topics, and due reviews
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        setLoadingSidebar(true);
        const [s, mRes, tRes, dRes] = await Promise.all([
          api.getSettings(),
          api.listModels(),
          api.listTopics(),
          api.listDue(),
        ]);
        if (!active) return;
        setSettings(s);
        document.documentElement.dataset.theme = s.theme;
        setModels(mRes.models);
        setTopics(tRes.topics);
        setDueItems(dRes.items);
        setBootError(null);
      } catch (err) {
        if (!active) return;
        setBootError(
          err instanceof Error
            ? `Sidecar tidak merespons (${err.message}). Pastikan sidecar berjalan di port 47821.`
            : "Gagal terhubung ke sidecar.",
        );
      } finally {
        if (active) setLoadingSidebar(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Load selected topic + subscribe to SSE stream for live graph/chat updates
  useEffect(() => {
    if (!activeTopicId) {
      setTopic(null);
      setMessages([]);
      setRunning(false);
      setStreamingText("");
      setLiveTools([]);
      return;
    }

    let closed = false;
    setChatError(null);
    setStreamingText("");
    setLiveTools([]);

    api
      .getTopic(activeTopicId)
      .then((res) => {
        if (closed) return;
        setTopic(res.topic);
        setMessages(res.messages);
        setRunning(res.running);
      })
      .catch((err) => {
        if (closed) return;
        setChatError(err instanceof Error ? err.message : String(err));
      });

    const es = new EventSource(`${API_BASE}/api/topics/${encodeURIComponent(activeTopicId)}/events`);

    es.addEventListener("message", (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data) as ChatMessage;
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    });

    es.addEventListener("run_start", () => {
      setRunning(true);
      setStreamingText("");
      setLiveTools([]);
      setChatError(null);
    });

    es.addEventListener("delta", (ev) => {
      const { delta } = JSON.parse((ev as MessageEvent).data) as { delta: string };
      setStreamingText((prev) => prev + delta);
    });

    es.addEventListener("tool", (ev) => {
      const act = JSON.parse((ev as MessageEvent).data) as ToolActivity;
      setLiveTools((prev) => [...prev, act]);
    });

    es.addEventListener("state", (ev) => {
      const { topic: nextTopic } = JSON.parse((ev as MessageEvent).data) as { topic: TopicState };
      setTopic(nextTopic);
      void refreshSidebar();
    });

    es.addEventListener("done", (ev) => {
      const { message, topic: nextTopic } = JSON.parse((ev as MessageEvent).data) as {
        message: ChatMessage;
        topic: TopicState;
      };
      setRunning(false);
      setStreamingText("");
      setLiveTools([]);
      setTopic(nextTopic);
      setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
      void refreshSidebar();
    });

    es.addEventListener("run_error", (ev) => {
      const { error } = JSON.parse((ev as MessageEvent).data) as { error: string };
      setRunning(false);
      setStreamingText("");
      setLiveTools([]);
      setChatError(error);
    });

    return () => {
      closed = true;
      es.close();
    };
  }, [activeTopicId, refreshSidebar]);

  const handleToggleTheme = async () => {
    const nextTheme = settings.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    setSettings((prev) => ({ ...prev, theme: nextTheme }));
    try {
      await api.patchSettings({ theme: nextTheme });
    } catch {
      // Keep local theme switch even if sidecar write fails temporarily.
    }
  };

  const handleSaveSettings = async (patch: Partial<AppSettings>) => {
    const updated = await api.patchSettings(patch);
    setSettings(updated);
    document.documentElement.dataset.theme = updated.theme;
    await refreshSidebar();
  };

  const handleStartFromDraft = async () => {
    const text = draftText.trim();
    if (!text || startingDraft) return;
    setStartingDraft(true);
    setChatError(null);
    try {
      const selectedModel = draftModel || settings.defaultModel;
      const { topic: created } = await api.createTopic({
        title: deriveTopicTitle(text),
        subjectType: "auto",
        attachments: draftAttachments,
        model: selectedModel,
      });
      setDraftText("");
      setDraftAttachments([]);
      setDraftPathInputOpen(false);
      setDraftManualPath("");
      await refreshSidebar();
      setActiveTopicId(created.id);
      setTopic(created);
      setMessages([]);
      await api.sendChat(created.id, text);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingDraft(false);
    }
  };

  const handleDraftAttach = async (directory: boolean) => {
    const picked = await pickLocalPath(directory);
    if (picked) {
      setDraftAttachments((prev) => (prev.includes(picked) ? prev : [...prev, picked]));
      return;
    }
    setDraftPathInputOpen(true);
  };

  const handleDeleteTopic = async (id: string) => {
    await api.deleteTopic(id);
    await refreshSidebar();
    if (activeTopicId === id) {
      setActiveTopicId(null);
    }
  };

  const handleSend = async (text: string) => {
    if (!topic) return;
    setChatError(null);
    try {
      await api.sendChat(topic.id, text);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOverride = async (payload: Record<string, unknown>) => {
    if (!topic) return;
    setChatError(null);
    try {
      const { topic: updated } = await api.override(topic.id, payload);
      setTopic(updated);
      void refreshSidebar();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartDueReview = async (item: DueReviewItem) => {
    setActiveTopicId(item.topicId);
    try {
      const { topic: updated } = await api.override(item.topicId, {
        action: "start_review_node",
        nodeId: item.nodeId,
        triggerAgent: true,
      });
      setTopic(updated);
      void refreshSidebar();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const modelOptions =
    models.length > 0
      ? models.map((m) => ({ value: m.id, label: m.label }))
      : [{ value: settings.defaultModel, label: settings.defaultModel }];

  return (
    <div className={`app-shell ${railCollapsed ? "rail-collapsed" : ""}`}>
      <Sidebar
        collapsed={railCollapsed}
        onToggleCollapse={() => setRailCollapsed((c) => !c)}
        topics={topics}
        activeTopicId={activeTopicId}
        dueItems={dueItems}
        loading={loadingSidebar}
        theme={settings.theme}
        onSelectTopic={(id) => setActiveTopicId(id)}
        onDeleteTopic={handleDeleteTopic}
        onStartDueReview={handleStartDueReview}
        onOpenNewTopic={() => {
          setActiveTopicId(null);
          setChatError(null);
        }}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setShowSettings(true)}
      />

      <main className="workspace">
        {bootError && (
          <div className="error-banner" role="alert">
            <span>{bootError}</span>
            <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
              Coba Lagi
            </button>
          </div>
        )}

        {!topic ? (
          <div className="draft-chat-view">
            <div className="draft-center">
              <div className="draft-heading">
                <h1>Mau belajar apa hari ini?</h1>
                <p>
                  Langsung ketik topik atau pertanyaanmu. Agen mulai dari peta besar, memetakan pemahaman di
                  belakang layar, dan menyimpannya ke Vault Obsidian.
                </p>
              </div>

              {chatError && (
                <div className="error-banner" style={{ margin: 0 }} role="alert">
                  <span>{chatError}</span>
                  <button type="button" className="btn-ghost" onClick={() => setChatError(null)}>
                    Tutup
                  </button>
                </div>
              )}

              <div className="draft-composer-card">
                {draftAttachments.length > 0 && (
                  <div className="attachments-row">
                    {draftAttachments.map((filePath) => (
                      <span key={filePath} className="attachment-chip" title={filePath}>
                        <span>{filePath.split("/").pop() || filePath}</span>
                        <button
                          type="button"
                          aria-label={`Hapus lampiran ${filePath}`}
                          onClick={() =>
                            setDraftAttachments((prev) => prev.filter((p) => p !== filePath))
                          }
                        >
                          x
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {draftPathInputOpen && (
                  <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
                    <input
                      type="text"
                      value={draftManualPath}
                      onChange={(e) => setDraftManualPath(e.target.value)}
                      placeholder="/path/ke/file.pdf atau /mnt/workspace/repo"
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
                          const p = draftManualPath.trim();
                          if (p && !draftAttachments.includes(p)) {
                            setDraftAttachments((prev) => [...prev, p]);
                          }
                          setDraftManualPath("");
                          setDraftPathInputOpen(false);
                        } else if (e.key === "Escape") {
                          setDraftPathInputOpen(false);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        const p = draftManualPath.trim();
                        if (p && !draftAttachments.includes(p)) {
                          setDraftAttachments((prev) => [...prev, p]);
                        }
                        setDraftManualPath("");
                        setDraftPathInputOpen(false);
                      }}
                    >
                      Tambah
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => setDraftPathInputOpen(false)}
                    >
                      Batal
                    </button>
                  </div>
                )}

                <textarea
                  className="draft-textarea"
                  autoFocus
                  rows={3}
                  disabled={startingDraft}
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  placeholder="Tulis topik atau pertanyaan pertama di sini... (Enter untuk kirim, Shift+Enter baris baru)"
                  aria-label="Pesan belajar pertama"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleStartFromDraft();
                    }
                  }}
                />

                <div className="draft-composer-bar">
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={startingDraft}
                      onClick={() => void handleDraftAttach(false)}
                    >
                      + File
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={startingDraft}
                      onClick={() => void handleDraftAttach(true)}
                    >
                      + Folder
                    </button>
                    <div style={{ width: "220px" }}>
                      <Select
                        compact
                        ariaLabel="Pilih model agy"
                        value={draftModel || settings.defaultModel}
                        options={modelOptions}
                        onChange={(m) => setDraftModel(m)}
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn-primary"
                    style={{ width: "auto", minWidth: "96px" }}
                    disabled={startingDraft || !draftText.trim()}
                    onClick={() => void handleStartFromDraft()}
                  >
                    {startingDraft ? "Memulai..." : "Kirim"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            <header className="topbar">
              <div className="topbar-title-group">
                <h1 className="topbar-title">{topic.title}</h1>
                <div style={{ width: "210px" }}>
                  <Select
                    compact
                    ariaLabel="Ganti model agy untuk sesi ini"
                    disabled={running}
                    value={topic.model || settings.defaultModel}
                    options={modelOptions}
                    onChange={(model) => void handleOverride({ action: "set_model", model })}
                  />
                </div>
              </div>

              <button
                type="button"
                className="btn-ghost"
                aria-expanded={graphOpen}
                onClick={() => setGraphOpen((open) => !open)}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="3.25" r="1.75" stroke="currentColor" strokeWidth="1.4" />
                  <circle cx="3.75" cy="12.25" r="1.75" stroke="currentColor" strokeWidth="1.4" />
                  <circle cx="12.25" cy="12.25" r="1.75" stroke="currentColor" strokeWidth="1.4" />
                  <path
                    d="M7 4.75L4.6 10.6M9 4.75L11.4 10.6"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                </svg>
                <span>{graphOpen ? "Sembunyikan Graph" : `Tampilkan Graph (${topic.nodes.length})`}</span>
              </button>
            </header>

            <div ref={splitRef} className={`split-pane ${graphOpen ? "" : "chat-only"}`}>
              <div
                className="split-chat-slot"
                style={graphOpen ? { width: `${100 - graphWidthPct}%` } : undefined}
              >
                <ChatPanel
                  topic={topic}
                  messages={messages}
                  running={running}
                  streamingText={streamingText}
                  liveTools={liveTools}
                  error={chatError}
                  onDismissError={() => setChatError(null)}
                  onSend={handleSend}
                  onCancel={() => void api.cancelRun(topic.id)}
                  onSkipActive={() => void handleOverride({ action: "skip_node", triggerAgent: true })}
                  onRevealNext={() => void handleOverride({ action: "reveal_next", triggerAgent: true })}
                  onStartPractice={() => void handleOverride({ action: "start_practice", triggerAgent: true })}
                  onRevealHint={() => void handleOverride({ action: "reveal_hint" })}
                  onAddAttachment={(p) => void handleOverride({ action: "add_attachment", path: p })}
                  onRemoveAttachment={(p) => void handleOverride({ action: "remove_attachment", path: p })}
                />
              </div>

              {graphOpen && (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Geser untuk mengatur rasio Chat dan Knowledge Graph"
                    tabIndex={0}
                    className={`split-resizer ${resizingSplit ? "dragging" : ""}`}
                    onMouseDown={() => setResizingSplit(true)}
                    onDoubleClick={() => setGraphWidthPct(42)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft") setGraphWidthPct((w) => Math.min(68, w + 4));
                      if (e.key === "ArrowRight") setGraphWidthPct((w) => Math.max(22, w - 4));
                    }}
                  />
                  <div className="split-graph-slot" style={{ width: `${graphWidthPct}%` }}>
                    <GraphPanel
                      topic={topic}
                      running={running}
                      onChangeMode={(graphMode: GraphMode) =>
                        void handleOverride({ action: "set_graph_mode", graphMode })
                      }
                      onFocusNode={(nodeId) => void handleOverride({ action: "select_node", nodeId })}
                      onDeepdiveNode={(nodeId) =>
                        void handleOverride({ action: "deepdive_node", nodeId, triggerAgent: true })
                      }
                      onSkipNode={(nodeId) =>
                        void handleOverride({ action: "skip_node", nodeId, triggerAgent: true })
                      }
                      onMinimize={() => setGraphOpen(false)}
                    />
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </main>

      {showSettings && (
        <SettingsModal
          settings={settings}
          models={models}
          onRefreshModels={async () => {
            const res = await api.listModels(true);
            setModels(res.models);
          }}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
