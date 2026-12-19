export type Phase = "orient" | "explore" | "map_deepen" | "practice" | "retain";

export type SubjectType = "auto" | "conceptual" | "procedural";

export type NodeStatus =
  | "unseen"
  | "in-progress"
  | "understood"
  | "verified"
  | "gap"
  | "skipped";

export type GraphMode = "journey" | "full";

export type RecallStage = 0 | 1 | 2 | 3;

export interface ConceptNode {
  id: string;
  title: string;
  cluster: string;
  summary: string;
  premises: string[];
  claims: string[];
  status: NodeStatus;
  isCrux: boolean;
  revealed: boolean;
  recallStage: RecallStage;
  nextReviewAt: string | null;
  sessionIds: string[];
  updatedAt: string;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface GlobalKnowledgeGraph {
  nodes: ConceptNode[];
  edges: GraphEdge[];
  updatedAt: string;
}

export interface PracticeSession {
  active: boolean;
  mode: "conceptual" | "procedural";
  targetNodeIds: string[];
  prompt: string;
  hints: string[];
  hintsRevealed: number;
  status: "active" | "passed" | "needs_review";
  feedback?: string;
}

export interface ToolActivity {
  name: string;
  summary: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  phase: Phase;
  createdAt: string;
  toolEvents?: ToolActivity[];
}

/**
 * Stored per chat session inside `sessions/<id>/session.json`.
 * References nodes in the single Global Knowledge Graph via `focusNodeIds`.
 */
export type EngineId = string;

export interface EngineDescriptor {
  id: EngineId;
  label: string;
  defaultModel: string;
}

export interface EngineToolNames {
  webSearch: string;
  searchVault: string;
}

export interface SessionRecord {
  id: string;
  title: string;
  goal: string;
  subjectType: SubjectType;
  phase: Phase;
  graphMode: GraphMode;
  activeNodeId: string | null;
  focusNodeIds: string[];
  passiveStreak: number;
  attachments: string[];
  engine: EngineId;
  engineSessionIds: Record<string, string>;
  model: string | null;
  threadSummary: string | null;
  compactedMessageCount: number;
  compactedAt: string | null;
  compactionCount: number;
  practice: PracticeSession | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Hydrated session view sent to the UI (session state + its relevant slice of the Global Graph).
 */
export interface TopicState extends SessionRecord {
  nodes: ConceptNode[];
  edges: GraphEdge[];
  nextReviewAt: string | null;
}

export interface TopicSummary {
  id: string;
  title: string;
  phase: Phase;
  subjectType: SubjectType;
  nodeCount: number;
  verifiedCount: number;
  dueCount: number;
  nextReviewAt: string | null;
  updatedAt: string;
}

export interface DueReviewItem {
  topicId: string;
  topicTitle: string;
  nodeId: string;
  nodeTitle: string;
  cluster: string;
  recallStage: RecallStage;
  nextReviewAt: string;
  overdueDays: number;
}

export interface ModelInfo {
  id: string;
  label: string;
}

export type SourcePolicy = "search_first" | "vault_only" | "auto";

export type CompactionStrategy = "auto" | "llm-ephemeral" | "deterministic";

export type CompactionReadContext = "none" | "sidecar";

export interface CompactionConfig {
  enabled: boolean;
  strategy: CompactionStrategy;
  triggerTurns: number;
  maxInputTokens: number;
  maxSummaryChars: number;
  summarizerModel: string | null;
  readContext: CompactionReadContext;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  enabled: true,
  strategy: "auto",
  triggerTurns: 8,
  maxInputTokens: 12000,
  maxSummaryChars: 3500,
  summarizerModel: null,
  readContext: "sidecar",
};

export interface AppSettings {
  vaultDir: string;
  engine: EngineId;
  modelsByEngine: Record<string, string>;
  compaction: CompactionConfig;
  theme: "light" | "dark";
  sourcePolicy: SourcePolicy;
}

export const PHASE_META: Record<
  Phase,
  { order: number; label: string; shortLabel: string; description: string }
> = {
  orient: {
    order: 1,
    label: "1. Orient",
    shortLabel: "Orient",
    description: "Peta besar: apa ini, gunanya, dan bedanya dengan konsep lain.",
  },
  explore: {
    order: 2,
    label: "2. Explore",
    shortLabel: "Explore",
    description: "Tanya bebas sementara agen memetakan pemahamanmu secara implisit.",
  },
  map_deepen: {
    order: 3,
    label: "3. Map & Deepen",
    shortLabel: "Map & Deepen",
    description: "Buka node bertahap (fog-of-war), bebas skip, cek di titik crux.",
  },
  practice: {
    order: 4,
    label: "4. Lock-in Practice",
    shortLabel: "Practice",
    description: "Uji pemahaman lewat Feynman/study case atau soal bertahap.",
  },
  retain: {
    order: 5,
    label: "5. Retain",
    shortLabel: "Retain",
    description: "Simpan ke Knowledge Graph Obsidian dan jadwalkan spaced recall.",
  },
};
