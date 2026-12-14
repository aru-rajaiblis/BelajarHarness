import type { IncomingMessage, ServerResponse } from "node:http";
import { revealNextNodeInSlice, sliceGraphForSession, slugify } from "../core/graph.ts";
import { advanceRecall } from "../core/scheduler.ts";
import type {
  ConceptNode,
  GraphEdge,
  GraphMode,
  NodeStatus,
  Phase,
  SubjectType,
  TopicState,
} from "../core/types.ts";
import type { VaultStore } from "./vault-store.ts";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const VALID_PHASES = new Set<Phase>(["orient", "explore", "map_deepen", "practice", "retain"]);
const VALID_STATUSES = new Set<NodeStatus>([
  "unseen",
  "in-progress",
  "understood",
  "verified",
  "gap",
  "skipped",
]);

const TOOLS = [
  {
    name: "harness_get_state",
    description:
      "Read the current BelajarHarness session state, its relevant slice of the Global Knowledge Graph, and active practice.",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string", description: "Session ID from [HARNESS_STATE]" },
      },
      required: ["topicId"],
    },
  },
  {
    name: "harness_search_graph",
    description:
      "Search across the user's entire Global Knowledge Graph (all past sessions & clusters) to find existing concept nodes before creating new ones.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword, topic, or concept name to search" },
      },
      required: ["query"],
    },
  },
  {
    name: "harness_search_vault",
    description:
      "Read-only search across the user's Obsidian study notes (003 - Learning/) to align explanations with their existing notes and prior coursework.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword or topic to search in 003 - Learning/" },
      },
      required: ["query"],
    },
  },
  {
    name: "harness_set_phase",
    description:
      "Transition the learning session phase (orient, explore, map_deepen, practice, retain) and optionally graphMode or subjectType.",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        phase: { type: "string", enum: ["orient", "explore", "map_deepen", "practice", "retain"] },
        graphMode: { type: "string", enum: ["journey", "full"] },
        subjectType: { type: "string", enum: ["auto", "conceptual", "procedural"] },
        activeNodeId: { type: "string" },
      },
      required: ["topicId", "phase"],
    },
  },
  {
    name: "harness_upsert_graph",
    description:
      "Upsert concept nodes and directed dependency edges into the user's SINGLE Global Knowledge Graph (automatically links them to this session and syncs Obsidian Vault). ALWAYS reuse existing node IDs and cluster names when a concept already exists!",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        cluster: {
          type: "string",
          description:
            "Default domain/cluster name for new nodes (e.g. 'LLM', 'Database Indexing'). Reuse an existing cluster name when extending the same subject.",
        },
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              cluster: { type: "string" },
              summary: { type: "string" },
              premises: { type: "array", items: { type: "string" } },
              claims: { type: "array", items: { type: "string" } },
              status: {
                type: "string",
                enum: ["unseen", "in-progress", "understood", "verified", "gap", "skipped"],
              },
              isCrux: { type: "boolean" },
              revealed: { type: "boolean" },
            },
            required: ["id", "title"],
          },
        },
        edges: {
          type: "array",
          items: {
            type: "object",
            properties: {
              source: { type: "string" },
              target: { type: "string" },
              label: { type: "string" },
            },
            required: ["source", "target"],
          },
        },
        activeNodeId: { type: "string" },
      },
      required: ["topicId", "nodes"],
    },
  },
  {
    name: "harness_reveal_next",
    description: "Reveal the next concept node in Mode Jalan (fog-of-war) and set it as active.",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        nodeId: { type: "string", description: "Optional explicit node id to reveal and focus" },
      },
      required: ["topicId"],
    },
  },
  {
    name: "harness_update_mastery",
    description:
      "Record implicit or explicit understanding for a concept node in the Global Knowledge Graph (status, premises, claims, summary).",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        nodeId: { type: "string" },
        status: {
          type: "string",
          enum: ["unseen", "in-progress", "understood", "verified", "gap", "skipped"],
        },
        summary: { type: "string" },
        premises: { type: "array", items: { type: "string" } },
        claims: { type: "array", items: { type: "string" } },
        isCrux: { type: "boolean" },
      },
      required: ["topicId", "nodeId", "status"],
    },
  },
  {
    name: "harness_start_practice",
    description:
      "Start a Lock-in Practice challenge card (conceptual Feynman/study case OR procedural step-by-step problem with 3 graduated hints). Automatically switches graph to full mode.",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        mode: { type: "string", enum: ["conceptual", "procedural"] },
        targetNodeIds: { type: "array", items: { type: "string" } },
        prompt: { type: "string" },
        hints: {
          type: "array",
          items: { type: "string" },
          description: "Up to 3 graduated hints from light nudge to strong scaffold",
        },
      },
      required: ["topicId", "mode", "targetNodeIds", "prompt"],
    },
  },
  {
    name: "harness_record_practice_result",
    description:
      "Record whether the user's Lock-in Practice attempt passed or needs repair. Updates global mastery status and schedules H+2/H+7/H+21 spaced recall.",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        passed: { type: "boolean" },
        feedback: { type: "string" },
        targetNodeIds: { type: "array", items: { type: "string" } },
      },
      required: ["topicId", "passed", "feedback"],
    },
  },
];

