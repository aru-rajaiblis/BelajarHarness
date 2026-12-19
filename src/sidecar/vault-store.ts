import fs from "node:fs";
import path from "node:path";
import { exportMermaidGraph, sliceGraphForSession, slugify } from "../core/graph.ts";
import { computeTopicNextReview, getGlobalDueReviews, toLocalDateString } from "../core/scheduler.ts";
import { DEFAULT_COMPACTION_CONFIG } from "../core/types.ts";
import { defaultModelsByEngine, getEngine, hasEngine } from "./engines/index.ts";
import type {
  AppSettings,
  ChatMessage,
  CompactionConfig,
  ConceptNode,
  DueReviewItem,
  EngineId,
  GlobalKnowledgeGraph,
  GraphEdge,
  SessionRecord,
  SubjectType,
  TopicState,
  TopicSummary,
} from "../core/types.ts";

export const DEFAULT_VAULT_DIR =
  process.env.LEARN_HARNESS_VAULT_DIR ||
  "/home/aru-rajaiblis/Media/AgentMemory/008 - LearnHarness";

const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,80}$/;
const RESERVED_DIRS = new Set(["sessions", "concepts", ".harness"]);

function assertSafeId(id: string, label: string): void {
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid ${label}: "${id}"`);
  }
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === "string" && val) out[key] = val;
  }
  return out;
}

function normalizeEngineId(value: unknown, fallback: string): EngineId {
  return typeof value === "string" && hasEngine(value) ? value : fallback;
}

function normalizeCompactionConfig(value: unknown): CompactionConfig {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Partial<CompactionConfig>)
      : {};
  const strategy: CompactionConfig["strategy"] =
    raw.strategy === "llm-ephemeral" || raw.strategy === "deterministic" || raw.strategy === "auto"
      ? raw.strategy
      : DEFAULT_COMPACTION_CONFIG.strategy;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_COMPACTION_CONFIG.enabled,
    strategy,
    triggerTurns:
      typeof raw.triggerTurns === "number" && raw.triggerTurns > 0
        ? Math.floor(raw.triggerTurns)
        : DEFAULT_COMPACTION_CONFIG.triggerTurns,
    maxInputTokens:
      typeof raw.maxInputTokens === "number" && raw.maxInputTokens > 0
        ? Math.floor(raw.maxInputTokens)
        : DEFAULT_COMPACTION_CONFIG.maxInputTokens,
    maxSummaryChars:
      typeof raw.maxSummaryChars === "number" && raw.maxSummaryChars > 0
        ? Math.floor(raw.maxSummaryChars)
        : DEFAULT_COMPACTION_CONFIG.maxSummaryChars,
    summarizerModel:
      typeof raw.summarizerModel === "string" && raw.summarizerModel.trim()
        ? raw.summarizerModel.trim()
        : null,
    readContext: raw.readContext === "none" ? "none" : DEFAULT_COMPACTION_CONFIG.readContext,
  };
}

/** Accepts pre-registry session JSON (`agyConversationId` / `opencodeSessionId`). */
function normalizeSessionRecord(raw: Record<string, unknown>): SessionRecord {
  const normalized = { ...raw };
  const engineSessionIds = normalizeStringRecord(normalized.engineSessionIds);
  if (!engineSessionIds.agy && typeof normalized.agyConversationId === "string" && normalized.agyConversationId) {
    engineSessionIds.agy = normalized.agyConversationId;
  }
  if (!engineSessionIds.opencode && typeof normalized.opencodeSessionId === "string" && normalized.opencodeSessionId) {
    engineSessionIds.opencode = normalized.opencodeSessionId;
  }
  delete normalized.agyConversationId;
  delete normalized.opencodeSessionId;
  return {
    ...(normalized as unknown as SessionRecord),
    engine: normalizeEngineId(normalized.engine, "agy"),
    engineSessionIds,
    model: typeof normalized.model === "string" ? normalized.model : null,
    threadSummary: typeof normalized.threadSummary === "string" ? normalized.threadSummary : null,
    compactedMessageCount:
      typeof normalized.compactedMessageCount === "number" && normalized.compactedMessageCount >= 0
        ? Math.floor(normalized.compactedMessageCount)
        : 0,
    compactedAt: typeof normalized.compactedAt === "string" ? normalized.compactedAt : null,
    compactionCount:
      typeof normalized.compactionCount === "number" && normalized.compactionCount >= 0
        ? Math.floor(normalized.compactionCount)
        : 0,
  };
}

export class VaultStore {
  private vaultDir: string;

  constructor(vaultDir: string = DEFAULT_VAULT_DIR) {
    this.vaultDir = vaultDir;
    this.ensureStructure();
    this.migrateLegacyIfNeeded();
  }

  private ensureStructure(): void {
    fs.mkdirSync(path.join(this.vaultDir, ".harness"), { recursive: true });
    fs.mkdirSync(path.join(this.vaultDir, "sessions"), { recursive: true });
    fs.mkdirSync(path.join(this.vaultDir, "concepts"), { recursive: true });
  }

  getVaultDir(): string {
    return this.vaultDir;
  }

  private settingsPath(): string {
    return path.join(this.vaultDir, ".harness", "settings.json");
  }

  private graphPath(): string {
    return path.join(this.vaultDir, ".harness", "graph.json");
  }

  private sessionDir(sessionId: string): string {
    assertSafeId(sessionId, "sessionId");
    return path.join(this.vaultDir, "sessions", sessionId);
  }

  private sessionPath(sessionId: string): string {
    return path.join(this.sessionDir(sessionId), "session.json");
  }

  private messagesPath(sessionId: string): string {
    return path.join(this.sessionDir(sessionId), "messages.jsonl");
  }

  /**
   * Migrates v0.1 per-topic folders (`<vault>/<slug>/.harness/state.json`) into the
   * unified Global Knowledge Graph (`concepts/` + `.harness/graph.json`) + `sessions/<slug>/`.
   */
  private migrateLegacyIfNeeded(): void {
    const legacySettings = path.join(this.vaultDir, ".harness-settings.json");
    if (fs.existsSync(legacySettings) && !fs.existsSync(this.settingsPath())) {
      try {
        fs.copyFileSync(legacySettings, this.settingsPath());
        fs.unlinkSync(legacySettings);
      } catch {
        // Keep legacy settings file untouched if copy fails.
      }
    }

    const entries = fs.readdirSync(this.vaultDir, { withFileTypes: true });
    const legacyDirs = entries.filter(
      (e) =>
        e.isDirectory() &&
        !e.name.startsWith(".") &&
        !RESERVED_DIRS.has(e.name) &&
        fs.existsSync(path.join(this.vaultDir, e.name, ".harness", "state.json")),
    );

    if (legacyDirs.length === 0) return;

    const graph = this.getGraph();
    const nodeMap = new Map<string, ConceptNode>(graph.nodes.map((n) => [n.id, n]));
    const edgeMap = new Map<string, GraphEdge>(graph.edges.map((e) => [e.id, e]));
    let migratedAny = false;

    for (const entry of legacyDirs) {
      const oldDir = path.join(this.vaultDir, entry.name);
      const oldStatePath = path.join(oldDir, ".harness", "state.json");
      try {
        const legacy = JSON.parse(fs.readFileSync(oldStatePath, "utf8")) as {
          id: string;
          title: string;
          goal?: string;
          subjectType?: SubjectType;
          phase?: SessionRecord["phase"];
          graphMode?: SessionRecord["graphMode"];
          activeNodeId?: string | null;
          passiveStreak?: number;
          attachments?: string[];
          agyConversationId?: string | null;
          model?: string | null;
          practice?: SessionRecord["practice"];
          nodes?: Array<Partial<ConceptNode> & { id: string; title: string }>;
          edges?: GraphEdge[];
          createdAt?: string;
          updatedAt?: string;
        };

        const sessionId = slugify(legacy.id || entry.name);
        const now = new Date().toISOString();
        const focusNodeIds: string[] = [];

        for (const rawNode of legacy.nodes ?? []) {
          const nid = slugify(rawNode.id || rawNode.title);
          focusNodeIds.push(nid);
          const existing = nodeMap.get(nid);
          const merged: ConceptNode = {
            id: nid,
            title: rawNode.title || existing?.title || nid,
            cluster: rawNode.cluster || existing?.cluster || legacy.title || "Umum",
            summary: rawNode.summary || existing?.summary || "",
            premises: Array.from(new Set([...(existing?.premises ?? []), ...(rawNode.premises ?? [])])),
            claims: Array.from(new Set([...(existing?.claims ?? []), ...(rawNode.claims ?? [])])),
            status: rawNode.status || existing?.status || "unseen",
            isCrux: Boolean(rawNode.isCrux ?? existing?.isCrux ?? false),
            revealed: Boolean(rawNode.revealed ?? existing?.revealed ?? false),
            recallStage: rawNode.recallStage ?? existing?.recallStage ?? 0,
            nextReviewAt: rawNode.nextReviewAt ?? existing?.nextReviewAt ?? null,
            sessionIds: Array.from(new Set([...(existing?.sessionIds ?? []), sessionId])),
            updatedAt: rawNode.updatedAt || existing?.updatedAt || now,
          };
          nodeMap.set(nid, merged);
        }

        for (const e of legacy.edges ?? []) {
          const src = slugify(e.source);
          const dst = slugify(e.target);
          if (!src || !dst || src === dst || !nodeMap.has(src) || !nodeMap.has(dst)) continue;
          const eid = `${src}->${dst}`;
          edgeMap.set(eid, { id: eid, source: src, target: dst, label: e.label });
        }

        const session: SessionRecord = {
          id: sessionId,
          title: legacy.title || entry.name,
          goal: legacy.goal || "",
          subjectType: legacy.subjectType || "auto",
          phase: legacy.phase || "orient",
          graphMode: legacy.graphMode || "journey",
          activeNodeId: legacy.activeNodeId ? slugify(legacy.activeNodeId) : null,
          focusNodeIds: Array.from(new Set(focusNodeIds)),
          passiveStreak: legacy.passiveStreak ?? 0,
          attachments: legacy.attachments ?? [],
          engine: "agy",
          engineSessionIds: legacy.agyConversationId ? { agy: legacy.agyConversationId } : {},
          model: legacy.model ?? null,
          threadSummary: null,
          compactedMessageCount: 0,
          compactedAt: null,
          compactionCount: 0,
          practice: legacy.practice ?? null,
          createdAt: legacy.createdAt || now,
          updatedAt: legacy.updatedAt || now,
        };

        const sDir = this.sessionDir(sessionId);
        fs.mkdirSync(sDir, { recursive: true });
        fs.writeFileSync(this.sessionPath(sessionId), JSON.stringify(session, null, 2) + "\n", "utf8");

        const oldMessages = path.join(oldDir, ".harness", "messages.jsonl");
        if (fs.existsSync(oldMessages)) {
          fs.copyFileSync(oldMessages, this.messagesPath(sessionId));
        }

        migratedAny = true;

        // Safe cleanup only after new session & graph data are staged in memory.
        graph.nodes = Array.from(nodeMap.values());
        graph.edges = Array.from(edgeMap.values());
        this.saveGraph(graph);
        fs.rmSync(oldDir, { recursive: true, force: true });
      } catch {
        // Leave legacy folder intact if anything fails so zero data is ever lost.
      }
    }

    if (migratedAny) {
      this.syncMasterNoteIndex();
    }
  }

  loadSettings(): AppSettings {
    const defaultByEngine = defaultModelsByEngine();
    const defaults: AppSettings = {
      vaultDir: this.vaultDir,
      engine: "agy",
      modelsByEngine: defaultByEngine,
      compaction: { ...DEFAULT_COMPACTION_CONFIG },
      theme: "dark",
      sourcePolicy: "search_first",
    };
    try {
      const raw = fs.readFileSync(this.settingsPath(), "utf8");
      const parsed = JSON.parse(raw) as Partial<AppSettings> & {
        defaultModel?: string;
        opencodeModel?: string;
      };
      const validPolicy =
        parsed.sourcePolicy === "search_first" ||
        parsed.sourcePolicy === "vault_only" ||
        parsed.sourcePolicy === "auto"
          ? parsed.sourcePolicy
          : defaults.sourcePolicy;
      const savedModels = normalizeStringRecord(parsed.modelsByEngine);
      const modelsByEngine = { ...defaultByEngine, ...savedModels };
      if (!savedModels.agy && typeof parsed.defaultModel === "string" && parsed.defaultModel) {
        modelsByEngine.agy = parsed.defaultModel;
      }
      if (!savedModels.opencode && typeof parsed.opencodeModel === "string" && parsed.opencodeModel) {
        modelsByEngine.opencode = parsed.opencodeModel;
      }
      return {
        vaultDir: parsed.vaultDir || defaults.vaultDir,
        engine: normalizeEngineId(parsed.engine, defaults.engine),
        modelsByEngine,
        compaction: normalizeCompactionConfig(parsed.compaction),
        theme: parsed.theme === "light" ? "light" : "dark",
        sourcePolicy: validPolicy,
      };
    } catch {
      return defaults;
    }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.loadSettings();
    const definedPatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as Partial<AppSettings>;
    const next: AppSettings = {
      ...current,
      ...definedPatch,
      engine: patch.engine ? normalizeEngineId(patch.engine, current.engine) : current.engine,
      modelsByEngine: {
        ...current.modelsByEngine,
        ...normalizeStringRecord(patch.modelsByEngine),
      },
      compaction: {
        ...current.compaction,
        ...normalizeCompactionConfig({ ...current.compaction, ...patch.compaction }),
      },
    };
    if (patch.vaultDir && patch.vaultDir !== this.vaultDir) {
      this.vaultDir = patch.vaultDir;
      next.vaultDir = patch.vaultDir;
      this.ensureStructure();
      this.migrateLegacyIfNeeded();
    }
    fs.mkdirSync(path.join(this.vaultDir, ".harness"), { recursive: true });
    fs.writeFileSync(this.settingsPath(), JSON.stringify(next, null, 2) + "\n", "utf8");
    return next;
  }

  getGraph(): GlobalKnowledgeGraph {
    try {
      const raw = fs.readFileSync(this.graphPath(), "utf8");
      const parsed = JSON.parse(raw) as GlobalKnowledgeGraph;
      return {
        nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
        edges: Array.isArray(parsed.edges) ? parsed.edges : [],
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    } catch {
      return { nodes: [], edges: [], updatedAt: new Date().toISOString() };
    }
  }

  saveGraph(graph: GlobalKnowledgeGraph): GlobalKnowledgeGraph {
    graph.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.join(this.vaultDir, ".harness"), { recursive: true });
    fs.mkdirSync(path.join(this.vaultDir, "concepts"), { recursive: true });
    fs.writeFileSync(this.graphPath(), JSON.stringify(graph, null, 2) + "\n", "utf8");

    for (const node of graph.nodes) {
      this.writeConceptMarkdown(graph, node);
    }
    this.syncMasterNoteIndex();
    return graph;
  }

  listSessions(): SessionRecord[] {
    const sessionsRoot = path.join(this.vaultDir, "sessions");
    if (!fs.existsSync(sessionsRoot)) return [];
    const entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    const sessions: SessionRecord[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sp = path.join(sessionsRoot, entry.name, "session.json");
      if (!fs.existsSync(sp)) continue;
      try {
        sessions.push(normalizeSessionRecord(JSON.parse(fs.readFileSync(sp, "utf8")) as Record<string, unknown>));
      } catch {
        // Skip corrupted session files.
      }
    }
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getSession(sessionId: string): SessionRecord | null {
    try {
      assertSafeId(sessionId, "sessionId");
      const sp = this.sessionPath(sessionId);
      if (!fs.existsSync(sp)) return null;
      const parsed = JSON.parse(fs.readFileSync(sp, "utf8")) as Record<string, unknown>;
      return normalizeSessionRecord(parsed);
    } catch {
      return null;
    }
  }

  clearSessionModels(): void {
    for (const session of this.listSessions()) {
      if (session.model) {
        session.model = null;
        this.saveSession(session);
      }
    }
  }

  saveSession(session: SessionRecord): SessionRecord {
    assertSafeId(session.id, "sessionId");
    session.updatedAt = new Date().toISOString();
    fs.mkdirSync(this.sessionDir(session.id), { recursive: true });
    fs.writeFileSync(this.sessionPath(session.id), JSON.stringify(session, null, 2) + "\n", "utf8");
    this.syncMasterNoteIndex();
    return session;
  }

  /**
   * Hydrates a session with its relevant slice of the Global Knowledge Graph.
   */
  getTopic(sessionId: string): TopicState | null {
    const session = this.getSession(sessionId);
    if (!session) return null;
    const graph = this.getGraph();
    const slice = sliceGraphForSession(graph, session);
    return {
      ...session,
      nodes: slice.nodes,
      edges: slice.edges,
      nextReviewAt: computeTopicNextReview(slice.nodes),
    };
  }

  listTopicSummaries(todayStr: string = toLocalDateString()): TopicSummary[] {
    const graph = this.getGraph();
    const sessions = this.listSessions();
    const dueSet = new Set(getGlobalDueReviews(graph, sessions, todayStr).map((d) => d.nodeId));

    return sessions.map((session) => {
      const slice = sliceGraphForSession(graph, session);
      const dueCount = slice.nodes.filter((n) => dueSet.has(n.id)).length;
      return {
        id: session.id,
        title: session.title,
        phase: session.phase,
        subjectType: session.subjectType,
        nodeCount: slice.nodes.length,
        verifiedCount: slice.nodes.filter((n) => n.status === "verified").length,
        dueCount,
        nextReviewAt: computeTopicNextReview(slice.nodes),
        updatedAt: session.updatedAt,
      };
    });
  }

  getDueReviews(todayStr: string = toLocalDateString()): DueReviewItem[] {
    return getGlobalDueReviews(this.getGraph(), this.listSessions(), todayStr);
  }

  createTopic(input: {
    title: string;
    goal?: string;
    subjectType?: SubjectType;
    attachments?: string[];
    model?: string | null;
    engine?: EngineId;
    focusNodeIds?: string[];
    activeNodeId?: string | null;
  }): TopicState {
    const baseSlug = slugify(input.title);
    let slug = baseSlug;
    let suffix = 2;
    while (fs.existsSync(path.join(this.vaultDir, "sessions", slug))) {
      slug = `${baseSlug}-${suffix++}`;
    }

    const now = new Date().toISOString();
    const settings = this.loadSettings();
    const engine: EngineId =
      typeof input.engine === "string" && hasEngine(input.engine) ? input.engine : settings.engine;
    const session: SessionRecord = {
      id: slug,
      title: input.title.trim(),
      goal: (input.goal || "").trim(),
      subjectType: input.subjectType || "auto",
      phase: "orient",
      graphMode: "journey",
      activeNodeId: input.activeNodeId ?? null,
      focusNodeIds: input.focusNodeIds ?? [],
      passiveStreak: 0,
      attachments: (input.attachments || []).filter(Boolean),
      engine,
      engineSessionIds: {},
      model:
        input.model ?? settings.modelsByEngine[engine] ?? getEngine(engine).defaultModel,
      threadSummary: null,
      compactedMessageCount: 0,
      compactedAt: null,
      compactionCount: 0,
      practice: null,
      createdAt: now,
      updatedAt: now,
    };

    this.saveSession(session);
    return this.getTopic(session.id)!;
  }

  /**
   * Deletes ONLY the chat session; all concepts in the Global Knowledge Graph stay intact!
   */
  deleteTopic(sessionId: string): boolean {
    assertSafeId(sessionId, "sessionId");
    const dir = this.sessionDir(sessionId);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });

    const graph = this.getGraph();
    let changed = false;
    for (const node of graph.nodes) {
      if (node.sessionIds.includes(sessionId)) {
        node.sessionIds = node.sessionIds.filter((id) => id !== sessionId);
        changed = true;
      }
    }
    if (changed) {
      this.saveGraph(graph);
    } else {
      this.syncMasterNoteIndex();
    }
    return true;
  }

  /**
   * Read-only keyword search across sibling Obsidian `003 - Learning/` notes so the tutor
   * can ground analogies in the user's real study notes without broad filesystem writes.
   */
  searchLearningVault(query: string): Array<{ file: string; title: string; snippet: string }> {
    const learningDir = path.join(path.dirname(this.vaultDir), "003 - Learning");
    if (!fs.existsSync(learningDir)) return [];

    const q = query.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
    const results: Array<{ file: string; title: string; snippet: string; score: number }> = [];

    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!entry.name.endsWith(".md")) continue;
        try {
          const content = fs.readFileSync(full, "utf8");
          const rel = path.relative(learningDir, full);
          const lower = `${rel}\n${content}`.toLowerCase();
          const score =
            tokens.length === 0
              ? 1
              : tokens.reduce((acc, tok) => acc + (lower.includes(tok) ? 1 : 0), 0);
          if (score === 0) continue;

          const firstMatchIdx = tokens.length > 0 ? content.toLowerCase().indexOf(tokens[0]) : 0;
          const start = Math.max(0, firstMatchIdx === -1 ? 0 : firstMatchIdx - 80);
          const snippet = content
            .slice(start, start + 340)
            .replace(/\s+/g, " ")
            .trim();
          const headingMatch = content.match(/^#\s+(.+)$/m);
          results.push({
            file: `003 - Learning/${rel}`,
            title: headingMatch ? headingMatch[1].trim() : entry.name.replace(/\.md$/, ""),
            snippet,
            score,
          });
        } catch {
          // Skip unreadable files.
        }
      }
    };

    walk(learningDir, 0);
    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map(({ file, title, snippet }) => ({ file, title, snippet }));
  }

  getMessages(sessionId: string): ChatMessage[] {
    assertSafeId(sessionId, "sessionId");
    const mp = this.messagesPath(sessionId);
    if (!fs.existsSync(mp)) return [];
    const lines = fs.readFileSync(mp, "utf8").split("\n").filter(Boolean);
    const messages: ChatMessage[] = [];
    for (const line of lines) {
      try {
        messages.push(JSON.parse(line) as ChatMessage);
      } catch {
        // Ignore truncated line.
      }
    }
    return messages;
  }

  appendMessage(sessionId: string, msg: ChatMessage): void {
    assertSafeId(sessionId, "sessionId");
    const mp = this.messagesPath(sessionId);
    fs.mkdirSync(path.dirname(mp), { recursive: true });
    fs.appendFileSync(mp, JSON.stringify(msg) + "\n", "utf8");
  }

  private writeConceptMarkdown(graph: GlobalKnowledgeGraph, node: ConceptNode): void {
    const safeNodeId = slugify(node.id);
    const prereqLinks = graph.edges
      .filter((e) => e.target === node.id)
      .map((e) => graph.nodes.find((n) => n.id === e.source))
      .filter((n): n is ConceptNode => Boolean(n))
      .map((n) => `- [[008 - LearnHarness/concepts/${slugify(n.id)}|${n.title}]]`);

    const premisesList = [...prereqLinks, ...node.premises.map((p) => `- ${p}`)];
    const claimsList = node.claims.map((c) => `- ${c}`);
    const sessionsYaml =
      node.sessionIds.length > 0 ? `[${node.sessionIds.map((s) => `"${s}"`).join(", ")}]` : "[]";

    const content = `---
type: learn-concept
node_id: ${safeNodeId}
cluster: "${node.cluster.replace(/"/g, "'")}"
status: ${node.status}
is_crux: ${node.isCrux}
recall_stage: ${node.recallStage}
next_review: ${node.nextReviewAt ?? "null"}
sessions: ${sessionsYaml}
updated: ${toLocalDateString(new Date(node.updatedAt))}
---

