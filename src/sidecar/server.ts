import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { revealNextNodeInSlice, sliceGraphForSession, slugify } from "../core/graph.ts";
import type {
  ChatMessage,
  CompactionConfig,
  EngineId,
  GraphMode,
  Phase,
  SubjectType,
  TopicState,
} from "../core/types.ts";
import { checkCompactionTrigger, summarizeThread } from "./compaction.ts";
import { getEngine, hasEngine, listEngineDescriptors, listEngines } from "./engines/index.ts";
import { HarnessMcpHandler } from "./mcp-server.ts";
import { buildTurnPrompt } from "./prompt-builder.ts";
import { DEFAULT_VAULT_DIR, VaultStore } from "./vault-store.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const RUNTIME_ROOT = path.join(REPO_ROOT, ".runtime");
const PORT = Number(process.env.PORT || 47821);

function engineWorkspaceDir(engineId: EngineId): string {
  return path.join(RUNTIME_ROOT, `${engineId}-workspace`);
}

const store = new VaultStore(DEFAULT_VAULT_DIR);

const sseClients = new Map<string, Set<ServerResponse>>();
const activeRuns = new Map<string, AbortController>();
const pendingOverrideNotices = new Map<string, string[]>();

function broadcast(topicId: string, event: string, payload: unknown): void {
  const clients = sseClients.get(topicId);
  if (!clients || clients.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(frame);
    } catch {
      clients.delete(res);
    }
  }
}

const mcpHandler = new HarnessMcpHandler(store, (topic, reason) => {
  broadcast(topic.id, "state", { topic, reason });
});

