import fs from "node:fs";
import path from "node:path";
import { exportMermaidGraph, slugify } from "../core/graph.ts";
import { computeTopicNextReview, getDueReviews, toLocalDateString } from "../core/scheduler.ts";
import type {
  AppSettings,
  ChatMessage,
  ConceptNode,
  DueReviewItem,
  SubjectType,
  TopicState,
  TopicSummary,
} from "../core/types.ts";

export const DEFAULT_VAULT_DIR =
  process.env.LEARN_HARNESS_VAULT_DIR ||
  "/home/aru-rajaiblis/Media/AgentMemory/008 - LearnHarness";

const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,80}$/;

function assertSafeId(id: string, label: string): void {
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid ${label}: "${id}"`);
  }
}

export class VaultStore {
  private vaultDir: string;

  constructor(vaultDir: string = DEFAULT_VAULT_DIR) {
    this.vaultDir = vaultDir;
    fs.mkdirSync(this.vaultDir, { recursive: true });
  }

  getVaultDir(): string {
    return this.vaultDir;
  }

  private settingsPath(): string {
    return path.join(this.vaultDir, ".harness-settings.json");
  }

  loadSettings(): AppSettings {
    const defaults: AppSettings = {
      vaultDir: this.vaultDir,
      defaultModel: "gemini-4-neon-high",
      theme: "dark",
    };
    try {
      const raw = fs.readFileSync(this.settingsPath(), "utf8");
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        vaultDir: parsed.vaultDir || defaults.vaultDir,
        defaultModel: parsed.defaultModel || defaults.defaultModel,
        theme: parsed.theme === "light" ? "light" : "dark",
      };
    } catch {
      return defaults;
    }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.loadSettings(), ...patch };
    if (patch.vaultDir && patch.vaultDir !== this.vaultDir) {
      this.vaultDir = patch.vaultDir;
      fs.mkdirSync(this.vaultDir, { recursive: true });
    }
    fs.writeFileSync(this.settingsPath(), JSON.stringify(next, null, 2) + "\n", "utf8");
    return next;
  }

  private topicDir(topicId: string): string {
    assertSafeId(topicId, "topicId");
    return path.join(this.vaultDir, topicId);
  }

  private statePath(topicId: string): string {
    return path.join(this.topicDir(topicId), ".harness", "state.json");
  }

  private messagesPath(topicId: string): string {
    return path.join(this.topicDir(topicId), ".harness", "messages.jsonl");
  }

  listTopics(): TopicState[] {
    if (!fs.existsSync(this.vaultDir)) return [];
    const entries = fs.readdirSync(this.vaultDir, { withFileTypes: true });
    const topics: TopicState[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const sp = path.join(this.vaultDir, entry.name, ".harness", "state.json");
      if (!fs.existsSync(sp)) continue;
      try {
        const state = JSON.parse(fs.readFileSync(sp, "utf8")) as TopicState;
        topics.push(state);
      } catch {
        // Skip corrupted topic folders rather than crashing the whole sidebar.
      }
    }
    return topics.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listTopicSummaries(todayStr: string = toLocalDateString()): TopicSummary[] {
    const topics = this.listTopics();
    const dueByTopic = new Map<string, number>();
    for (const item of getDueReviews(topics, todayStr)) {
      dueByTopic.set(item.topicId, (dueByTopic.get(item.topicId) ?? 0) + 1);
    }
    return topics.map((t) => ({
      id: t.id,
      title: t.title,
      phase: t.phase,
      subjectType: t.subjectType,
      nodeCount: t.nodes.length,
      verifiedCount: t.nodes.filter((n) => n.status === "verified").length,
      dueCount: dueByTopic.get(t.id) ?? 0,
      nextReviewAt: t.nextReviewAt,
      updatedAt: t.updatedAt,
    }));
  }

  getDueReviews(todayStr: string = toLocalDateString()): DueReviewItem[] {
    return getDueReviews(this.listTopics(), todayStr);
  }

  getTopic(topicId: string): TopicState | null {
    try {
      assertSafeId(topicId, "topicId");
      const sp = this.statePath(topicId);
      if (!fs.existsSync(sp)) return null;
      return JSON.parse(fs.readFileSync(sp, "utf8")) as TopicState;
    } catch {
      return null;
    }
  }

  createTopic(input: {
    title: string;
    goal?: string;
    subjectType?: SubjectType;
    attachments?: string[];
    model?: string | null;
  }): TopicState {
    const baseSlug = slugify(input.title);
    let slug = baseSlug;
    let suffix = 2;
    while (fs.existsSync(path.join(this.vaultDir, slug))) {
      slug = `${baseSlug}-${suffix++}`;
    }

    const now = new Date().toISOString();
    const topic: TopicState = {
      id: slug,
      title: input.title.trim(),
      goal: (input.goal || "").trim(),
      subjectType: input.subjectType || "auto",
      phase: "orient",
      graphMode: "journey",
      activeNodeId: null,
      passiveStreak: 0,
      attachments: (input.attachments || []).filter(Boolean),
      agyConversationId: null,
      model: input.model ?? this.loadSettings().defaultModel,
      nodes: [],
      edges: [],
      practice: null,
      nextReviewAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.saveTopic(topic);
    return topic;
  }

  saveTopic(topic: TopicState): TopicState {
    assertSafeId(topic.id, "topicId");
    topic.updatedAt = new Date().toISOString();
    topic.nextReviewAt = computeTopicNextReview(topic.nodes);

    const dir = this.topicDir(topic.id);
    fs.mkdirSync(path.join(dir, ".harness"), { recursive: true });
    fs.mkdirSync(path.join(dir, "concepts"), { recursive: true });

    // 1. Persist technical state JSON
    fs.writeFileSync(this.statePath(topic.id), JSON.stringify(topic, null, 2) + "\n", "utf8");

    // 2. Sync human-readable Obsidian Topic Markdown + Mermaid
    this.writeTopicMarkdown(topic);

    // 3. Sync per-concept Markdown notes with [[Wiki Links]] for Obsidian Graph View
    for (const node of topic.nodes) {
      this.writeConceptMarkdown(topic, node);
    }

    // 4. Sync Master Note index (008 - LearnHarness.md)
    this.syncMasterNoteIndex();

    return topic;
  }

  deleteTopic(topicId: string): boolean {
    assertSafeId(topicId, "topicId");
    const dir = this.topicDir(topicId);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    this.syncMasterNoteIndex();
    return true;
  }

  getMessages(topicId: string): ChatMessage[] {
    assertSafeId(topicId, "topicId");
    const mp = this.messagesPath(topicId);
    if (!fs.existsSync(mp)) return [];
    const lines = fs.readFileSync(mp, "utf8").split("\n").filter(Boolean);
    const messages: ChatMessage[] = [];
    for (const line of lines) {
      try {
        messages.push(JSON.parse(line) as ChatMessage);
      } catch {
        // Ignore partial line if previous crash truncated mid-write.
      }
    }
    return messages;
  }

  appendMessage(topicId: string, msg: ChatMessage): void {
    assertSafeId(topicId, "topicId");
    const mp = this.messagesPath(topicId);
    fs.mkdirSync(path.dirname(mp), { recursive: true });
    fs.appendFileSync(mp, JSON.stringify(msg) + "\n", "utf8");
  }

  private writeTopicMarkdown(topic: TopicState): void {
    const dateStr = toLocalDateString(new Date(topic.updatedAt));
    const mermaid = exportMermaidGraph(topic);
    const conceptRows =
      topic.nodes.length === 0
        ? "_Belum ada konsep yang dipetakan._"
        : topic.nodes
            .map((n) => {
              const crux = n.isCrux ? " · **CRUX**" : "";
              const review = n.nextReviewAt ? ` · Review: \`${n.nextReviewAt}\`` : "";
              const link = `[[008 - LearnHarness/${topic.id}/concepts/${n.id}|${n.title}]]`;
              return `- ${link} — \`${n.status}\`${crux}${review}`;
            })
            .join("\n");

    const attachmentBlock =
      topic.attachments.length > 0
        ? `\n## Sumber Materi Terlampir\n${topic.attachments.map((p) => `- \`${p}\``).join("\n")}\n`
        : "";

    const content = `---
