import dagre from "@dagrejs/dagre";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { useMemo, useState } from "react";
import { projectGraphView } from "../../core/graph.ts";
import type { ConceptNode, GraphMode, NodeStatus, TopicState } from "../../core/types.ts";

interface ConceptFlowData extends Record<string, unknown> {
  concept: ConceptNode;
  visibility: "visible" | "frontier";
  isActive: boolean;
}

const STATUS_STYLE: Record<NodeStatus, { label: string; fg: string; bg: string }> = {
  verified: { label: "Verified", fg: "var(--status-verified)", bg: "var(--status-verified-bg)" },
  understood: { label: "Understood", fg: "var(--status-understood)", bg: "var(--status-understood-bg)" },
  "in-progress": { label: "Aktif", fg: "var(--status-progress)", bg: "var(--status-progress-bg)" },
  gap: { label: "Gap", fg: "var(--status-gap)", bg: "var(--status-gap-bg)" },
  skipped: { label: "Skip", fg: "var(--status-skipped)", bg: "var(--status-skipped-bg)" },
  unseen: { label: "Baru", fg: "var(--status-unseen)", bg: "var(--status-unseen-bg)" },
};

function ConceptFlowNode({ data }: NodeProps<Node<ConceptFlowData>>) {
  const { concept, visibility, isActive } = data;
  const st = STATUS_STYLE[concept.status];
  return (
    <div
      className={`concept-node ${visibility === "frontier" ? "frontier" : ""} ${
        isActive ? "active-focus" : ""
      }`}
    >
      <Handle type="target" position={Position.Top} style={{ background: "var(--border-strong)" }} />
      <div className="concept-node-head">
        <span className="concept-status-tag" style={{ color: st.fg, background: st.bg }}>
          {visibility === "frontier" ? "Berikutnya" : st.label}
        </span>
        {concept.isCrux && <span className="concept-crux-tag">CRUX</span>}
      </div>
      <div className="concept-node-title">{concept.title}</div>
      <Handle type="source" position={Position.Bottom} style={{ background: "var(--border-strong)" }} />
    </div>
  );
}

const NODE_TYPES = { concept: ConceptFlowNode };

function layoutNodes(
  nodes: Array<ConceptNode & { visibility: "visible" | "frontier" }>,
  edges: TopicState["edges"],
  activeNodeId: string | null,
): { flowNodes: Node<ConceptFlowData>[]; flowEdges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: "TB", nodesep: 42, ranksep: 64, marginx: 24, marginy: 24 });

  for (const n of nodes) {
    g.setNode(n.id, { width: 210, height: 74 });
  }
  for (const e of edges) {
    g.setEdge(e.source, e.target);
  }
  dagre.layout(g);

  const flowNodes: Node<ConceptFlowData>[] = nodes.map((n) => {
    const pos = g.node(n.id);
    return {
      id: n.id,
      type: "concept",
      position: { x: (pos?.x ?? 0) - 105, y: (pos?.y ?? 0) - 37 },
      data: {
        concept: n,
        visibility: n.visibility,
        isActive: n.id === activeNodeId,
      },
    };
  });

  const flowEdges: Edge[] = edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    label: e.label,
    style: { stroke: "var(--border-strong)", strokeWidth: 1.5 },
    labelStyle: { fill: "var(--text-muted)", fontSize: 11 },
  }));

  return { flowNodes, flowEdges };
}

interface GraphPanelProps {
  topic: TopicState;
  running: boolean;
  onChangeMode: (mode: GraphMode) => void;
  onFocusNode: (nodeId: string) => void;
  onDeepdiveNode: (nodeId: string) => void;
  onSkipNode: (nodeId: string) => void;
}