function setCors(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  setCors(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
      if (data.length > 2_000_000) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function queueOverrideNotice(topicId: string, note: string): void {
  const list = pendingOverrideNotices.get(topicId) ?? [];
  list.push(note);
  pendingOverrideNotices.set(topicId, list);
}

function consumeOverrideNotices(topicId: string): string | undefined {
  const list = pendingOverrideNotices.get(topicId);
  if (!list || list.length === 0) return undefined;
  pendingOverrideNotices.delete(topicId);
  return list.join(" | ");
}

function isShortPassiveReply(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length <= 24) {
    return /^(ok|oke|paham|lanjut|next|gas|siap|ngerti|iya|ya|sip|mantap|continue|got it|makes sense)[.!?]*$/.test(
      t,
    );
  }
  return false;
}

async function maybeCompactThread(
  sessionId: string,
  priorMessages: ChatMessage[],
  signal: AbortSignal,
): Promise<void> {
  const session = store.getSession(sessionId);
  if (!session) return;
  const settings = store.loadSettings();
  const config = settings.compaction;
  const trigger = checkCompactionTrigger(session, priorMessages, config);
  if (!trigger.shouldCompact) return;

  const topic = store.getTopic(sessionId);
  if (!topic) return;
  const adapter = getEngine(settings.engine);
  const baseModel =
    topic.engine === settings.engine && topic.model
      ? topic.model
      : settings.modelsByEngine[settings.engine] ?? adapter.defaultModel;
  const summaryModel = config.summarizerModel ?? baseModel;
  const activeNode = topic.nodes.find((n) => n.id === topic.activeNodeId);
  const sourceNotes =
    config.readContext === "sidecar"
      ? store.searchLearningVault([topic.title, activeNode?.title].filter(Boolean).join(" "))
      : [];
  const pendingMessages = priorMessages.slice(Math.max(0, session.compactedMessageCount));

  broadcast(sessionId, "tool", {
    name: "compact_thread",
    summary: "Merangkum riwayat percakapan agar konteks tetap ringkas",
  });
  const result = await summarizeThread(
    {
      topic,
      existingSummary: topic.threadSummary,
      messages: pendingMessages,
      config,
      sourceNotes,
    },
    {
      runPrompt: (prompt, promptSignal) =>
        adapter.runPrompt({
          workspaceDir: engineWorkspaceDir(adapter.id),
          mcpPort: PORT,
          model: summaryModel,
          prompt,
          signal: promptSignal,
        }),
    },
    signal,
  );
  if (!result) return;

  const latest = store.getSession(sessionId);
  if (!latest) return;
  latest.threadSummary = result.summary;
  latest.compactedMessageCount = priorMessages.length;
  latest.compactedAt = new Date().toISOString();
  latest.compactionCount = latest.compactionCount + 1;
  latest.engineSessionIds = {};
  store.saveSession(latest);
  broadcast(sessionId, "state", {
    topic: store.getTopic(sessionId)!,
    reason: `Thread diringkas (${result.strategy})`,
  });
}

async function handleChatTurn(sessionId: string, message: string): Promise<void> {
  const session = store.getSession(sessionId);
  if (!session) throw new Error("Sesi tidak ditemukan");

  if (activeRuns.has(sessionId)) {
    throw new Error("Masih ada respons agen yang sedang berjalan untuk sesi ini.");
  }

  if (session.phase === "map_deepen") {
    if (isShortPassiveReply(message)) {
      session.passiveStreak += 1;
    } else {
      session.passiveStreak = 0;
    }
    store.saveSession(session);
  }

  const priorMessages = store.getMessages(sessionId);
  const userMsg: ChatMessage = {
    id: crypto.randomUUID(),
    role: "user",
    content: message,
    phase: session.phase,
    createdAt: new Date().toISOString(),
  };
  store.appendMessage(sessionId, userMsg);
  broadcast(sessionId, "message", userMsg);

  const controller = new AbortController();
  activeRuns.set(sessionId, controller);
  broadcast(sessionId, "run_start", { topicId: sessionId });

  void (async () => {
    try {
      await maybeCompactThread(sessionId, priorMessages, controller.signal).catch(() => {
        // Compaction never blocks the user's actual chat turn.
      });

      const hydratedBefore = store.getTopic(sessionId)!;
      const globalGraph = store.getGraph();
      const settings = store.loadSettings();
      const engine: EngineId = settings.engine;
      const adapter = getEngine(engine);
      const overrideNotice = consumeOverrideNotices(sessionId);
      const fullPrompt = buildTurnPrompt(
        hydratedBefore,
        globalGraph,
        message,
        overrideNotice,
        settings.sourcePolicy,
        adapter.toolNames,
      );
      const engineDefaultModel =
        settings.modelsByEngine[engine] ?? adapter.defaultModel;
      let effectiveModel = engineDefaultModel;
      const latestSessionBeforeTurn = store.getSession(sessionId) ?? session;
      if (latestSessionBeforeTurn.engine === engine && latestSessionBeforeTurn.model) {
        effectiveModel = latestSessionBeforeTurn.model;
      } else if (latestSessionBeforeTurn.engine !== engine) {
        latestSessionBeforeTurn.engine = engine;
        latestSessionBeforeTurn.model = engineDefaultModel;
        store.saveSession(latestSessionBeforeTurn);
      }

      const result = await adapter.runTurn({
        workspaceDir: engineWorkspaceDir(adapter.id),
        mcpPort: PORT,
        sessionId: hydratedBefore.engineSessionIds[adapter.id] ?? null,
        title: hydratedBefore.title,
        attachments: hydratedBefore.attachments,
        prompt: fullPrompt,
        model: effectiveModel,
        signal: controller.signal,
        onDelta: (delta) => broadcast(sessionId, "delta", { delta }),
        onToolActivity: (activity) => broadcast(sessionId, "tool", activity),
      });

      const latestSession = store.getSession(sessionId) ?? latestSessionBeforeTurn;
      if (result.sessionId && latestSession.engineSessionIds[adapter.id] !== result.sessionId) {
        latestSession.engineSessionIds = {
          ...latestSession.engineSessionIds,
          [adapter.id]: result.sessionId,
        };
        store.saveSession(latestSession);
      }

      const latestHydrated = store.getTopic(sessionId) ?? hydratedBefore;
      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: result.text || "(Tidak ada teks balasan dari agen.)",
        phase: latestHydrated.phase,
        createdAt: new Date().toISOString(),
        toolEvents: result.toolEvents,
      };
      store.appendMessage(sessionId, assistantMsg);
      broadcast(sessionId, "done", { message: assistantMsg, topic: latestHydrated });
    } catch (err) {
      const errorText = err instanceof Error ? err.message : String(err);
      broadcast(sessionId, "run_error", { error: errorText });
    } finally {
      activeRuns.delete(sessionId);
    }
  })();
}

