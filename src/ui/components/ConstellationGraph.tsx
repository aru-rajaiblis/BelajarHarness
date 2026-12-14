import { useEffect, useMemo, useRef, useState } from "react";
import type { ConceptNode, NodeStatus } from "../../core/types.ts";
import type { GraphTopicPayload } from "../api.ts";

interface PositionedNode {
  key: string;
  topicId: string;
  topicTitle: string;
  clusterIndex: number;
  hueRgb: [number, number, number];
  node: ConceptNode;
  x: number;
  y: number;
}

interface PositionedEdge {
  fromKey: string;
  toKey: string;
  crossTopic: boolean;
  hueRgb: [number, number, number];
}

interface ClusterMeta {
  topicId: string;
  title: string;
  cx: number;
  cy: number;
  labelY: number;
  rx: number;
  ry: number;
  hueRgb: [number, number, number];
}

// Curated muted editorial constellation hues (distinct per topic cluster, never neon slop)
const CLUSTER_HUES: Array<[number, number, number]> = [
  [86, 176, 134],  // sage
  [96, 158, 212],  // steel blue
  [214, 152, 74],  // warm amber
  [168, 114, 194], // muted plum
  [214, 112, 82],  // terracotta
  [78, 172, 176],  // teal
  [164, 184, 92],  // olive
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function tokenizeTitle(s: string): Set<string> {
  const stop = new Set(["yang", "dengan", "untuk", "dalam", "pada", "dari", "atau", "the", "and", "for", "with"]);
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 5 && !stop.has(w)),
  );
}

