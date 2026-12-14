import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { revealNextNode, slugify } from "../core/graph.ts";
import type { ChatMessage, GraphMode, Phase, SubjectType, TopicState } from "../core/types.ts";
import { listAgyModels, runAgyTurn } from "./agy-runner.ts";
import { HarnessMcpHandler } from "./mcp-server.ts";
import { buildTurnPrompt, ensureAgyPluginWorkspace } from "./prompt-builder.ts";
import { DEFAULT_VAULT_DIR, VaultStore } from "./vault-store.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const RUNTIME_WORKSPACE = path.join(REPO_ROOT, ".runtime", "agy-workspace");
const PORT = Number(process.env.PORT || 47821);

const store = new VaultStore(DEFAULT_VAULT_DIR);

// Active SSE subscribers per topicId
const sseClients = new Map<string, Set<ServerResponse>>();
// Active agy turn AbortControllers per topicId (one concurrent turn per topic)
const activeRuns = new Map<string, AbortController>();
// Pending UI override notice to attach to the next agy turn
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

async function handleChatTurn(topicId: string, message: string): Promise<void> {
  const topic = store.getTopic(topicId);
  if (!topic) throw new Error("Topic not found");

  if (activeRuns.has(topicId)) {
    throw new Error("Masih ada respons agen yang sedang berjalan untuk topik ini.");
  }

  // Track passive streak in Map & Deepen so agent knows when to trigger a comprehension check.
  if (topic.phase === "map_deepen") {
    if (isShortPassiveReply(message)) {
      topic.passiveStreak += 1;
    } else {
      topic.passiveStreak = 0;
    }
    store.saveTopic(topic);
  }

  const userMsg: ChatMessage = {
    id: crypto.randomUUID(),
    role: "user",
    content: message,
    phase: topic.phase,
    createdAt: new Date().toISOString(),
  };
  store.appendMessage(topicId, userMsg);
  broadcast(topicId, "message", userMsg);

  const controller = new AbortController();
  activeRuns.set(topicId, controller);
  broadcast(topicId, "run_start", { topicId });

  const overrideNotice = consumeOverrideNotices(topicId);
  const fullPrompt = buildTurnPrompt(topic, message, overrideNotice);
  const effectiveModel = topic.model || store.loadSettings().defaultModel;

  // Run asynchronously; stream deltas over SSE.
  void (async () => {
    try {
      const result = await runAgyTurn({
        workspaceDir: RUNTIME_WORKSPACE,
        topic,
        prompt: fullPrompt,
        model: effectiveModel,
        signal: controller.signal,
        onDelta: (delta) => broadcast(topicId, "delta", { delta }),
        onToolActivity: (activity) => broadcast(topicId, "tool", activity),
      });

      // Reload latest state (MCP calls during the turn may have updated graph/phase/practice).
      const latest = store.getTopic(topicId) ?? topic;
      if (result.conversationId && latest.agyConversationId !== result.conversationId) {
        latest.agyConversationId = result.conversationId;
        store.saveTopic(latest);
      }

      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: result.text || "(Tidak ada teks balasan dari agen.)",
        phase: latest.phase,
        createdAt: new Date().toISOString(),
        toolEvents: result.toolEvents,
      };
      store.appendMessage(topicId, assistantMsg);
      broadcast(topicId, "done", { message: assistantMsg, topic: latest });
    } catch (err) {
      const errorText = err instanceof Error ? err.message : String(err);
      broadcast(topicId, "run_error", { error: errorText });
    } finally {
      activeRuns.delete(topicId);
    }
  })();
}