function applyManualOverride(sessionId: string, body: Record<string, unknown>): {
  topic: TopicState;
  notice?: string;
  autoPrompt?: string;
} {
  const session = store.getSession(sessionId);
  if (!session) throw new Error("Sesi tidak ditemukan");

  const action = String(body.action || "");
  const now = new Date().toISOString();

  switch (action) {
    case "set_phase": {
      const phase = String(body.phase || "") as Phase;
      session.phase = phase;
      if (phase === "practice" || phase === "retain") session.graphMode = "full";
      if (phase === "map_deepen") session.graphMode = "journey";
      store.saveSession(session);
      const notice = `User manually switched phase to "${phase}"`;
      queueOverrideNotice(session.id, notice);
      return { topic: store.getTopic(session.id)!, notice };
    }

    case "set_graph_mode": {
      session.graphMode = body.graphMode === "full" ? ("full" as GraphMode) : ("journey" as GraphMode);
      store.saveSession(session);
      return { topic: store.getTopic(session.id)! };
    }

    case "select_node": {
      const nodeId = slugify(String(body.nodeId || ""));
      const graph = store.getGraph();
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node tidak ditemukan di Global Graph");
      node.revealed = true;
      if (node.status === "unseen") node.status = "in-progress";
      if (!node.sessionIds.includes(session.id)) node.sessionIds.push(session.id);
      node.updatedAt = now;
      if (!session.focusNodeIds.includes(node.id)) session.focusNodeIds.push(node.id);
      session.activeNodeId = node.id;
      store.saveGraph(graph);
      store.saveSession(session);
      const notice = `User selected node "${node.id}" (${node.title})`;
      queueOverrideNotice(session.id, notice);
      return { topic: store.getTopic(session.id)!, notice };
    }

    case "skip_node": {
      const nodeId = slugify(String(body.nodeId || session.activeNodeId || ""));
      const graph = store.getGraph();
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node aktif tidak ditemukan untuk di-skip");
      node.status = "skipped";
      node.revealed = true;
      node.updatedAt = now;
      const slice = sliceGraphForSession(graph, session);
      const next = revealNextNodeInSlice(slice.nodes, slice.edges, node.id);
      if (next) {
        const nextGlobal = graph.nodes.find((n) => n.id === next.id)!;
        nextGlobal.revealed = true;
        if (nextGlobal.status === "unseen") nextGlobal.status = "in-progress";
        nextGlobal.updatedAt = now;
        session.activeNodeId = nextGlobal.id;
      }
      store.saveGraph(graph);
      store.saveSession(session);
      const notice = `User skipped node "${node.id}" (${node.title})${next ? ` and moved to "${next.id}" (${next.title})` : ""}`;
      queueOverrideNotice(session.id, notice);
      return {
        topic: store.getTopic(session.id)!,
        notice,
        autoPrompt: next
          ? `Aku sudah paham dan skip konsep "${node.title}". Langsung lanjut bahas "${next.title}".`
          : `Aku skip konsep "${node.title}". Semua konsep utama sudah dilewati, mari siap-siap masuk Practice.`,
      };
    }

    case "deepdive_node": {
      const nodeId = slugify(String(body.nodeId || session.activeNodeId || ""));
      const graph = store.getGraph();
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node tidak ditemukan");
      node.revealed = true;
      if (node.status === "unseen") node.status = "in-progress";
      if (!node.sessionIds.includes(session.id)) node.sessionIds.push(session.id);
      node.updatedAt = now;
      if (!session.focusNodeIds.includes(node.id)) session.focusNodeIds.push(node.id);
      session.activeNodeId = node.id;
      session.graphMode = "full";
      store.saveGraph(graph);
      store.saveSession(session);
      const notice = `User requested deepdive on "${node.id}" (${node.title})`;
      queueOverrideNotice(session.id, notice);
      return {
        topic: store.getTopic(session.id)!,
        notice,
        autoPrompt: `Ayo kita deepdive lebih dalam pada konsep "${node.title}" dan hubungannya dengan konsep lain di graph.`,
      };
    }

    case "reveal_next": {
      const graph = store.getGraph();
      const slice = sliceGraphForSession(graph, session);
      const next = revealNextNodeInSlice(slice.nodes, slice.edges, session.activeNodeId);
      if (next) {
        const nextGlobal = graph.nodes.find((n) => n.id === next.id)!;
        nextGlobal.revealed = true;
        if (nextGlobal.status === "unseen") nextGlobal.status = "in-progress";
        if (!nextGlobal.sessionIds.includes(session.id)) nextGlobal.sessionIds.push(session.id);
        nextGlobal.updatedAt = now;
        if (!session.focusNodeIds.includes(nextGlobal.id)) session.focusNodeIds.push(nextGlobal.id);
        session.activeNodeId = nextGlobal.id;
        session.phase = "map_deepen";
        store.saveGraph(graph);
        store.saveSession(session);
        const notice = `User clicked reveal_next -> now focusing "${nextGlobal.id}" (${nextGlobal.title})`;
        queueOverrideNotice(session.id, notice);
        return {
          topic: store.getTopic(session.id)!,
          notice,
          autoPrompt: `Lanjut buka dan jelaskan konsep berikutnya: "${nextGlobal.title}".`,
        };
      }
      return { topic: store.getTopic(session.id)! };
    }

    case "start_practice": {
      session.phase = "practice";
      session.graphMode = "full";
      store.saveSession(session);
      const graph = store.getGraph();
      const activeNode = graph.nodes.find((n) => n.id === session.activeNodeId);
      const notice = `User clicked Start Practice${activeNode ? ` (focusing ${activeNode.id})` : ""}`;
      queueOverrideNotice(session.id, notice);
      return {
        topic: store.getTopic(session.id)!,
        notice,
        autoPrompt: activeNode
          ? `Ayo masuk fase Lock-in Practice untuk menguji pemahamanku, mulai dari "${activeNode.title}".`
          : `Ayo masuk fase Lock-in Practice untuk menguji pemahamanku pada topik ini.`,
      };
    }

    case "start_review_node": {
      const nodeId = slugify(String(body.nodeId || ""));
      const graph = store.getGraph();
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node review tidak ditemukan");
      session.phase = "practice";
      session.graphMode = "full";
      session.activeNodeId = node.id;
      if (!session.focusNodeIds.includes(node.id)) session.focusNodeIds.push(node.id);
      store.saveSession(session);
      const notice = `User opened Spaced Recall review for due node "${node.id}" (${node.title}, recallStage=${node.recallStage})`;
      queueOverrideNotice(session.id, notice);
      return {
        topic: store.getTopic(session.id)!,
        notice,
        autoPrompt: `Waktunya Spaced Recall untuk konsep "${node.title}". Berikan satu tantangan Practice baru (jangan beri tahu jawabannya) untuk mengecek apakah pemahamanku masih kuat.`,
      };
    }

    case "reveal_hint": {
      if (session.practice && session.practice.hintsRevealed < session.practice.hints.length) {
        session.practice.hintsRevealed += 1;
        store.saveSession(session);
      }
      return { topic: store.getTopic(session.id)! };
    }

    case "set_model": {
      session.model = typeof body.model === "string" && body.model ? body.model : null;
      session.engine = store.loadSettings().engine;
      store.saveSession(session);
      return { topic: store.getTopic(session.id)! };
    }

    case "add_attachment": {
      const filePath = String(body.path || "").trim();
      if (filePath && !session.attachments.includes(filePath)) {
        session.attachments.push(filePath);
        store.saveSession(session);
        queueOverrideNotice(session.id, `User attached local source: ${filePath}`);
      }
      return { topic: store.getTopic(session.id)! };
    }

    case "remove_attachment": {
      const filePath = String(body.path || "").trim();
      session.attachments = session.attachments.filter((p) => p !== filePath);
      store.saveSession(session);
      return { topic: store.getTopic(session.id)! };
    }

    default:
      throw new Error(`Unknown override action: ${action}`);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    setCors(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    const pathname = url.pathname;

    if (pathname === "/mcp") {
      const rawBody = await readBody(req);
      await mcpHandler.handleHttp(req, res, rawBody);
      return;
    }

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, { ok: true, port: PORT, vaultDir: store.getVaultDir() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/settings") {
      sendJson(res, 200, store.loadSettings());
      return;
    }
    if (req.method === "PATCH" && pathname === "/api/settings") {
      const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
      const engine =
        typeof body.engine === "string" && hasEngine(body.engine) ? body.engine : undefined;
      const updated = store.saveSettings({
        vaultDir: typeof body.vaultDir === "string" ? body.vaultDir : undefined,
        engine,
        modelsByEngine:
          body.modelsByEngine &&
          typeof body.modelsByEngine === "object" &&
          !Array.isArray(body.modelsByEngine)
            ? (body.modelsByEngine as Record<string, string>)
            : undefined,
        compaction:
          body.compaction &&
          typeof body.compaction === "object" &&
          !Array.isArray(body.compaction)
            ? (body.compaction as CompactionConfig)
            : undefined,
        theme: body.theme === "light" || body.theme === "dark" ? body.theme : undefined,
        sourcePolicy:
          body.sourcePolicy === "search_first" ||
          body.sourcePolicy === "vault_only" ||
          body.sourcePolicy === "auto"
            ? body.sourcePolicy
            : undefined,
      });
      sendJson(res, 200, updated);
      return;
    }

    if (req.method === "GET" && pathname === "/api/engines") {
      sendJson(res, 200, { engines: listEngineDescriptors() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/models") {
      const refresh = url.searchParams.get("refresh") === "1";
      const engineParam = url.searchParams.get("engine");
      const engineId =
        engineParam && hasEngine(engineParam) ? engineParam : store.loadSettings().engine;
      const adapter = getEngine(engineId);
      const models = await adapter.listModels(engineWorkspaceDir(adapter.id), refresh);
      sendJson(res, 200, { models, engine: engineId });
      return;
    }

    if (req.method === "GET" && pathname === "/api/due") {
      sendJson(res, 200, { items: store.getDueReviews() });
      return;
    }

    // Unified Global Knowledge Graph for Home Constellation view
    if (req.method === "GET" && pathname === "/api/graph") {
      const graph = store.getGraph();
      const sessions = store.listSessions().map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
      }));
      sendJson(res, 200, { graph, sessions });
      return;
    }

    if (req.method === "GET" && pathname === "/api/topics") {
      sendJson(res, 200, { topics: store.listTopicSummaries() });
      return;
    }

    if (req.method === "POST" && pathname === "/api/topics") {
      const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
      const title = String(body.title || "").trim();
      if (!title) {
        sendJson(res, 400, { error: "Judul sesi wajib diisi." });
        return;
      }
      const subjectType: SubjectType =
        body.subjectType === "conceptual" || body.subjectType === "procedural"
          ? body.subjectType
          : "auto";
      const attachments = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
      const focusNodeIds = Array.isArray(body.focusNodeIds)
        ? body.focusNodeIds.map((x) => slugify(String(x)))
        : [];
      const activeNodeId =
        typeof body.activeNodeId === "string" && body.activeNodeId
          ? slugify(body.activeNodeId)
          : null;
      const engine =
        typeof body.engine === "string" && hasEngine(body.engine) ? body.engine : undefined;
      const topic = store.createTopic({
        title,
        goal: typeof body.goal === "string" ? body.goal : "",
        subjectType,
        attachments,
        model: typeof body.model === "string" ? body.model : null,
        engine,
        focusNodeIds,
        activeNodeId,
      });
      sendJson(res, 201, { topic });
      return;
    }

    const topicMatch = pathname.match(/^\/api\/topics\/([^/]+)(?:\/(.+))?$/);
    if (topicMatch) {
      const topicId = decodeURIComponent(topicMatch[1]);
      const sub = topicMatch[2] || "";

      if (req.method === "GET" && !sub) {
        const topic = store.getTopic(topicId);
        if (!topic) {
          sendJson(res, 404, { error: "Sesi tidak ditemukan." });
          return;
        }
        sendJson(res, 200, {
          topic,
          messages: store.getMessages(topicId),
          running: activeRuns.has(topicId),
        });
        return;
      }

      if (req.method === "DELETE" && !sub) {
        activeRuns.get(topicId)?.abort();
        const deleted = store.deleteTopic(topicId);
        sendJson(res, deleted ? 200 : 404, { deleted });
        return;
      }

      if (req.method === "GET" && sub === "events") {
        setCors(res);
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ topicId })}\n\n`);
        let set = sseClients.get(topicId);
        if (!set) {
          set = new Set();
          sseClients.set(topicId, set);
        }
        set.add(res);
        req.on("close", () => {
          set?.delete(res);
        });
        return;
      }

      if (req.method === "POST" && sub === "chat") {
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        const message = String(body.message || "").trim();
        if (!message) {
          sendJson(res, 400, { error: "Pesan tidak boleh kosong." });
          return;
        }
        await handleChatTurn(topicId, message);
        sendJson(res, 202, { accepted: true });
        return;
      }

      if (req.method === "POST" && sub === "cancel") {
        const controller = activeRuns.get(topicId);
        if (controller) {
          controller.abort();
          sendJson(res, 200, { cancelled: true });
        } else {
          sendJson(res, 200, { cancelled: false });
        }
        return;
      }

      if (req.method === "POST" && sub === "override") {
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        const result = applyManualOverride(topicId, body);
        broadcast(topicId, "state", { topic: result.topic, reason: result.notice ?? "manual" });

        if (body.triggerAgent === true && result.autoPrompt && !activeRuns.has(topicId)) {
          await handleChatTurn(topicId, result.autoPrompt);
        }
        sendJson(res, 200, { topic: result.topic });
        return;
      }
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  for (const adapter of listEngines()) {
    const workspaceDir = engineWorkspaceDir(adapter.id);
    adapter.ensureWorkspace(workspaceDir, { mcpPort: PORT });
    console.log(`[belajar-harness-sidecar] ${adapter.id} workspace: ${workspaceDir}`);
  }
  console.log(`[belajar-harness-sidecar] listening on http://127.0.0.1:${PORT}`);
  console.log(`[belajar-harness-sidecar] vault: ${store.getVaultDir()}`);
});
