import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgyModelInfo,
  AppSettings,
  ChatMessage,
  ConceptNode,
  DueReviewItem,
  GlobalKnowledgeGraph,
  GraphMode,
  ToolActivity,
  TopicState,
  TopicSummary,
} from "../core/types.ts";
import { API_BASE, api } from "./api.ts";
import { ChatComposer } from "./components/ChatComposer.tsx";
import { ChatPanel } from "./components/ChatPanel.tsx";
import { ConstellationGraph } from "./components/ConstellationGraph.tsx";
import { GraphPanel } from "./components/GraphPanel.tsx";
import { SettingsModal, type ChatWidthPreset } from "./components/SettingsModal.tsx";
import { Sidebar } from "./components/Sidebar.tsx";

const CHAT_WIDTH_CSS: Record<ChatWidthPreset, string> = {
  compact: "680px",
  medium: "860px",
  wide: "100%",
};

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

function loadChatWidthPreset(): ChatWidthPreset {
  try {
    const saved = localStorage.getItem("belajar-harness:chat-width");
    if (saved === "compact" || saved === "medium" || saved === "wide") return saved;
  } catch {
    // Ignore storage restriction
  }
  return "medium";
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>({
    vaultDir: "/home/aru-rajaiblis/Media/AgentMemory/008 - LearnHarness",
    defaultModel: "gemini-4-neon-high",
    theme: "dark",
    sourcePolicy: "search_first",
  });
  const [models, setModels] = useState<AgyModelInfo[]>([]);
  const [topics, setTopics] = useState<TopicSummary[]>([]);
  const [globalGraph, setGlobalGraph] = useState<GlobalKnowledgeGraph>({
    nodes: [],
    edges: [],
    updatedAt: "",
  });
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

  // Draft new-chat state
  const [draftAttachments, setDraftAttachments] = useState<string[]>([]);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [startingDraft, setStartingDraft] = useState(false);

  const [showSettings, setShowSettings] = useState(false);

  // Adjustable chat column width (Ringkas / Sedang / Lebar)
  const [chatWidth, setChatWidth] = useState<ChatWidthPreset>(loadChatWidthPreset);

  // Resizable & minimizable Knowledge Graph pane
  const [graphOpen, setGraphOpen] = useState(true);
  const [graphWidthPct, setGraphWidthPct] = useState(42);
  const [resizingSplit, setResizingSplit] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  const updateChatWidth = (next: ChatWidthPreset) => {
    setChatWidth(next);
    try {
      localStorage.setItem("belajar-harness:chat-width", next);
    } catch {
      // Ignore storage restriction
    }
  };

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
    const [tRes, dRes, gRes] = await Promise.all([
      api.listTopics(),
      api.listDue(),
      api.getVaultGraph(),
    ]);
    setTopics(tRes.topics);
    setDueItems(dRes.items);
    setGlobalGraph(gRes.graph);
  }, []);

  // Boot: load settings, models, topics, and due reviews
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        setLoadingSidebar(true);
        const [s, mRes, tRes, dRes, gRes] = await Promise.all([
          api.getSettings(),
          api.listModels(),
          api.listTopics(),
          api.listDue(),
          api.getVaultGraph(),
        ]);
        if (!active) return;
        setSettings(s);
        document.documentElement.dataset.theme = s.theme;
        setModels(mRes.models);
        setTopics(tRes.topics);
        setDueItems(dRes.items);
        setGlobalGraph(gRes.graph);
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

  const handleSaveSettings = async (patch: Partial<AppSettings>, nextWidth: ChatWidthPreset) => {
    const updated = await api.patchSettings(patch);
    setSettings(updated);
    document.documentElement.dataset.theme = updated.theme;
    updateChatWidth(nextWidth);
    await refreshSidebar();
  };

  const handleStartFromDraft = async (text: string) => {
    if (!text.trim() || startingDraft) return;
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
      setDraftAttachments([]);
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
    try {
      let targetSessionId = item.topicId;
      if (!targetSessionId || !topics.some((t) => t.id === targetSessionId)) {
        const { topic: created } = await api.createTopic({
          title: `Review: ${item.nodeTitle}`,
          model: settings.defaultModel,
          focusNodeIds: [item.nodeId],
          activeNodeId: item.nodeId,
        });
        targetSessionId = created.id;
      }
      setActiveTopicId(targetSessionId);
      const { topic: updated } = await api.override(targetSessionId, {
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

  const handleSelectConstellationNode = async (node: ConceptNode) => {
    // Open the most recent existing session that touched this node, or spin up a fresh session focused on it.
    const existingSession = topics.find((t) => node.sessionIds.includes(t.id));
    if (existingSession) {
      setActiveTopicId(existingSession.id);
      try {
        const { topic: updated } = await api.override(existingSession.id, {
          action: "select_node",
          nodeId: node.id,
        });
        setTopic(updated);
      } catch {
        // Opening session still succeeds.
      }
      return;
    }

    try {
      const { topic: created } = await api.createTopic({
        title: node.title,
        model: draftModel || settings.defaultModel,
        focusNodeIds: [node.id],
        activeNodeId: node.id,
      });
      await refreshSidebar();
      setActiveTopicId(created.id);
      setTopic(created);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectConstellationCluster = async (clusterName: string, nodeIds: string[]) => {
    const idSet = new Set(nodeIds);
    const matchingNode = globalGraph.nodes.find((n) => idSet.has(n.id) && n.sessionIds.length > 0);
    const existingSession = matchingNode
      ? topics.find((t) => matchingNode.sessionIds.includes(t.id))
      : undefined;
    if (existingSession) {
      setActiveTopicId(existingSession.id);
      return;
    }
    try {
      const { topic: created } = await api.createTopic({
        title: clusterName,
        model: draftModel || settings.defaultModel,
        focusNodeIds: nodeIds,
        activeNodeId: nodeIds[0],
      });
      await refreshSidebar();
      setActiveTopicId(created.id);
      setTopic(created);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    }
  };

  const hasConstellation = globalGraph.nodes.length > 0;

  const modelOptions =
    models.length > 0
      ? models.map((m) => ({ value: m.id, label: m.label }))
      : [{ value: settings.defaultModel, label: settings.defaultModel }];

  return (
    <div
      className={`app-shell ${railCollapsed ? "rail-collapsed" : ""}`}
      style={{ ["--chat-max-width" as string]: CHAT_WIDTH_CSS[chatWidth] }}
    >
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
          hasConstellation ? (
            <div className="home-constellation-view">
              <ConstellationGraph
                graph={globalGraph}
                theme={settings.theme}
                onSelectNode={(node) => void handleSelectConstellationNode(node)}
                onSelectCluster={(name, ids) => void handleSelectConstellationCluster(name, ids)}
              />

              <div className="home-constellation-composer">
                {chatError && (
                  <div className="error-banner" style={{ margin: "0 0 10px" }} role="alert">
                    <span>{chatError}</span>
                    <button type="button" className="btn-ghost" onClick={() => setChatError(null)}>
                      Tutup
                    </button>
                  </div>
                )}

                <ChatComposer
                  autoFocus
                  placeholder="Mau belajar apa?"
                  disabled={startingDraft}
                  attachments={draftAttachments}
                  model={draftModel || settings.defaultModel}
                  modelOptions={modelOptions}
                  onSend={(text) => void handleStartFromDraft(text)}
                  onAddAttachment={(p) =>
                    setDraftAttachments((prev) => (prev.includes(p) ? prev : [...prev, p]))
                  }
                  onRemoveAttachment={(p) =>
                    setDraftAttachments((prev) => prev.filter((x) => x !== p))
                  }
                  onChangeModel={(m) => setDraftModel(m)}
                />
              </div>
            </div>
          ) : (
            <div className="draft-chat-view">
              <div className="draft-center">
                <div className="draft-heading">
                  <h1>Mau belajar apa hari ini?</h1>
                  <p>
                    Langsung ketik topik atau pertanyaanmu. Peta konstelasi pengetahuanmu akan tumbuh di
                    halaman ini dan tersimpan otomatis ke Vault Obsidian.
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

                <ChatComposer
                  autoFocus
                  placeholder="Tulis topik atau pertanyaan pertama..."
                  disabled={startingDraft}
                  attachments={draftAttachments}
                  model={draftModel || settings.defaultModel}
                  modelOptions={modelOptions}
                  onSend={(text) => void handleStartFromDraft(text)}
                  onAddAttachment={(p) =>
                    setDraftAttachments((prev) => (prev.includes(p) ? prev : [...prev, p]))
                  }
                  onRemoveAttachment={(p) =>
                    setDraftAttachments((prev) => prev.filter((x) => x !== p))
                  }
                  onChangeModel={(m) => setDraftModel(m)}
                />
              </div>
            </div>
          )
        ) : (
          <div className="session-view">
            {!graphOpen && (
              <button
                type="button"
                className="floating-graph-btn"
                aria-expanded={false}
                aria-label="Tampilkan Knowledge Graph"
                title={`Tampilkan Graph (${topic.nodes.length})`}
                onClick={() => setGraphOpen(true)}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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
              </button>
            )}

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
                  model={topic.model || settings.defaultModel}
                  modelOptions={modelOptions}
                  onDismissError={() => setChatError(null)}
                  onSend={handleSend}
                  onCancel={() => void api.cancelRun(topic.id)}
                  onSkipActive={() => void handleOverride({ action: "skip_node", triggerAgent: true })}
                  onRevealNext={() => void handleOverride({ action: "reveal_next", triggerAgent: true })}
                  onStartPractice={() => void handleOverride({ action: "start_practice", triggerAgent: true })}
                  onRevealHint={() => void handleOverride({ action: "reveal_hint" })}
                  onAddAttachment={(p) => void handleOverride({ action: "add_attachment", path: p })}
                  onRemoveAttachment={(p) => void handleOverride({ action: "remove_attachment", path: p })}
                  onChangeModel={(model) => void handleOverride({ action: "set_model", model })}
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
          </div>
        )}
      </main>

      {showSettings && (
        <SettingsModal
          settings={settings}
          chatWidth={chatWidth}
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