function applyManualOverride(topic: TopicState, body: Record<string, unknown>): {
  topic: TopicState;
  notice?: string;
  autoPrompt?: string;
} {
  const action = String(body.action || "");
  const now = new Date().toISOString();

  switch (action) {
    case "set_phase": {
      const phase = String(body.phase || "") as Phase;
      topic.phase = phase;
      if (phase === "practice" || phase === "retain") topic.graphMode = "full";
      if (phase === "map_deepen") topic.graphMode = "journey";
      store.saveTopic(topic);
      const notice = `User manually switched phase to "${phase}"`;
      queueOverrideNotice(topic.id, notice);
      return { topic, notice };
    }

    case "set_graph_mode": {
      const mode = body.graphMode === "full" ? ("full" as GraphMode) : ("journey" as GraphMode);
      topic.graphMode = mode;
      store.saveTopic(topic);
      return { topic };
    }

    case "select_node": {
      const nodeId = slugify(String(body.nodeId || ""));
      const node = topic.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node tidak ditemukan");
      node.revealed = true;
      if (node.status === "unseen") node.status = "in-progress";
      node.updatedAt = now;
      topic.activeNodeId = node.id;
      store.saveTopic(topic);
      const notice = `User selected node "${node.id}" (${node.title})`;
      queueOverrideNotice(topic.id, notice);
      return { topic, notice };
    }

    case "skip_node": {
      const nodeId = slugify(String(body.nodeId || topic.activeNodeId || ""));
      const node = topic.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node aktif tidak ditemukan untuk di-skip");
      node.status = "skipped";
      node.revealed = true;
      node.updatedAt = now;
      const next = revealNextNode(topic);
      store.saveTopic(topic);
      const notice = `User skipped node "${node.id}" (${node.title})${next ? ` and moved to "${next.id}" (${next.title})` : ""}`;
      queueOverrideNotice(topic.id, notice);
      return {
        topic,
        notice,
        autoPrompt: next
          ? `Aku sudah paham dan skip konsep "${node.title}". Langsung lanjut bahas "${next.title}".`
          : `Aku skip konsep "${node.title}". Semua konsep utama sudah dilewati, mari siap-siap masuk Practice.`,
      };
    }

    case "deepdive_node": {
      const nodeId = slugify(String(body.nodeId || topic.activeNodeId || ""));
      const node = topic.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node tidak ditemukan");
      node.revealed = true;
      if (node.status === "unseen") node.status = "in-progress";
      node.updatedAt = now;
      topic.activeNodeId = node.id;
      topic.graphMode = "full";
      store.saveTopic(topic);
      const notice = `User requested deepdive on "${node.id}" (${node.title})`;
      queueOverrideNotice(topic.id, notice);
      return {
        topic,
        notice,
        autoPrompt: `Ayo kita deepdive lebih dalam pada konsep "${node.title}" dan hubungannya dengan konsep lain di graph.`,
      };
    }

    case "reveal_next": {
      const next = revealNextNode(topic);
      if (next) {
        topic.phase = "map_deepen";
        store.saveTopic(topic);
        const notice = `User clicked reveal_next -> now focusing "${next.id}" (${next.title})`;
        queueOverrideNotice(topic.id, notice);
        return {
          topic,
          notice,
          autoPrompt: `Lanjut buka dan jelaskan konsep berikutnya: "${next.title}".`,
        };
      }
      return { topic };
    }

    case "start_practice": {
      topic.phase = "practice";
      topic.graphMode = "full";
      store.saveTopic(topic);
      const activeNode = topic.nodes.find((n) => n.id === topic.activeNodeId);
      const notice = `User clicked Start Practice${activeNode ? ` (focusing ${activeNode.id})` : ""}`;
      queueOverrideNotice(topic.id, notice);
      return {
        topic,
        notice,
        autoPrompt: activeNode
          ? `Ayo masuk fase Lock-in Practice untuk menguji pemahamanku, mulai dari "${activeNode.title}".`
          : `Ayo masuk fase Lock-in Practice untuk menguji pemahamanku pada topik ini.`,
      };
    }

    case "start_review_node": {
      const nodeId = slugify(String(body.nodeId || ""));
      const node = topic.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error("Node review tidak ditemukan");
      topic.phase = "practice";
      topic.graphMode = "full";
      topic.activeNodeId = node.id;
      store.saveTopic(topic);
      const notice = `User opened Spaced Recall review for due node "${node.id}" (${node.title}, recallStage=${node.recallStage})`;
      queueOverrideNotice(topic.id, notice);
      return {
        topic,
        notice,
        autoPrompt: `Waktunya Spaced Recall untuk konsep "${node.title}". Berikan satu tantangan Practice baru (jangan beri tahu jawabannya) untuk mengecek apakah pemahamanku masih kuat.`,
      };
    }

    case "reveal_hint": {
      if (topic.practice && topic.practice.hintsRevealed < topic.practice.hints.length) {
        topic.practice.hintsRevealed += 1;
        store.saveTopic(topic);
      }
      return { topic };
    }

    case "set_model": {
      topic.model = typeof body.model === "string" && body.model ? body.model : null;
      store.saveTopic(topic);
      return { topic };
    }

    case "add_attachment": {
      const filePath = String(body.path || "").trim();
      if (filePath && !topic.attachments.includes(filePath)) {
        topic.attachments.push(filePath);
        store.saveTopic(topic);
        queueOverrideNotice(topic.id, `User attached local source: ${filePath}`);
      }
      return { topic };
    }

    case "remove_attachment": {
      const filePath = String(body.path || "").trim();
      topic.attachments = topic.attachments.filter((p) => p !== filePath);
      store.saveTopic(topic);
      return { topic };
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

    // 1. Streamable HTTP MCP endpoint for agy
    if (pathname === "/mcp") {
      const rawBody = await readBody(req);
      await mcpHandler.handleHttp(req, res, rawBody);
      return;
    }

    // 2. Health check
    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, { ok: true, port: PORT, vaultDir: store.getVaultDir() });
      return;
    }

    // 3. Settings
    if (req.method === "GET" && pathname === "/api/settings") {
      sendJson(res, 200, store.loadSettings());
      return;
    }
    if (req.method === "PATCH" && pathname === "/api/settings") {
      const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
      const updated = store.saveSettings({
        vaultDir: typeof body.vaultDir === "string" ? body.vaultDir : undefined,
        defaultModel: typeof body.defaultModel === "string" ? body.defaultModel : undefined,
        theme: body.theme === "light" || body.theme === "dark" ? body.theme : undefined,
      });
      sendJson(res, 200, updated);
      return;
    }

    // 4. Models from agy CLI
    if (req.method === "GET" && pathname === "/api/models") {
      const refresh = url.searchParams.get("refresh") === "1";
      const models = await listAgyModels(refresh);
      sendJson(res, 200, { models });
      return;
    }

    // 5. Due Spaced Recall items
    if (req.method === "GET" && pathname === "/api/due") {
      sendJson(res, 200, { items: store.getDueReviews() });
      return;
    }

    // 5b. Full cross-topic Knowledge Graph for Home constellation view
    if (req.method === "GET" && pathname === "/api/graph") {
      const topics = store.listTopics().map((t) => ({
        id: t.id,
        title: t.title,
        phase: t.phase,
        updatedAt: t.updatedAt,
        nodes: t.nodes,
        edges: t.edges,
      }));
      sendJson(res, 200, { topics });
      return;
    }

    // 6. Topics collection
    if (req.method === "GET" && pathname === "/api/topics") {
      sendJson(res, 200, { topics: store.listTopicSummaries() });
      return;
    }

    if (req.method === "POST" && pathname === "/api/topics") {
      const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
      const title = String(body.title || "").trim();
      if (!title) {
        sendJson(res, 400, { error: "Judul topik wajib diisi." });
        return;
      }
      const subjectType: SubjectType =
        body.subjectType === "conceptual" || body.subjectType === "procedural"
          ? body.subjectType
          : "auto";
      const attachments = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
      const topic = store.createTopic({
        title,
        goal: typeof body.goal === "string" ? body.goal : "",
        subjectType,
        attachments,
        model: typeof body.model === "string" ? body.model : null,
      });
      sendJson(res, 201, { topic });
      return;
    }

    // 7. Topic-scoped routes: /api/topics/:id[/...]
    const topicMatch = pathname.match(/^\/api\/topics\/([^/]+)(?:\/(.+))?$/);
    if (topicMatch) {
      const topicId = decodeURIComponent(topicMatch[1]);
      const sub = topicMatch[2] || "";

      if (req.method === "GET" && !sub) {
        const topic = store.getTopic(topicId);
        if (!topic) {
          sendJson(res, 404, { error: "Topik tidak ditemukan." });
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
        const topic = store.getTopic(topicId);
        if (!topic) {
          sendJson(res, 404, { error: "Topik tidak ditemukan." });
          return;
        }
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        const result = applyManualOverride(topic, body);
        broadcast(topicId, "state", { topic: result.topic, reason: result.notice ?? "manual" });

        // Optionally trigger an immediate agent turn when user clicks Skip / Deepdive / Start Practice.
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
  ensureAgyPluginWorkspace(RUNTIME_WORKSPACE, PORT);
  console.log(`[belajar-harness-sidecar] listening on http://127.0.0.1:${PORT}`);
  console.log(`[belajar-harness-sidecar] vault: ${store.getVaultDir()}`);
  console.log(`[belajar-harness-sidecar] agy plugin workspace: ${RUNTIME_WORKSPACE}`);
});