# ${node.title}

Kembali ke [[008 - LearnHarness]] · Klaster: **${node.cluster}**

${node.summary || "_Ringkasan konsep belum dicatat._"}

## Premises (Prasyarat & Dasar)

${premisesList.length > 0 ? premisesList.join("\n") : "_Belum dicatat._"}

## Claims (Pemahaman Terbentuk)

${claimsList.length > 0 ? claimsList.join("\n") : "_Belum dicatat._"}
`;

    fs.writeFileSync(
      path.join(this.vaultDir, "concepts", `${safeNodeId}.md`),
      content,
      "utf8",
    );
  }

  private syncMasterNoteIndex(): void {
    const masterPath = path.join(this.vaultDir, "008 - LearnHarness.md");
    const graph = this.getGraph();
    const sessions = this.listSessions();

    const byCluster = new Map<string, ConceptNode[]>();
    for (const node of graph.nodes) {
      const key = node.cluster || "Umum";
      const list = byCluster.get(key) ?? [];
      list.push(node);
      byCluster.set(key, list);
    }

    const clusterSections =
      byCluster.size === 0
        ? "*Belum ada konsep di Knowledge Graph. Mulai sesi pertama dari aplikasi BelajarHarness.*"
        : Array.from(byCluster.entries())
            .map(([cluster, nodes]) => {
              const rows = nodes
                .map((n) => {
                  const crux = n.isCrux ? " · **CRUX**" : "";
                  const review = n.nextReviewAt ? ` · Review: \`${n.nextReviewAt}\`` : "";
                  return `- [[008 - LearnHarness/concepts/${slugify(n.id)}|${n.title}]] — \`${n.status}\`${crux}${review}`;
                })
                .join("\n");
              return `### ${cluster}\n${rows}`;
            })
            .join("\n\n");

    const sessionRows =
      sessions.length === 0
        ? "_Belum ada sesi chat._"
        : sessions
            .map(
              (s) =>
                `- **${s.title}** (\`${s.id}\`) — fase \`${s.phase}\` · ${s.focusNodeIds.length} node terhubung`,
            )
            .join("\n");

    const mermaid = exportMermaidGraph(graph.nodes, graph.edges);
    const indexBody = `### Ringkasan Global Graph (${graph.nodes.length} konsep, ${graph.edges.length} relasi)

\`\`\`mermaid
${mermaid}
\`\`\`

${clusterSections}

### Sesi Chat (${sessions.length})

${sessionRows}`;

    const startMarker = "<!-- LEARN_HARNESS_INDEX_START -->";
    const endMarker = "<!-- LEARN_HARNESS_INDEX_END -->";

    if (fs.existsSync(masterPath)) {
      const existing = fs.readFileSync(masterPath, "utf8");
      const startIdx = existing.indexOf(startMarker);
      const endIdx = existing.indexOf(endMarker);
      if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
        const updated =
          existing.slice(0, startIdx + startMarker.length) +
          "\n" +
          indexBody +
          "\n" +
          existing.slice(endIdx);
        fs.writeFileSync(masterPath, updated, "utf8");
        return;
      }
    }

    const fallback = `---
type: master-note
updated: ${toLocalDateString()}
repo_path: /mnt/workspace/BelajarHarness
---

# 008 - LearnHarness

Kembali ke [[000 - Vault-Map]] | Proyek: [[Ide-Agent-Harness-Learning]]

## Knowledge Graph Global & Sesi

${startMarker}
${indexBody}
${endMarker}
`;
    fs.writeFileSync(masterPath, fallback, "utf8");
  }
}
