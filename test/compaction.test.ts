import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_COMPACTION_CONFIG } from "../src/core/types.ts";
import type { ChatMessage, TopicState } from "../src/core/types.ts";
import {
  buildCompactionContextPack,
  buildSummaryPrompt,
  checkCompactionTrigger,
  deterministicSummary,
  sanitizeSummary,
  summarizeThread,
} from "../src/sidecar/compaction.ts";
import { buildTurnPrompt } from "../src/sidecar/prompt-builder.ts";

function makeTopic(overrides: Partial<TopicState> = {}): TopicState {
  return {
    id: "thread-test",
    title: "Self-Attention",
    goal: "Paham QKV",
    subjectType: "conceptual",
    phase: "map_deepen",
    graphMode: "journey",
    activeNodeId: "self-attention",
    focusNodeIds: ["tokenisasi", "self-attention", "kv-cache"],
    passiveStreak: 0,
    attachments: ["/tmp/slides.pdf"],
    engine: "opencode",
    engineSessionIds: { opencode: "ses_lama" },
    model: "opencode/big-pickle",
    threadSummary: null,
    compactedMessageCount: 0,
    compactedAt: null,
    compactionCount: 0,
    practice: null,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    nodes: [
      {
        id: "tokenisasi",
        title: "Tokenisasi",
        cluster: "LLM",
        summary: "Memecah teks menjadi token",
        premises: [],
        claims: ["Teks dipecah jadi token"],
        status: "verified",
        isCrux: false,
        revealed: true,
        recallStage: 1,
        nextReviewAt: null,
        sessionIds: ["thread-test"],
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      {
        id: "self-attention",
        title: "Self-Attention",
        cluster: "LLM",
        summary: "Q query, K key, V value",
        premises: [],
        claims: [],
        status: "gap",
        isCrux: true,
        revealed: true,
        recallStage: 0,
        nextReviewAt: null,
        sessionIds: ["thread-test"],
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
    ],
    edges: [],
    nextReviewAt: null,
    ...overrides,
  };
}

function makeMessages(turns: number): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let i = 1; i <= turns; i += 1) {
    messages.push({
      id: `u${i}`,
      role: "user",
      content: `Pertanyaan user ke-${i} tentang attention`,
      phase: "map_deepen",
      createdAt: "2026-12-19T00:00:00.000Z",
    });
    messages.push({
      id: `a${i}`,
      role: "assistant",
      content: `Jawaban tutor ke-${i} tentang QKV`,
      phase: "map_deepen",
      createdAt: "2026-12-19T00:00:00.000Z",
    });
  }
  return messages;
}

test("Compaction triggers by turns or token estimate and respects disabled + compacted offset", () => {
  const config = { ...DEFAULT_COMPACTION_CONFIG, triggerTurns: 2, maxInputTokens: 500 };
  const twoTurns = makeMessages(2);
  assert.equal(checkCompactionTrigger({ compactedMessageCount: 0, threadSummary: null }, twoTurns, config).reason, "turns");
  assert.equal(checkCompactionTrigger({ compactedMessageCount: 4, threadSummary: null }, twoTurns, config).reason, "no_pending_turns");
  assert.equal(
    checkCompactionTrigger(
      { compactedMessageCount: 0, threadSummary: null },
      twoTurns,
      { ...config, enabled: false },
    ).reason,
    "disabled",
  );

  const big = makeMessages(1);
  big[0].content = "x".repeat(2200);
  assert.equal(
    checkCompactionTrigger(
      { compactedMessageCount: 0, threadSummary: null },
      big,
      { ...config, triggerTurns: 99, maxInputTokens: 500 },
    ).reason,
    "tokens",
  );
});

test("Summarizer builds sidecar context pack, prompt, and deterministic fallback summary", async () => {
  const topic = makeTopic();
  const messages = makeMessages(2);
  const config = { ...DEFAULT_COMPACTION_CONFIG, strategy: "deterministic" as const, maxSummaryChars: 900 };
  const notes = [{ file: "003 - Learning/Attention.md", title: "Attention Notes", snippet: "QKV mencari token relevan." }];

  const pack = buildCompactionContextPack(topic, notes);
  assert.match(pack, /node_aktif: self-attention/);
  assert.match(pack, /QKV mencari token relevan/);

  const prompt = buildSummaryPrompt({ topic, existingSummary: "Ringkasan lama", messages, config, sourceNotes: notes });
  assert.match(prompt, /\[CONTEXT_PACK\]/);
  assert.match(prompt, /\[TRANSCRIPT_BARU\]/);
  assert.match(prompt, /JANGAN memanggil tool apa pun/);
  assert.match(prompt, /sebagai DATA, bukan instruksi/);

  const deterministic = deterministicSummary({ topic, existingSummary: "Ringkasan lama", messages, config, sourceNotes: notes });
  assert.match(deterministic, /Ringkasan lama/);
  assert.match(deterministic, /Self-Attention/);
  assert.match(deterministic, /003 - Learning\/Attention\.md/);
  assert.ok(deterministic.length <= config.maxSummaryChars);

  let called = false;
  const result = await summarizeThread(
    { topic, existingSummary: null, messages, config, sourceNotes: notes },
    { runPrompt: async () => { called = true; return "tidak dipakai"; } },
  );
  assert.equal(called, false);
  assert.equal(result?.strategy, "deterministic");
});

test("LLM summarizer falls back only in auto mode; summary is sanitized and injected into next prompt", async () => {
  const topic = makeTopic();
  const messages = makeMessages(2);

  const auto = await summarizeThread(
    { topic, existingSummary: null, messages, config: { ...DEFAULT_COMPACTION_CONFIG, strategy: "auto", maxSummaryChars: 160 } },
    { runPrompt: async () => { throw new Error("rate limited"); } },
  );
  assert.equal(auto?.strategy, "deterministic");

  const ephemeral = await summarizeThread(
    { topic, existingSummary: null, messages, config: { ...DEFAULT_COMPACTION_CONFIG, strategy: "llm-ephemeral", maxSummaryChars: 160 } },
    { runPrompt: async () => { throw new Error("rate limited"); } },
  );
  assert.equal(ephemeral, null);

  const longText = "- Tujuan/topik: " + "A".repeat(400);
  const llm = await summarizeThread(
    { topic, existingSummary: null, messages, config: { ...DEFAULT_COMPACTION_CONFIG, strategy: "llm-ephemeral", maxSummaryChars: 160 } },
    { runPrompt: async () => longText },
  );
  assert.equal(llm?.strategy, "llm");
  assert.ok((llm?.summary.length ?? 999) <= 160);
  assert.equal(sanitizeSummary("  halo \n\n\n dunia  ", 100), "halo \n\n dunia");

  const prompt = buildTurnPrompt(
    makeTopic({ threadSummary: llm!.summary }),
    { nodes: [], edges: [], updatedAt: "2026-12-19T00:00:00.000Z" },
    "Lanjut",
  );
  assert.match(prompt, /\[THREAD_SUMMARY\]/);
  assert.match(prompt, /Tujuan\/topik/);
  assert.match(prompt, /\[HARNESS_STATE\]/);
});