type: learn-topic
topic_id: ${topic.id}
phase: ${topic.phase}
subject_type: ${topic.subjectType}
next_review: ${topic.nextReviewAt ?? "null"}
updated: ${dateStr}
---

# ${topic.title}

Kembali ke [[008 - LearnHarness]] | [[000 - Vault-Map]]
${topic.goal ? `\n> **Tujuan:** ${topic.goal}\n` : ""}
## Knowledge Graph

\`\`\`mermaid
${mermaid}
\`\`\`

## Daftar Konsep

${conceptRows}
${attachmentBlock}`;

    fs.writeFileSync(path.join(this.topicDir(topic.id), `${topic.id}.md`), content, "utf8");
  }

  private writeConceptMarkdown(topic: TopicState, node: ConceptNode): void {
    const safeNodeId = slugify(node.id);
    const prereqLinks = topic.edges
      .filter((e) => e.target === node.id)
      .map((e) => topic.nodes.find((n) => n.id === e.source))
      .filter((n): n is ConceptNode => Boolean(n))
      .map((n) => `- [[008 - LearnHarness/${topic.id}/concepts/${slugify(n.id)}|${n.title}]]`);

    const premisesList = [
      ...prereqLinks,
      ...node.premises.map((p) => `- ${p}`),
    ];
    const claimsList = node.claims.map((c) => `- ${c}`);

    const content = `---
type: learn-concept
topic: "[[008 - LearnHarness/${topic.id}/${topic.id}|${topic.title}]]"
node_id: ${safeNodeId}
status: ${node.status}
is_crux: ${node.isCrux}
recall_stage: ${node.recallStage}
next_review: ${node.nextReviewAt ?? "null"}
updated: ${toLocalDateString(new Date(node.updatedAt))}
---

# ${node.title}

Topik induk: [[008 - LearnHarness/${topic.id}/${topic.id}|${topic.title}]]

${node.summary || "_Ringkasan konsep belum dicatat._"}

## Premises (Prasyarat & Dasar)

${premisesList.length > 0 ? premisesList.join("\n") : "_Belum dicatat._"}

## Claims (Pemahaman Terbentuk)

${claimsList.length > 0 ? claimsList.join("\n") : "_Belum dicatat._"}
`;

    fs.writeFileSync(
      path.join(this.topicDir(topic.id), "concepts", `${safeNodeId}.md`),
      content,
      "utf8",
    );
  }

  private syncMasterNoteIndex(): void {
    const masterPath = path.join(this.vaultDir, "008 - LearnHarness.md");
    const summaries = this.listTopicSummaries();
    const indexBody =
      summaries.length === 0
        ? "*Belum ada topik belajar. Mulai topik pertama dari aplikasi BelajarHarness.*"
        : summaries
            .map((t) => {
              const due = t.dueCount > 0 ? ` · **${t.dueCount} due review**` : "";
              return `- [[008 - LearnHarness/${t.id}/${t.id}|${t.title}]] — fase \`${t.phase}\` · ${t.verifiedCount}/${t.nodeCount} verified${due}`;
            })
            .join("\n");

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

## Topik Aktif

${startMarker}
${indexBody}
${endMarker}
`;
    fs.writeFileSync(masterPath, fallback, "utf8");
  }
}