export class HarnessMcpHandler {
  private store: VaultStore;
  private onTopicUpdated: (topic: TopicState, reason: string) => void;

  constructor(store: VaultStore, onTopicUpdated: (topic: TopicState, reason: string) => void) {
    this.store = store;
    this.onTopicUpdated = onTopicUpdated;
  }

  async handleHttp(req: IncomingMessage, res: ServerResponse, rawBody: string): Promise<void> {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(rawBody || "{}") as JsonRpcRequest;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      return;
    }

    if (msg.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }

    const reply = (result: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
    };

    const replyError = (code: number, message: string) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } }));
    };

    if (msg.method === "initialize" || msg.method === "server/discover") {
      return reply({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "belajar-harness-core", version: "0.2.0" },
      });
    }

    if (msg.method === "tools/list") {
      return reply({ tools: TOOLS });
    }

    if (msg.method === "tools/call") {
      const name = String(msg.params?.name || "");
      const args = (msg.params?.arguments || {}) as Record<string, unknown>;
      try {
        const text = this.executeTool(name, args);
        return reply({ content: [{ type: "text", text }] });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return reply({ content: [{ type: "text", text: `Error: ${message}` }], isError: true });
      }
    }

    return replyError(-32601, `Unknown method: ${String(msg.method)}`);
  }

  executeTool(name: string, args: Record<string, unknown>): string {
    const now = new Date().toISOString();

    if (name === "harness_search_graph") {
      const q = String(args.query || "").trim().toLowerCase();
      const graph = this.store.getGraph();
      const clusters = Array.from(new Set(graph.nodes.map((n) => n.cluster)));
      const matches = !q
        ? graph.nodes.slice(0, 30)
        : graph.nodes.filter(
            (n) =>
              n.id.toLowerCase().includes(q) ||
              n.title.toLowerCase().includes(q) ||
              n.cluster.toLowerCase().includes(q) ||
              n.summary.toLowerCase().includes(q),
          );
      return JSON.stringify(
        {
          totalGlobalNodes: graph.nodes.length,
          clusters,
          matches: matches.slice(0, 30).map((n) => ({
            id: n.id,
            title: n.title,
            cluster: n.cluster,
            status: n.status,
            isCrux: n.isCrux,
            summary: n.summary,
            claims: n.claims,
          })),
        },
        null,
        2,
      );
    }

    if (name === "harness_search_vault") {
      const q = String(args.query || "").trim();
      const notes = this.store.searchLearningVault(q);
      return JSON.stringify({ query: q, count: notes.length, notes }, null, 2);
    }

    const sessionId = String(args.topicId || "");
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }

    const emitHydrated = (reason: string): TopicState => {
      const hydrated = this.store.getTopic(session.id)!;
      this.onTopicUpdated(hydrated, reason);
      return hydrated;
    };

    switch (name) {
      case "harness_get_state": {
        const hydrated = this.store.getTopic(session.id)!;
        return JSON.stringify(
          {
            id: hydrated.id,
            title: hydrated.title,
            phase: hydrated.phase,
            graphMode: hydrated.graphMode,
            subjectType: hydrated.subjectType,
            activeNodeId: hydrated.activeNodeId,
            passiveStreak: hydrated.passiveStreak,
            nodes: hydrated.nodes,
            edges: hydrated.edges,
            practice: hydrated.practice,
          },
          null,
          2,
        );
      }

      case "harness_set_phase": {
        const phase = String(args.phase || "") as Phase;
        if (!VALID_PHASES.has(phase)) throw new Error(`Invalid phase: ${phase}`);
        session.phase = phase;
        if (args.graphMode === "journey" || args.graphMode === "full") {
          session.graphMode = args.graphMode as GraphMode;
        } else if (phase === "practice" || phase === "retain") {
          session.graphMode = "full";
        } else if (phase === "map_deepen") {
          session.graphMode = "journey";
        }
        if (
          args.subjectType === "auto" ||
          args.subjectType === "conceptual" ||
          args.subjectType === "procedural"
        ) {
          session.subjectType = args.subjectType as SubjectType;
        }
        if (typeof args.activeNodeId === "string" && args.activeNodeId) {
          const targetId = slugify(args.activeNodeId);
          const graph = this.store.getGraph();
          const found = graph.nodes.find((n) => n.id === targetId);
          if (found) {
            found.revealed = true;
            if (found.status === "unseen") found.status = "in-progress";
            if (!found.sessionIds.includes(session.id)) found.sessionIds.push(session.id);
            found.updatedAt = now;
            if (!session.focusNodeIds.includes(found.id)) session.focusNodeIds.push(found.id);
            session.activeNodeId = found.id;
            this.store.saveGraph(graph);
          }
        }
        this.store.saveSession(session);
        emitHydrated(`Phase -> ${phase}`);
        return `Updated phase to "${phase}" (graphMode=${session.graphMode}).`;
      }

      case "harness_upsert_graph": {
        const incomingNodes = Array.isArray(args.nodes) ? args.nodes : [];
        const incomingEdges = Array.isArray(args.edges) ? args.edges : [];
        const defaultCluster =
          typeof args.cluster === "string" && args.cluster.trim()
            ? args.cluster.trim()
            : session.title;

        const graph = this.store.getGraph();
        const nodeMap = new Map<string, ConceptNode>(graph.nodes.map((n) => [n.id, n]));
        const focusSet = new Set<string>(session.focusNodeIds);

        for (const raw of incomingNodes) {
          const r = raw as Record<string, unknown>;
          const id = slugify(String(r.id || r.title || ""));
          const existing = nodeMap.get(id);

          // Preserve verified/understood mastery if a new session re-references an already-mastered node as "unseen".
          const incomingStatus = typeof r.status === "string" ? (r.status as NodeStatus) : undefined;
          let status: NodeStatus = existing?.status ?? "unseen";
          if (incomingStatus && VALID_STATUSES.has(incomingStatus)) {
            const downgradeToUnseen =
              incomingStatus === "unseen" && existing && existing.status !== "unseen";
            if (!downgradeToUnseen) {
              status = incomingStatus;
            }
          }

          const cluster =
            typeof r.cluster === "string" && r.cluster.trim()
              ? r.cluster.trim()
              : existing?.cluster || defaultCluster;

          const merged: ConceptNode = {
            id,
            title: String(r.title || existing?.title || id),
            cluster,
            summary:
              typeof r.summary === "string" && r.summary.trim()
                ? r.summary
                : (existing?.summary ?? ""),
            premises: Array.isArray(r.premises)
              ? Array.from(new Set([...(existing?.premises ?? []), ...r.premises.map(String)]))
              : (existing?.premises ?? []),
            claims: Array.isArray(r.claims)
              ? Array.from(new Set([...(existing?.claims ?? []), ...r.claims.map(String)]))
              : (existing?.claims ?? []),
            status,
            isCrux: typeof r.isCrux === "boolean" ? r.isCrux : (existing?.isCrux ?? false),
            revealed:
              typeof r.revealed === "boolean"
                ? r.revealed || Boolean(existing?.revealed)
                : (existing?.revealed ?? false),
            recallStage: existing?.recallStage ?? 0,
            nextReviewAt: existing?.nextReviewAt ?? null,
            sessionIds: Array.from(new Set([...(existing?.sessionIds ?? []), session.id])),
            updatedAt: now,
          };

          nodeMap.set(id, merged);
          focusSet.add(id);
        }

        graph.nodes = Array.from(nodeMap.values());

        if (incomingEdges.length > 0) {
          const edgeMap = new Map<string, GraphEdge>(graph.edges.map((e) => [e.id, e]));
          for (const raw of incomingEdges) {
            const r = raw as Record<string, unknown>;
            const source = slugify(String(r.source || ""));
            const target = slugify(String(r.target || ""));
            if (!source || !target || source === target) continue;
            if (!nodeMap.has(source) || !nodeMap.has(target)) continue;
            const id = `${source}->${target}`;
            edgeMap.set(id, {
              id,
              source,
              target,
              label: typeof r.label === "string" && r.label ? r.label : undefined,
            });
          }
          graph.edges = Array.from(edgeMap.values());
        }

        session.focusNodeIds = Array.from(focusSet);

        if (typeof args.activeNodeId === "string" && args.activeNodeId) {
          const activeId = slugify(args.activeNodeId);
          const found = nodeMap.get(activeId);
          if (found) {
            found.revealed = true;
            if (found.status === "unseen") found.status = "in-progress";
            session.activeNodeId = found.id;
          }
        } else if (!session.activeNodeId && session.focusNodeIds.length > 0) {
          const first =
            session.focusNodeIds.map((id) => nodeMap.get(id)).find((n) => n?.revealed) ||
            nodeMap.get(session.focusNodeIds[0]);
          if (first) {
            first.revealed = true;
            if (first.status === "unseen") first.status = "in-progress";
            session.activeNodeId = first.id;
          }
        }

        this.store.saveGraph(graph);
        this.store.saveSession(session);
        const hydrated = emitHydrated(`Global Graph updated (${graph.nodes.length} total nodes)`);
        return `Synced into Global Knowledge Graph (${graph.nodes.length} total global nodes; ${hydrated.nodes.length} nodes in this session's view).`;
      }

      case "harness_reveal_next": {
        const graph = this.store.getGraph();
        const slice = sliceGraphForSession(graph, session);
        let revealed: ConceptNode | null = null;

        if (typeof args.nodeId === "string" && args.nodeId) {
          const targetId = slugify(args.nodeId);
          const found = graph.nodes.find((n) => n.id === targetId);
          if (!found) throw new Error(`Node "${targetId}" not found in Global Graph.`);
          found.revealed = true;
          if (found.status === "unseen") found.status = "in-progress";
          if (!found.sessionIds.includes(session.id)) found.sessionIds.push(session.id);
          found.updatedAt = now;
          if (!session.focusNodeIds.includes(found.id)) session.focusNodeIds.push(found.id);
          session.activeNodeId = found.id;
          revealed = found;
        } else {
          const next = revealNextNodeInSlice(slice.nodes, slice.edges, session.activeNodeId);
          if (next) {
            const globalNode = graph.nodes.find((n) => n.id === next.id)!;
            globalNode.revealed = true;
            if (globalNode.status === "unseen") globalNode.status = "in-progress";
            if (!globalNode.sessionIds.includes(session.id)) globalNode.sessionIds.push(session.id);
            globalNode.updatedAt = now;
            if (!session.focusNodeIds.includes(globalNode.id)) session.focusNodeIds.push(globalNode.id);
            session.activeNodeId = globalNode.id;
            revealed = globalNode;
          }
        }

        if (!revealed) {
          return "All concept nodes in this scope have already been revealed or completed. Ready for Lock-in Practice.";
        }

        this.store.saveGraph(graph);
        this.store.saveSession(session);
        emitHydrated(`Revealed: ${revealed.title}`);
        return `Revealed and focused node "${revealed.id}" (${revealed.title}, isCrux=${revealed.isCrux}).`;
      }

      case "harness_update_mastery": {
        const nodeId = slugify(String(args.nodeId || ""));
        const graph = this.store.getGraph();
        const node = graph.nodes.find((n) => n.id === nodeId);
        if (!node) throw new Error(`Node "${nodeId}" not found in Global Graph.`);
        const status = String(args.status || "") as NodeStatus;
        if (!VALID_STATUSES.has(status)) throw new Error(`Invalid status: ${status}`);

        node.status = status;
        node.revealed = true;
        if (typeof args.summary === "string") node.summary = args.summary;
        if (Array.isArray(args.premises)) {
          node.premises = Array.from(new Set([...node.premises, ...args.premises.map(String)]));
        }
        if (Array.isArray(args.claims)) {
          node.claims = Array.from(new Set([...node.claims, ...args.claims.map(String)]));
        }
        if (typeof args.isCrux === "boolean") node.isCrux = args.isCrux;
        if (!node.sessionIds.includes(session.id)) node.sessionIds.push(session.id);
        node.updatedAt = now;

        if (!session.focusNodeIds.includes(node.id)) session.focusNodeIds.push(node.id);
        if (status === "understood" || status === "verified" || status === "gap") {
          session.passiveStreak = 0;
        }

        this.store.saveGraph(graph);
        this.store.saveSession(session);
        emitHydrated(`${node.title} -> ${status}`);
        return `Updated global node "${node.id}" to status "${status}" and synced Vault Markdown.`;
      }

      case "harness_start_practice": {
        const mode = args.mode === "procedural" ? "procedural" : "conceptual";
        const targetNodeIds = Array.isArray(args.targetNodeIds)
          ? args.targetNodeIds.map((x) => slugify(String(x)))
          : session.activeNodeId
            ? [session.activeNodeId]
            : [];
        const prompt = String(args.prompt || "").trim();
        const hints = Array.isArray(args.hints) ? args.hints.map(String).slice(0, 3) : [];

        session.phase = "practice";
        session.graphMode = "full";
        session.practice = {
          active: true,
          mode,
          targetNodeIds,
          prompt,
          hints,
          hintsRevealed: 0,
          status: "active",
        };
        if (targetNodeIds[0]) {
          session.activeNodeId = targetNodeIds[0];
          for (const tid of targetNodeIds) {
            if (!session.focusNodeIds.includes(tid)) session.focusNodeIds.push(tid);
          }
        }

        this.store.saveSession(session);
        emitHydrated(`Practice started (${mode})`);
        return `Practice card opened (${mode}) for [${targetNodeIds.join(", ")}] with ${hints.length} hints. Graph switched to full mode.`;
      }

      case "harness_record_practice_result": {
        const passed = Boolean(args.passed);
        const feedback = String(args.feedback || "").trim();
        const targetIds = Array.isArray(args.targetNodeIds)
          ? args.targetNodeIds.map((x) => slugify(String(x)))
          : (session.practice?.targetNodeIds ?? (session.activeNodeId ? [session.activeNodeId] : []));

        const graph = this.store.getGraph();
        const scheduledSummary: string[] = [];
        for (const id of targetIds) {
          const node = graph.nodes.find((n) => n.id === id);
          if (!node) continue;
          const next = advanceRecall(node.recallStage, passed);
          node.recallStage = next.recallStage;
          node.nextReviewAt = next.nextReviewAt;
          node.status = passed ? "verified" : "gap";
          node.revealed = true;
          if (!node.sessionIds.includes(session.id)) node.sessionIds.push(session.id);
          node.updatedAt = now;
          scheduledSummary.push(
            `${node.id}: ${node.status}, nextReview=${node.nextReviewAt} (stage ${node.recallStage})`,
          );
        }

        if (session.practice) {
          session.practice.active = false;
          session.practice.status = passed ? "passed" : "needs_review";
          session.practice.feedback = feedback;
        }

        session.phase = passed ? "retain" : "map_deepen";
        session.graphMode = "full";
        session.passiveStreak = 0;

        this.store.saveGraph(graph);
        this.store.saveSession(session);
        emitHydrated(passed ? "Practice passed & scheduled" : "Practice needs repair");
        return `Recorded practice result (passed=${passed}) in Global Knowledge Graph. ${scheduledSummary.join("; ")}.`;
      }

      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }
}
