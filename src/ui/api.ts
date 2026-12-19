import type {
  AppSettings,
  ChatMessage,
  EngineDescriptor,
  EngineId,
  GlobalKnowledgeGraph,
  ModelInfo,
  SubjectType,
  TopicState,
  TopicSummary,
} from "../core/types.ts";

export interface VaultGraphResponse {
  graph: GlobalKnowledgeGraph;
  sessions: Array<{ id: string; title: string; updatedAt: string }>;
}

// In Vite dev we proxy /api -> 127.0.0.1:47821; in Tauri production webview we hit localhost sidecar directly.
export const API_BASE =
  typeof window !== "undefined" && window.location.protocol.startsWith("http") && window.location.port === "1420"
    ? ""
    : "http://127.0.0.1:47821";

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${url}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error || `Request gagal (${res.status})`));
  }
  return data as T;
}

export const api = {
  health: () => reqJson<{ ok: boolean; vaultDir: string }>("/api/health"),
  getSettings: () => reqJson<AppSettings>("/api/settings"),
  patchSettings: (patch: Partial<AppSettings>) =>
    reqJson<AppSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),
  listEngines: () => reqJson<{ engines: EngineDescriptor[] }>("/api/engines"),
  listModels: (engine?: EngineId, refresh = false) => {
    const params = new URLSearchParams();
    if (engine) params.set("engine", engine);
    if (refresh) params.set("refresh", "1");
    const qs = params.toString();
    return reqJson<{ models: ModelInfo[]; engine: EngineId }>(
      `/api/models${qs ? `?${qs}` : ""}`,
    );
  },
  listTopics: () => reqJson<{ topics: TopicSummary[] }>("/api/topics"),
  getVaultGraph: () => reqJson<VaultGraphResponse>("/api/graph"),
  createTopic: (payload: {
    title: string;
    goal?: string;
    subjectType?: SubjectType;
    attachments?: string[];
    model?: string;
    engine?: EngineId;
    focusNodeIds?: string[];
    activeNodeId?: string;
  }) => reqJson<{ topic: TopicState }>("/api/topics", { method: "POST", body: JSON.stringify(payload) }),
  getTopic: (id: string) =>
    reqJson<{ topic: TopicState; messages: ChatMessage[]; running: boolean }>(`/api/topics/${encodeURIComponent(id)}`),
  deleteTopic: (id: string) =>
    reqJson<{ deleted: boolean }>(`/api/topics/${encodeURIComponent(id)}`, { method: "DELETE" }),
  sendChat: (id: string, message: string) =>
    reqJson<{ accepted: boolean }>(`/api/topics/${encodeURIComponent(id)}/chat`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  cancelRun: (id: string) =>
    reqJson<{ cancelled: boolean }>(`/api/topics/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  override: (id: string, payload: Record<string, unknown>) =>
    reqJson<{ topic: TopicState }>(`/api/topics/${encodeURIComponent(id)}/override`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

export async function pickLocalPath(directory: boolean): Promise<string | null> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory, multiple: false });
      return typeof selected === "string" ? selected : null;
    } catch {
      return null;
    }
  }
  return null;
}
