import { useCallback, useEffect, useState } from "react";
import type {
  AgyModelInfo,
  AppSettings,
  ChatMessage,
  DueReviewItem,
  GraphMode,
  Phase,
  SubjectType,
  ToolActivity,
  TopicState,
  TopicSummary,
} from "../core/types.ts";
import { API_BASE, api } from "./api.ts";
import { ChatPanel } from "./components/ChatPanel.tsx";
import { GraphPanel } from "./components/GraphPanel.tsx";
import { NewTopicModal } from "./components/NewTopicModal.tsx";
import { PhaseBar } from "./components/PhaseBar.tsx";
import { SettingsModal } from "./components/SettingsModal.tsx";
import { Sidebar } from "./components/Sidebar.tsx";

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

  const [showNewModal, setShowNewModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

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
        if (tRes.topics.length > 0) {
          setActiveTopicId((prev) => prev ?? tRes.topics[0].id);
        }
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

  const handleCreateTopic = async (payload: {
    title: string;
    goal: string;
    subjectType: SubjectType;
    attachments: string[];
    model: string;
    autoStart: boolean;
  }) => {
    const { topic: created } = await api.createTopic(payload);
    await refreshSidebar();
    setActiveTopicId(created.id);
    setTopic(created);
    setMessages([]);
    setShowNewModal(false);

    if (payload.autoStart) {
      const goalSuffix = payload.goal ? ` Tujuanku: ${payload.goal}.` : "";
      await api.sendChat(
        created.id,
        `Mulai fase Orient untuk topik "${created.title}".${goalSuffix} Beri peta besarnya dulu (apa ini, masalah apa yang dipecahkan, dan bedanya dengan konsep terkait), lalu susun peta konsep awalnya.`,
      );
    }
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
        onOpenNewTopic={() => setShowNewModal(true)}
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
          <div className="empty-pane">
            <h1>BelajarHarness</h1>
            <p>
              Mulai dari peta besar, eksplorasi bebas tanpa ujian mendadak, buka konsep bertahap, lalu kunci
              pemahaman lewat Practice dan Spaced Recall yang langsung tersimpan ke Vault Obsidian.
            </p>
            <div style={{ display: "flex", gap: "10px", marginTop: "6px" }}>
              <button
                type="button"
                className="btn-primary"
                style={{ width: "auto" }}
                onClick={() => setShowNewModal(true)}
              >
                Mulai Topik Belajar Pertama
              </button>
              <button type="button" className="btn-secondary" onClick={() => setShowSettings(true)}>
                Pilih Model agy
              </button>
            </div>
          </div>
        ) : (
          <>
            <header className="topbar">
              <div className="topbar-title-group">
                {railCollapsed && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setRailCollapsed(false)}
                    aria-label="Buka sidebar topik"
                  >
                    =
                  </button>
                )}
                <h1 className="topbar-title">{topic.title}</h1>
                <span className="topbar-model">{topic.model || settings.defaultModel}</span>
              </div>

              <PhaseBar
                currentPhase={topic.phase}
                disabled={running}
                onSelectPhase={(phase: Phase) => void handleOverride({ action: "set_phase", phase })}
              />
            </header>

            <div className="split-pane">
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
              />
            </div>
          </>
        )}
      </main>

      {showNewModal && (
        <NewTopicModal
          models={models}
          defaultModel={settings.defaultModel}
          onClose={() => setShowNewModal(false)}
          onCreate={handleCreateTopic}
        />
      )}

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
