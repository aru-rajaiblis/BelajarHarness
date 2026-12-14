import type {
  ConceptNode,
  GlobalKnowledgeGraph,
  GraphEdge,
  GraphMode,
  NodeStatus,
  SessionRecord,
} from "./types.ts";

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "untitled-topic"
  );
}

/**
 * Extracts the relevant slice of the Global Knowledge Graph for a given chat session:
 * all `focusNodeIds` + any nodes sharing the same cluster(s) + 1-hop cross-cluster neighbors.
 */
export function sliceGraphForSession(
  graph: GlobalKnowledgeGraph,
  session: SessionRecord,
): { nodes: ConceptNode[]; edges: GraphEdge[] } {
  if (session.focusNodeIds.length === 0) {
    return { nodes: [], edges: [] };
  }

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const included = new Set<string>();
  const clusters = new Set<string>();

  for (const id of session.focusNodeIds) {
    const n = nodeMap.get(id);
    if (!n) continue;
    included.add(n.id);
    if (n.cluster) clusters.add(n.cluster.toLowerCase());
  }

  if (session.activeNodeId && nodeMap.has(session.activeNodeId)) {
    const active = nodeMap.get(session.activeNodeId)!;
    included.add(active.id);
    if (active.cluster) clusters.add(active.cluster.toLowerCase());
  }

  // Pull in sibling nodes in the same cluster(s) so sessions on the same theme see the full shared map!
  for (const n of graph.nodes) {
    if (n.cluster && clusters.has(n.cluster.toLowerCase())) {
      included.add(n.id);
    }
  }

  // Pull in 1-hop directly connected prerequisites/downstream nodes across clusters
  const seedIds = new Set(included);
  for (const e of graph.edges) {
    if (seedIds.has(e.source)) included.add(e.target);
    if (seedIds.has(e.target)) included.add(e.source);
  }

  const nodes = graph.nodes.filter((n) => included.has(n.id));
  const edges = graph.edges.filter((e) => included.has(e.source) && included.has(e.target));
  return { nodes, edges };
}

/**
 * Computes which nodes & edges are visible under the current graph mode.
 * - "full": shows every node & edge in the session slice.
 * - "journey": progressive reveal (fog-of-war). Shows revealed/active/visited nodes
 *   plus their immediate frontier (1 hop downstream) as dimmed preview nodes.
 */
export function projectGraphView(
  nodes: ConceptNode[],
  edges: GraphEdge[],
  mode: GraphMode,
  activeNodeId: string | null,
): {
  nodes: Array<ConceptNode & { visibility: "visible" | "frontier" }>;
  edges: GraphEdge[];
  hiddenCount: number;
} {
  if (mode === "full") {
    return {
      nodes: nodes.map((n) => ({ ...n, visibility: "visible" })),
      edges,
      hiddenCount: 0,
    };
  }

  const visibleIds = new Set<string>();
  for (const n of nodes) {
    if (
      n.revealed ||
      n.id === activeNodeId ||
      n.status === "in-progress" ||
      n.status === "understood" ||
      n.status === "verified" ||
      n.status === "gap" ||
      n.status === "skipped"
    ) {
      visibleIds.add(n.id);
    }
  }

  if (visibleIds.size === 0 && nodes.length > 0) {
    const targets = new Set(edges.map((e) => e.target));
    const roots = nodes.filter((n) => !targets.has(n.id));
    for (const r of roots.length > 0 ? roots : [nodes[0]]) {
      visibleIds.add(r.id);
    }
  }

  const frontierIds = new Set<string>();
  for (const e of edges) {
    if (visibleIds.has(e.source) && !visibleIds.has(e.target)) {
      frontierIds.add(e.target);
    }
  }

  const included = new Set([...visibleIds, ...frontierIds]);
  const projectedNodes = nodes
    .filter((n) => included.has(n.id))
    .map((n) => ({
      ...n,
      visibility: visibleIds.has(n.id) ? ("visible" as const) : ("frontier" as const),
    }));

  const projectedEdges = edges.filter((e) => included.has(e.source) && included.has(e.target));

  return {
    nodes: projectedNodes,
    edges: projectedEdges,
    hiddenCount: Math.max(0, nodes.length - projectedNodes.length),
  };
}

export function revealNextNodeInSlice(
  nodes: ConceptNode[],
  edges: GraphEdge[],
  activeNodeId: string | null,
): ConceptNode | null {
  if (activeNodeId) {
    const outgoing = edges
      .filter((e) => e.source === activeNodeId)
      .map((e) => nodes.find((n) => n.id === e.target))
      .filter((n): n is ConceptNode => Boolean(n));
    const nextUnseen = outgoing.find((n) => !n.revealed || n.status === "unseen");
    if (nextUnseen) {
      nextUnseen.revealed = true;
      if (nextUnseen.status === "unseen") nextUnseen.status = "in-progress";
      return nextUnseen;
    }
  }

  const doneStatuses = new Set<NodeStatus>(["understood", "verified", "skipped"]);
  const nextCandidate = nodes.find((n) => {
    if (doneStatuses.has(n.status)) return false;
    const prereqs = edges.filter((e) => e.target === n.id).map((e) => e.source);
    return prereqs.every((pid) => {
      const p = nodes.find((x) => x.id === pid);
      return !p || doneStatuses.has(p.status);
    });
  });

  if (nextCandidate) {
    nextCandidate.revealed = true;
    if (nextCandidate.status === "unseen") nextCandidate.status = "in-progress";
    return nextCandidate;
  }

  return null;
}

const MERMAID_CLASS_BY_STATUS: Record<NodeStatus, string> = {
  verified: "verified",
  understood: "understood",
  "in-progress": "activeNode",
  gap: "gap",
  skipped: "skipped",
  unseen: "unseen",
};

function sanitizeMermaidId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_]/g, "_");
  return /^[a-zA-Z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function escapeMermaidLabel(label: string): string {
  return label.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
}

export function exportMermaidGraph(nodes: ConceptNode[], edges: GraphEdge[]): string {
  if (nodes.length === 0) {
    return 'flowchart TD\n    empty["Belum ada peta konsep — mulai sesi belajar pertama"]';
  }

  const lines: string[] = ["flowchart TD"];
  for (const node of nodes) {
    const mid = sanitizeMermaidId(node.id);
    const cruxTag = node.isCrux ? " [CRUX]" : "";
    const label = escapeMermaidLabel(`${node.title}${cruxTag}`);
    lines.push(`    ${mid}["${label}"]:::${MERMAID_CLASS_BY_STATUS[node.status]}`);
  }

  for (const edge of edges) {
    const src = sanitizeMermaidId(edge.source);
    const dst = sanitizeMermaidId(edge.target);
    if (edge.label) {
      lines.push(`    ${src} -->|"${escapeMermaidLabel(edge.label)}"| ${dst}`);
    } else {
      lines.push(`    ${src} --> ${dst}`);
    }
  }

  lines.push("    classDef verified fill:#1f6f54,stroke:#14523d,color:#ffffff");
  lines.push("    classDef understood fill:#2c5e8a,stroke:#1e4466,color:#ffffff");
  lines.push("    classDef activeNode fill:#b45309,stroke:#78350f,color:#ffffff");
  lines.push("    classDef gap fill:#9f1239,stroke:#6b0d26,color:#ffffff");
  lines.push("    classDef skipped fill:#6b7280,stroke:#4b5563,color:#ffffff");
  lines.push("    classDef unseen fill:#e5e7eb,stroke:#9ca3af,color:#1f2937");

  return lines.join("\n");
}
