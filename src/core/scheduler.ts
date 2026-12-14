import type {
  ConceptNode,
  DueReviewItem,
  GlobalKnowledgeGraph,
  RecallStage,
  SessionRecord,
} from "./types.ts";

// Fixed intervals agreed for v1: H+2 -> H+7 -> H+21; shaky recall resets to H+2.
// ponytail: upgrade to FSRS/SM-2 only if per-card ease tuning becomes necessary.
export const RECALL_INTERVAL_DAYS: Record<Exclude<RecallStage, 0>, number> = {
  1: 2,
  2: 7,
  3: 21,
};

export function toLocalDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDays(baseDateStr: string, days: number): string {
  const [y, m, d] = baseDateStr.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  return toLocalDateString(dt);
}

export function diffDays(fromDateStr: string, toDateStr: string): number {
  const parse = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  return Math.floor((parse(toDateStr) - parse(fromDateStr)) / 86_400_000);
}

export function advanceRecall(
  currentStage: RecallStage,
  passed: boolean,
  todayStr: string = toLocalDateString(),
): { recallStage: RecallStage; nextReviewAt: string } {
  const nextStage: Exclude<RecallStage, 0> = passed
    ? (Math.min(3, currentStage + 1) as Exclude<RecallStage, 0>)
    : 1;
  const interval = RECALL_INTERVAL_DAYS[nextStage];
  return {
    recallStage: nextStage,
    nextReviewAt: addDays(todayStr, interval),
  };
}

export function computeTopicNextReview(nodes: ConceptNode[]): string | null {
  const dates = nodes
    .map((n) => n.nextReviewAt)
    .filter((d): d is string => Boolean(d))
    .sort();
  return dates[0] ?? null;
}

/**
 * Computes global due reviews across the unified Knowledge Graph (each concept appears once).
 */
export function getGlobalDueReviews(
  graph: GlobalKnowledgeGraph,
  sessions: SessionRecord[],
  todayStr: string = toLocalDateString(),
): DueReviewItem[] {
  const sessionMap = new Map(sessions.map((s) => [s.id, s]));
  const items: DueReviewItem[] = [];

  for (const node of graph.nodes) {
    if (!node.nextReviewAt) continue;
    const overdue = diffDays(node.nextReviewAt, todayStr);
    if (overdue < 0) continue;

    // Pick the most recently updated session linked to this node (if still present).
    const linkedSessions = node.sessionIds
      .map((id) => sessionMap.get(id))
      .filter((s): s is SessionRecord => Boolean(s))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const latestSession = linkedSessions[0];

    items.push({
      topicId: latestSession?.id ?? "",
      topicTitle: latestSession?.title ?? node.cluster,
      nodeId: node.id,
      nodeTitle: node.title,
      cluster: node.cluster,
      recallStage: node.recallStage,
      nextReviewAt: node.nextReviewAt,
      overdueDays: overdue,
    });
  }

  return items.sort((a, b) => b.overdueDays - a.overdueDays || a.nodeTitle.localeCompare(b.nodeTitle));
}