export function GraphPanel({
  topic,
  running,
  onChangeMode,
  onFocusNode,
  onDeepdiveNode,
  onSkipNode,
}: GraphPanelProps) {
  const [inspectedId, setInspectedId] = useState<string | null>(null);

  const projection = useMemo(
    () => projectGraphView(topic.nodes, topic.edges, topic.graphMode, topic.activeNodeId),
    [topic.nodes, topic.edges, topic.graphMode, topic.activeNodeId],
  );

  const { flowNodes, flowEdges } = useMemo(
    () => layoutNodes(projection.nodes, projection.edges, topic.activeNodeId),
    [projection.nodes, projection.edges, topic.activeNodeId],
  );

  const inspectedNode =
    topic.nodes.find((n) => n.id === inspectedId) ??
    topic.nodes.find((n) => n.id === topic.activeNodeId) ??
    null;

  return (
    <section className="graph-panel" aria-label="Knowledge Graph">
      <div className="graph-toolbar">
        <div className="segmented" role="tablist" aria-label="Mode Visualisasi Graph">
          <button
            type="button"
            role="tab"
            aria-selected={topic.graphMode === "journey"}
            className={topic.graphMode === "journey" ? "active" : ""}
            onClick={() => onChangeMode("journey")}
          >
            Mode Jalan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={topic.graphMode === "full"}
            className={topic.graphMode === "full" ? "active" : ""}
            onClick={() => onChangeMode("full")}
          >
            Menyeluruh ({topic.nodes.length})
          </button>
        </div>

        <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
          {topic.graphMode === "journey" && projection.hiddenCount > 0
            ? `${projection.hiddenCount} node masih tertutup`
            : `${topic.nodes.filter((n) => n.status === "verified").length}/${topic.nodes.length} teruji`}
        </span>
      </div>

      {topic.nodes.length === 0 ? (
        <div className="empty-pane">
          <h2>Peta Konsep Belum Terbentuk</h2>
          <p>
            Kirim pesan pertama di sebelah kiri agar agen memetakan konsep dasar topik ini secara bertahap dan
            menyimpannya ke Vault Obsidian.
          </p>
        </div>
      ) : (
        <div className="graph-canvas-wrap">
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            fitView
            fitViewOptions={{ padding: 0.24 }}
            onNodeClick={(_, node) => setInspectedId(node.id)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={28} size={1} color="var(--border-subtle)" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      )}

      {inspectedNode && (
        <div className="node-inspector" aria-label="Detail Konsep Terpilih">
          <div className="node-inspector-head">
            <div>
              <h3>{inspectedNode.title}</h3>
              <span style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                Status: {STATUS_STYLE[inspectedNode.status].label}
                {inspectedNode.isCrux ? " / CRUX" : ""}
                {inspectedNode.nextReviewAt ? ` / Recall: ${inspectedNode.nextReviewAt}` : ""}
              </span>
            </div>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-ghost"
                disabled={running}
                onClick={() => onFocusNode(inspectedNode.id)}
              >
                Fokus
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={running}
                onClick={() => onDeepdiveNode(inspectedNode.id)}
              >
                Deepdive
              </button>
              <button
                type="button"
                className="btn-ghost"
                disabled={running}
                onClick={() => onSkipNode(inspectedNode.id)}
              >
                Skip
              </button>
            </div>
          </div>

          {inspectedNode.summary && (
            <p style={{ margin: "0 0 8px", fontSize: "13px", color: "var(--text-secondary)" }}>
              {inspectedNode.summary}
            </p>
          )}

          {inspectedNode.premises.length > 0 && (
            <div>
              <strong style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>PREMISES</strong>
              <ul className="node-inspector-list">
                {inspectedNode.premises.map((p, idx) => (
                  <li key={idx}>{p}</li>
                ))}
              </ul>
            </div>
          )}

          {inspectedNode.claims.length > 0 && (
            <div>
              <strong style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>CLAIMS</strong>
              <ul className="node-inspector-list">
                {inspectedNode.claims.map((c, idx) => (
                  <li key={idx}>{c}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="graph-legend" aria-label="Legenda Status Node">
        {(["verified", "understood", "in-progress", "gap", "skipped"] as NodeStatus[]).map((st) => (
          <span key={st} className="legend-item">
            <span className="legend-swatch" style={{ background: STATUS_STYLE[st].fg }} />
            <span>{STATUS_STYLE[st].label}</span>
          </span>
        ))}
      </div>
    </section>
  );
}