function buildConstellationLayout(topics: GraphTopicPayload[]): {
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  clusters: ClusterMeta[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
} {
  const activeTopics = topics.filter((t) => t.nodes.length > 0);
  const allNodes: PositionedNode[] = [];
  const allEdges: PositionedEdge[] = [];
  const clusters: ClusterMeta[] = [];

  const clusterSpacingX = 210;
  const startX = -((activeTopics.length - 1) * clusterSpacingX) / 2;

  activeTopics.forEach((topic, cIdx) => {
    const hueRgb = CLUSTER_HUES[cIdx % CLUSTER_HUES.length];
    const centerX = startX + cIdx * clusterSpacingX;
    // Slight organic vertical wave across clusters so the skyline feels natural
    const baseYOffset = (hashString(topic.id) - 0.5) * 90;

    // Topological layer depth per node inside this topic
    const incoming = new Map<string, string[]>();
    const outgoing = new Map<string, string[]>();
    for (const n of topic.nodes) {
      incoming.set(n.id, []);
      outgoing.set(n.id, []);
    }
    for (const e of topic.edges) {
      if (incoming.has(e.target) && outgoing.has(e.source)) {
        incoming.get(e.target)!.push(e.source);
        outgoing.get(e.source)!.push(e.target);
      }
    }

    const depth = new Map<string, number>();
    const roots = topic.nodes.filter((n) => (incoming.get(n.id)?.length ?? 0) === 0);
    const queue = (roots.length > 0 ? roots : [topic.nodes[0]]).map((n) => ({ id: n.id, d: 0 }));
    while (queue.length > 0) {
      const { id, d } = queue.shift()!;
      if (depth.has(id) && depth.get(id)! >= d) continue;
      depth.set(id, d);
      for (const next of outgoing.get(id) ?? []) {
        if (d < 20) queue.push({ id: next, d: d + 1 });
      }
    }
    for (const n of topic.nodes) {
      if (!depth.has(n.id)) depth.set(n.id, 0);
    }

    // Group by layer
    const layers = new Map<number, ConceptNode[]>();
    for (const n of topic.nodes) {
      const d = depth.get(n.id) ?? 0;
      const arr = layers.get(d) ?? [];
      arr.push(n);
      layers.set(d, arr);
    }

    const sortedLayers = Array.from(layers.entries()).sort((a, b) => a[0] - b[0]);
    const layerStepY = 58;
    const totalH = Math.max(1, sortedLayers.length - 1) * layerStepY;
    const topY = baseYOffset - totalH / 2;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const [layerIdx, layerNodes] of sortedLayers) {
      const spreadX = Math.min(44, 130 / Math.max(1, layerNodes.length));
      layerNodes.forEach((node, i) => {
        const jx = (hashString(`${topic.id}:${node.id}:x`) - 0.5) * 26;
        const jy = (hashString(`${topic.id}:${node.id}:y`) - 0.5) * 20;
        const x = centerX + (i - (layerNodes.length - 1) / 2) * spreadX + jx;
        const y = topY + layerIdx * layerStepY + jy;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);

        allNodes.push({
          key: `${topic.id}:${node.id}`,
          topicId: topic.id,
          topicTitle: topic.title,
          clusterIndex: cIdx,
          hueRgb,
          node,
          x,
          y,
        });
      });
    }

    for (const e of topic.edges) {
      const fromKey = `${topic.id}:${e.source}`;
      const toKey = `${topic.id}:${e.target}`;
      if (
        topic.nodes.some((n) => n.id === e.source) &&
        topic.nodes.some((n) => n.id === e.target)
      ) {
        allEdges.push({ fromKey, toKey, crossTopic: false, hueRgb });
      }
    }

    clusters.push({
      topicId: topic.id,
      title: topic.title,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      labelY: (minY + maxY) / 2 + 4,
      rx: Math.max(68, (maxX - minX) / 2 + 54),
      ry: Math.max(92, (maxY - minY) / 2 + 62),
      hueRgb,
    });
  });

  // Detect subtle cross-topic conceptual bridges by shared significant words
  const tokensByNode = allNodes.map((pn) => tokenizeTitle(`${pn.node.title} ${pn.node.id}`));
  let crossCount = 0;
  for (let i = 0; i < allNodes.length && crossCount < 18; i++) {
    for (let j = i + 1; j < allNodes.length && crossCount < 18; j++) {
      if (allNodes[i].topicId === allNodes[j].topicId) continue;
      let shared = false;
      for (const tok of tokensByNode[i]) {
        if (tokensByNode[j].has(tok)) {
          shared = true;
          break;
        }
      }
      if (shared) {
        allEdges.push({
          fromKey: allNodes[i].key,
          toKey: allNodes[j].key,
          crossTopic: true,
          hueRgb: allNodes[i].hueRgb,
        });
        crossCount++;
      }
    }
  }

  let minX = -200;
  let maxX = 200;
  let minY = -160;
  let maxY = 160;
  if (allNodes.length > 0) {
    minX = Math.min(...clusters.map((c) => c.cx - c.rx));
    maxX = Math.max(...clusters.map((c) => c.cx + c.rx));
    minY = Math.min(...clusters.map((c) => c.cy - c.ry));
    maxY = Math.max(...clusters.map((c) => c.cy + c.ry));
  }

  return { nodes: allNodes, edges: allEdges, clusters, bounds: { minX, maxX, minY, maxY } };
}

const STATUS_LABEL: Record<NodeStatus, string> = {
  verified: "Verified",
  understood: "Understood",
  "in-progress": "Aktif",
  gap: "Gap",
  skipped: "Skip",
  unseen: "Baru",
};

interface ConstellationGraphProps {
  topics: GraphTopicPayload[];
  theme: "light" | "dark";
  onSelectTopicNode: (topicId: string, nodeId?: string) => void;
}

