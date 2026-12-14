import type { IncomingMessage, ServerResponse } from "node:http";
import { revealNextNode, slugify } from "../core/graph.ts";
import { advanceRecall, computeTopicNextReview } from "../core/scheduler.ts";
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
    description: "Read the current BelajarHarness topic state, phase, knowledge graph nodes/edges, and active practice.",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string", description: "Topic slug from [HARNESS_STATE]" },
      },
      required: ["topicId"],
    },
  },
  {
    name: "harness_set_phase",
    description: "Transition the learning session phase (orient, explore, map_deepen, practice, retain) and optionally graphMode or subjectType.",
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
    description: "Create or update concept nodes and directed dependency edges in the topic Knowledge Graph (also syncs Obsidian .md & Mermaid).",
    inputSchema: {
      type: "object",
      properties: {
        topicId: { type: "string" },
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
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
    description: "Record implicit or explicit understanding for a single concept node (status, premises, claims, summary).",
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
    description: "Start a Lock-in Practice challenge card (conceptual Feynman/study case OR procedural step-by-step problem with 3 graduated hints). Automatically switches graph to full mode.",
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
    description: "Record whether the user's Lock-in Practice attempt passed or needs repair. Updates mastery status and schedules H+2/H+7/H+21 spaced recall.",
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
        serverInfo: { name: "belajar-harness-core", version: "0.1.0" },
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
    const topicId = String(args.topicId || "");
    const topic = this.store.getTopic(topicId);
    if (!topic) {
      throw new Error(`Topic "${topicId}" not found.`);
    }

    const now = new Date().toISOString();

    switch (name) {
      case "harness_get_state": {
        return JSON.stringify(
          {
            id: topic.id,
            title: topic.title,
            phase: topic.phase,
            graphMode: topic.graphMode,
            subjectType: topic.subjectType,
            activeNodeId: topic.activeNodeId,
            passiveStreak: topic.passiveStreak,
            nodes: topic.nodes,
            edges: topic.edges,
            practice: topic.practice,
          },
          null,
          2,
        );
      }

      case "harness_set_phase": {
        const phase = String(args.phase || "") as Phase;
        if (!VALID_PHASES.has(phase)) throw new Error(`Invalid phase: ${phase}`);
        topic.phase = phase;
        if (args.graphMode === "journey" || args.graphMode === "full") {
          topic.graphMode = args.graphMode as GraphMode;
        } else if (phase === "practice" || phase === "retain") {
          topic.graphMode = "full";
        } else if (phase === "map_deepen") {
          topic.graphMode = "journey";
        }
        if (
          args.subjectType === "auto" ||
          args.subjectType === "conceptual" ||
          args.subjectType === "procedural"
        ) {
          topic.subjectType = args.subjectType as SubjectType;
        }
        if (typeof args.activeNodeId === "string" && args.activeNodeId) {
          const targetId = slugify(args.activeNodeId);
          const found = topic.nodes.find((n) => n.id === targetId);
          if (found) {
            found.revealed = true;
            if (found.status === "unseen") found.status = "in-progress";
            topic.activeNodeId = found.id;
          }
        }
        this.store.saveTopic(topic);
        this.onTopicUpdated(topic, `Phase -> ${phase}`);
        return `Updated phase to "${phase}" (graphMode=${topic.graphMode}).`;
      }

      case "harness_upsert_graph": {
        const incomingNodes = Array.isArray(args.nodes) ? args.nodes : [];
        const incomingEdges = Array.isArray(args.edges) ? args.edges : [];
        const nodeMap = new Map<string, ConceptNode>(topic.nodes.map((n) => [n.id, n]));

        for (const raw of incomingNodes) {
          const r = raw as Record<string, unknown>;
          const id = slugify(String(r.id || r.title || ""));
          const existing = nodeMap.get(id);
          const statusCandidate = String(r.status || existing?.status || "unseen") as NodeStatus;
          const status: NodeStatus = VALID_STATUSES.has(statusCandidate)
            ? statusCandidate
            : "unseen";

          const merged: ConceptNode = {
            id,
            title: String(r.title || existing?.title || id),
            summary: typeof r.summary === "string" ? r.summary : (existing?.summary ?? ""),
            premises: Array.isArray(r.premises)
              ? r.premises.map(String)
              : (existing?.premises ?? []),
            claims: Array.isArray(r.claims) ? r.claims.map(String) : (existing?.claims ?? []),
            status,
            isCrux: typeof r.isCrux === "boolean" ? r.isCrux : (existing?.isCrux ?? false),
            revealed: typeof r.revealed === "boolean" ? r.revealed : (existing?.revealed ?? false),
            recallStage: existing?.recallStage ?? 0,
            nextReviewAt: existing?.nextReviewAt ?? null,
            updatedAt: now,
          };
          nodeMap.set(id, merged);
        }

        topic.nodes = Array.from(nodeMap.values());

        if (incomingEdges.length > 0) {
          const edgeMap = new Map<string, GraphEdge>(topic.edges.map((e) => [e.id, e]));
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
          topic.edges = Array.from(edgeMap.values());
        }

        if (typeof args.activeNodeId === "string" && args.activeNodeId) {
          const activeId = slugify(args.activeNodeId);
          const found = topic.nodes.find((n) => n.id === activeId);
          if (found) {
            found.revealed = true;
            if (found.status === "unseen") found.status = "in-progress";
            topic.activeNodeId = found.id;
          }
        } else if (!topic.activeNodeId && topic.nodes.length > 0) {
          const firstRevealed = topic.nodes.find((n) => n.revealed) || topic.nodes[0];
          firstRevealed.revealed = true;
          if (firstRevealed.status === "unseen") firstRevealed.status = "in-progress";
          topic.activeNodeId = firstRevealed.id;
        }

        this.store.saveTopic(topic);
        this.onTopicUpdated(topic, `Graph updated (${topic.nodes.length} nodes)`);
        return `Synced ${topic.nodes.length} nodes and ${topic.edges.length} edges to Obsidian Vault.`;
      }

      case "harness_reveal_next": {
        let revealed: ConceptNode | null = null;
        if (typeof args.nodeId === "string" && args.nodeId) {
          const targetId = slugify(args.nodeId);
          const found = topic.nodes.find((n) => n.id === targetId);
          if (!found) throw new Error(`Node "${targetId}" not found.`);
          found.revealed = true;
          if (found.status === "unseen") found.status = "in-progress";
          found.updatedAt = now;
          topic.activeNodeId = found.id;
          revealed = found;
        } else {
          revealed = revealNextNode(topic);
          if (revealed) revealed.updatedAt = now;
        }

        if (!revealed) {
          return "All concept nodes have already been revealed or completed. Ready for Lock-in Practice.";
        }
        this.store.saveTopic(topic);
        this.onTopicUpdated(topic, `Revealed: ${revealed.title}`);
        return `Revealed and focused node "${revealed.id}" (${revealed.title}, isCrux=${revealed.isCrux}).`;
      }

      case "harness_update_mastery": {
        const nodeId = slugify(String(args.nodeId || ""));
        const node = topic.nodes.find((n) => n.id === nodeId);
        if (!node) throw new Error(`Node "${nodeId}" not found.`);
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
        node.updatedAt = now;

        // Reset passive streak when mastery progresses via real check/explanation.
        if (status === "understood" || status === "verified" || status === "gap") {
          topic.passiveStreak = 0;
        }

        this.store.saveTopic(topic);
        this.onTopicUpdated(topic, `${node.title} -> ${status}`);
        return `Updated node "${node.id}" to status "${status}" and synced Vault Markdown.`;
      }

      case "harness_start_practice": {
        const mode = args.mode === "procedural" ? "procedural" : "conceptual";
        const targetNodeIds = Array.isArray(args.targetNodeIds)
          ? args.targetNodeIds.map((x) => slugify(String(x)))
          : topic.activeNodeId
            ? [topic.activeNodeId]
            : [];
        const prompt = String(args.prompt || "").trim();
        const hints = Array.isArray(args.hints) ? args.hints.map(String).slice(0, 3) : [];

        topic.phase = "practice";
        topic.graphMode = "full";
        topic.practice = {
          active: true,
          mode,
          targetNodeIds,
          prompt,
          hints,
          hintsRevealed: 0,
          status: "active",
        };
        if (targetNodeIds[0]) {
          topic.activeNodeId = targetNodeIds[0];
        }

        this.store.saveTopic(topic);
        this.onTopicUpdated(topic, `Practice started (${mode})`);
        return `Practice card opened (${mode}) for [${targetNodeIds.join(", ")}] with ${hints.length} hints. Graph switched to full mode.`;
      }

      case "harness_record_practice_result": {
        const passed = Boolean(args.passed);
        const feedback = String(args.feedback || "").trim();
        const targetIds = Array.isArray(args.targetNodeIds)
          ? args.targetNodeIds.map((x) => slugify(String(x)))
          : (topic.practice?.targetNodeIds ?? (topic.activeNodeId ? [topic.activeNodeId] : []));

        const scheduledSummary: string[] = [];
        for (const id of targetIds) {
          const node = topic.nodes.find((n) => n.id === id);
          if (!node) continue;
          const next = advanceRecall(node.recallStage, passed);
          node.recallStage = next.recallStage;
          node.nextReviewAt = next.nextReviewAt;
          node.status = passed ? "verified" : "gap";
          node.revealed = true;
          node.updatedAt = now;
          scheduledSummary.push(`${node.id}: ${node.status}, nextReview=${node.nextReviewAt} (stage ${node.recallStage})`);
        }

        if (topic.practice) {
          topic.practice.active = false;
          topic.practice.status = passed ? "passed" : "needs_review";
          topic.practice.feedback = feedback;
        }

        topic.phase = passed ? "retain" : "map_deepen";
        topic.graphMode = "full";
        topic.passiveStreak = 0;
        topic.nextReviewAt = computeTopicNextReview(topic.nodes);

        this.store.saveTopic(topic);
        this.onTopicUpdated(topic, passed ? "Practice passed & scheduled" : "Practice needs repair");
        return `Recorded practice result (passed=${passed}). ${scheduledSummary.join("; ")}.`;
      }

      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }
}