export function ConstellationGraph({
  topics,
  theme,
  onSelectTopicNode,
}: ConstellationGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [size, setSize] = useState({ width: 800, height: 480 });
  const [search, setSearch] = useState("");
  const [hovered, setHovered] = useState<{ node: PositionedNode; sx: number; sy: number } | null>(
    null,
  );
  const [hoveredClusterId, setHoveredClusterId] = useState<string | null>(null);

  // Camera transform: world -> screen: sx = x * scale + tx
  const [camera, setCamera] = useState({ tx: 0, ty: 0, scale: 1 });
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origTx: number;
    origTy: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origTx: 0, origTy: 0 });

  const layout = useMemo(() => buildConstellationLayout(topics), [topics]);
  const nodeByKey = useMemo(
    () => new Map(layout.nodes.map((n) => [n.key, n])),
    [layout.nodes],
  );

  // Resize observer
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-fit camera whenever layout or canvas size changes
  const fitCamera = () => {
    const bw = Math.max(220, layout.bounds.maxX - layout.bounds.minX);
    const bh = Math.max(200, layout.bounds.maxY - layout.bounds.minY);
    const padX = Math.max(48, size.width * 0.08);
    const padY = Math.max(48, size.height * 0.1);
    const scale = Math.min(
      1.35,
      Math.max(0.45, Math.min((size.width - padX * 2) / bw, (size.height - padY * 2) / bh)),
    );
    const cx = (layout.bounds.minX + layout.bounds.maxX) / 2;
    const cy = (layout.bounds.minY + layout.bounds.maxY) / 2;
    setCamera({
      scale,
      tx: size.width / 2 - cx * scale,
      ty: size.height / 2 - cy * scale,
    });
  };

  useEffect(() => {
    fitCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, size.width, size.height]);

  const query = search.trim().toLowerCase();

  // Draw constellation on Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = theme === "dark";
    ctx.clearRect(0, 0, size.width, size.height);

    const toScreenX = (x: number) => x * camera.scale + camera.tx;
    const toScreenY = (y: number) => y * camera.scale + camera.ty;

    const matchingKeys = new Set<string>();
    if (query) {
      for (const pn of layout.nodes) {
        if (
          pn.node.title.toLowerCase().includes(query) ||
          pn.topicTitle.toLowerCase().includes(query) ||
          pn.node.summary.toLowerCase().includes(query)
        ) {
          matchingKeys.add(pn.key);
        }
      }
    }

    // 1. Soft per-cluster nebula aura
    for (const c of layout.clusters) {
      const sx = toScreenX(c.cx);
      const sy = toScreenY(c.cy);
      const rx = c.rx * camera.scale;
      const ry = c.ry * camera.scale;
      const [r, g, b] = c.hueRgb;
      const alpha = hoveredClusterId === c.topicId ? (isDark ? 0.2 : 0.16) : isDark ? 0.13 : 0.09;

      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(1, ry / Math.max(1, rx));
      const grad = ctx.createRadialGradient(0, 0, 4, 0, 0, rx);
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${alpha})`);
      grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${alpha * 0.42})`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. Hairline edges (intra-topic & cross-topic)
    for (const edge of layout.edges) {
      const a = nodeByKey.get(edge.fromKey);
      const b = nodeByKey.get(edge.toKey);
      if (!a || !b) continue;

      const isHighlighted =
        hovered?.node.key === a.key ||
        hovered?.node.key === b.key ||
        (query.length > 0 && (matchingKeys.has(a.key) || matchingKeys.has(b.key)));

      const dimmed = query.length > 0 && !matchingKeys.has(a.key) && !matchingKeys.has(b.key);
      const [r, g, bCol] = edge.hueRgb;

      ctx.save();
      ctx.beginPath();
      if (edge.crossTopic) ctx.setLineDash([3, 4]);
      ctx.moveTo(toScreenX(a.x), toScreenY(a.y));
      ctx.lineTo(toScreenX(b.x), toScreenY(b.y));

      if (isHighlighted) {
        ctx.strokeStyle = isDark ? `rgba(${r}, ${g}, ${bCol}, 0.72)` : `rgba(${r}, ${g}, ${bCol}, 0.85)`;
        ctx.lineWidth = 1.3;
      } else if (dimmed) {
        ctx.strokeStyle = isDark ? "rgba(255,255,255,0.04)" : "rgba(28,25,23,0.05)";
        ctx.lineWidth = 0.8;
      } else if (edge.crossTopic) {
        ctx.strokeStyle = isDark ? "rgba(255,255,255,0.12)" : "rgba(28,25,23,0.12)";
        ctx.lineWidth = 0.8;
      } else {
        ctx.strokeStyle = isDark ? "rgba(235,230,220,0.19)" : "rgba(28,25,23,0.19)";
        ctx.lineWidth = 0.9;
      }
      ctx.stroke();
      ctx.restore();
    }

    // 3. Star-like concept dots
    for (const pn of layout.nodes) {
      const sx = toScreenX(pn.x);
      const sy = toScreenY(pn.y);
      const isHovered = hovered?.node.key === pn.key;
      const isMatch = query.length > 0 && matchingKeys.has(pn.key);
      const dimmed = query.length > 0 && !isMatch;
      const [r, g, bCol] = pn.hueRgb;

      const baseRadius =
        pn.node.status === "verified"
          ? 3.7
          : pn.node.status === "in-progress" || pn.node.status === "understood"
            ? 3.1
            : pn.node.status === "gap"
              ? 3.3
              : 2.3;
      const radius = (isHovered ? baseRadius + 1.8 : isMatch ? baseRadius + 1.1 : baseRadius) *
        Math.max(0.85, Math.min(1.2, camera.scale));

      if (pn.node.isCrux && !dimmed) {
        ctx.beginPath();
        ctx.arc(sx, sy, radius + 3.2, 0, Math.PI * 2);
        ctx.strokeStyle = isDark ? `rgba(${r}, ${g}, ${bCol}, 0.55)` : `rgba(${r}, ${g}, ${bCol}, 0.7)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      if ((isHovered || isMatch || pn.node.status === "verified") && !dimmed) {
        ctx.beginPath();
        ctx.arc(sx, sy, radius + 4.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${r}, ${g}, ${bCol}, ${isHovered ? 0.34 : 0.18})`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      if (dimmed) {
        ctx.fillStyle = isDark ? "rgba(255,255,255,0.12)" : "rgba(28,25,23,0.14)";
      } else if (pn.node.status === "gap") {
        ctx.fillStyle = isDark ? "#f07b8c" : "#9f1c32";
      } else if (pn.node.status === "verified" || isHovered || isMatch) {
        ctx.fillStyle = isDark ? "#f6f2ea" : "#1c1917";
      } else if (pn.node.status === "in-progress" || pn.node.status === "understood") {
        ctx.fillStyle = isDark ? "rgba(240,235,225,0.85)" : "rgba(28,25,23,0.78)";
      } else {
        ctx.fillStyle = isDark ? "rgba(220,215,206,0.52)" : "rgba(28,25,23,0.42)";
      }
      ctx.fill();
    }

    // 4. Clean monospace cluster titles centered over each constellation
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const fontSize = Math.max(10.5, Math.min(13, 11.5 * camera.scale));
    ctx.font = `500 ${fontSize}px "IBM Plex Mono", ui-monospace, monospace`;

    for (const c of layout.clusters) {
      const sx = toScreenX(c.cx);
      const sy = toScreenY(c.labelY);
      const [r, g, bCol] = c.hueRgb;
      const isClusterHovered = hoveredClusterId === c.topicId || hovered?.node.topicId === c.topicId;

      const labelText = c.title.length > 26 ? `${c.title.slice(0, 24)}…` : c.title;
      // Subtle readable backdrop shadow behind label
      ctx.fillStyle = isDark ? "rgba(19, 20, 23, 0.72)" : "rgba(247, 244, 238, 0.78)";
      const textW = ctx.measureText(labelText).width;
      ctx.fillRect(sx - textW / 2 - 5, sy - fontSize / 2 - 2, textW + 10, fontSize + 4);

      if (isClusterHovered) {
        ctx.fillStyle = isDark ? "#f5f1e8" : "#1c1917";
      } else {
        ctx.fillStyle = isDark
          ? `rgba(${Math.min(255, r + 55)}, ${Math.min(255, g + 55)}, ${Math.min(255, bCol + 55)}, 0.88)`
          : `rgba(${Math.max(20, r - 45)}, ${Math.max(20, g - 45)}, ${Math.max(20, bCol - 45)}, 0.92)`;
      }
      ctx.fillText(labelText, sx, sy);
    }
  }, [layout, nodeByKey, size, camera, theme, hovered, hoveredClusterId, query]);

  const hitTest = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { node: null as PositionedNode | null, cluster: null as ClusterMeta | null, sx: 0, sy: 0 };
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;

    let closest: PositionedNode | null = null;
    let bestDist = 14;
    for (const pn of layout.nodes) {
      const nx = pn.x * camera.scale + camera.tx;
      const ny = pn.y * camera.scale + camera.ty;
      const d = Math.hypot(sx - nx, sy - ny);
      if (d < bestDist) {
        bestDist = d;
        closest = pn;
      }
    }

    if (closest) return { node: closest, cluster: null, sx, sy };

    // Hit-test topic cluster label area
    for (const c of layout.clusters) {
      const cx = c.cx * camera.scale + camera.tx;
      const cy = c.labelY * camera.scale + camera.ty;
      if (Math.abs(sx - cx) <= 78 && Math.abs(sy - cy) <= 14) {
        return { node: null, cluster: c, sx, sy };
      }
    }
    return { node: null, cluster: null, sx, sy };
  };

  return (
    <div ref={containerRef} className="constellation-wrap" aria-label="Peta Konstelasi Knowledge Graph">
      <div className="constellation-controls">
        <input
          type="search"
          className="constellation-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Cari node konsep..."
          aria-label="Cari konsep di seluruh Knowledge Graph"
          onKeyDown={(e) => {
            if (e.key === "Escape") setSearch("");
          }}
        />
        <button
          type="button"
          className="icon-btn"
          onClick={fitCamera}
          aria-label="Reset zoom konstelasi"
          title="Reset tampilan"
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3 6V3.5C3 3.22 3.22 3 3.5 3H6M10 3H12.5C12.78 3 13 3.22 13 3.5V6M13 10V12.5C13 12.78 12.78 13 12.5 13H10M6 13H3.5C3.22 13 3 12.78 3 12.5V10"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      <canvas
        ref={canvasRef}
        className="constellation-canvas"
        style={{
          cursor: dragRef.current.active
            ? "grabbing"
            : hovered || hoveredClusterId
              ? "pointer"
              : "grab",
        }}
        onMouseDown={(e) => {
          dragRef.current = {
            active: true,
            moved: false,
            startX: e.clientX,
            startY: e.clientY,
            origTx: camera.tx,
            origTy: camera.ty,
          };
        }}
        onMouseMove={(e) => {
          if (dragRef.current.active) {
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
            setCamera((prev) => ({
              ...prev,
              tx: dragRef.current.origTx + dx,
              ty: dragRef.current.origTy + dy,
            }));
            setHovered(null);
            return;
          }
          const hit = hitTest(e.clientX, e.clientY);
          if (hit.node) {
            setHovered({ node: hit.node, sx: hit.sx, sy: hit.sy });
            setHoveredClusterId(hit.node.topicId);
          } else if (hit.cluster) {
            setHovered(null);
            setHoveredClusterId(hit.cluster.topicId);
          } else {
            setHovered(null);
            setHoveredClusterId(null);
          }
        }}
        onMouseUp={(e) => {
          const wasDrag = dragRef.current.moved;
          dragRef.current.active = false;
          if (wasDrag) return;
          const hit = hitTest(e.clientX, e.clientY);
          if (hit.node) {
            onSelectTopicNode(hit.node.topicId, hit.node.node.id);
          } else if (hit.cluster) {
            onSelectTopicNode(hit.cluster.topicId);
          }
        }}
        onMouseLeave={() => {
          dragRef.current.active = false;
          setHovered(null);
          setHoveredClusterId(null);
        }}
        onDoubleClick={fitCamera}
        onWheel={(e) => {
          e.preventDefault();
          const rect = canvasRef.current?.getBoundingClientRect();
          if (!rect) return;
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          const factor = e.deltaY < 0 ? 1.12 : 0.89;
          setCamera((prev) => {
            const nextScale = Math.min(2.6, Math.max(0.35, prev.scale * factor));
            const ratio = nextScale / prev.scale;
            return {
              scale: nextScale,
              tx: mx - (mx - prev.tx) * ratio,
              ty: my - (my - prev.ty) * ratio,
            };
          });
        }}
      />

      {hovered && (
        <div
          className="constellation-tooltip"
          style={{
            left: Math.min(size.width - 270, Math.max(12, hovered.sx + 14)),
            top: Math.max(12, hovered.sy - 18),
          }}
        >
          <div className="constellation-tooltip-top">
            <span>{hovered.node.topicTitle}</span>
            <span>
              {STATUS_LABEL[hovered.node.node.status]}
              {hovered.node.node.isCrux ? " / CRUX" : ""}
            </span>
          </div>
          <div className="constellation-tooltip-title">{hovered.node.node.title}</div>
          {hovered.node.node.summary && (
            <p className="constellation-tooltip-summary">{hovered.node.node.summary}</p>
          )}
        </div>
      )}
    </div>
  );
}
