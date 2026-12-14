import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exportMermaidGraph, projectGraphView, revealNextNodeInSlice } from "../src/core/graph.ts";
import { advanceRecall, getGlobalDueReviews } from "../src/core/scheduler.ts";
import { HarnessMcpHandler } from "../src/sidecar/mcp-server.ts";
import { buildTurnPrompt } from "../src/sidecar/prompt-builder.ts";
import { VaultStore } from "../src/sidecar/vault-store.ts";

test("Spaced recall follows H+2 -> H+7 -> H+21 and resets on fail", () => {
  const s1 = advanceRecall(0, true, "2026-12-14");
  assert.equal(s1.recallStage, 1);
  assert.equal(s1.nextReviewAt, "2026-12-16");

  const s2 = advanceRecall(s1.recallStage, true, "2026-12-16");
  assert.equal(s2.recallStage, 2);
  assert.equal(s2.nextReviewAt, "2026-12-23");

  const s3 = advanceRecall(s2.recallStage, true, "2026-12-23");
  assert.equal(s3.recallStage, 3);
  assert.equal(s3.nextReviewAt, "2027-01-13");

  const reset = advanceRecall(3, false, "2027-01-13");
  assert.equal(reset.recallStage, 1);
  assert.equal(reset.nextReviewAt, "2027-01-15");
});

test("Mode Jalan fog-of-war hides distant nodes and reveals 1-hop frontier", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-test-"));
  try {
    const store = new VaultStore(tmpDir);
    const topic = store.createTopic({ title: "B-Tree Indexing" });
    const mcp = new HarnessMcpHandler(store, () => {});

    mcp.executeTool("harness_upsert_graph", {
      topicId: topic.id,
      cluster: "Database Indexing",
      nodes: [
        { id: "disk-pages", title: "Disk Pages", status: "in-progress", revealed: true },
        { id: "tree-order", title: "Branching Factor", status: "unseen", revealed: false, isCrux: true },
        { id: "page-splits", title: "Page Splits", status: "unseen", revealed: false },
      ],
      edges: [
        { source: "disk-pages", target: "tree-order" },
        { source: "tree-order", target: "page-splits" },
      ],
      activeNodeId: "disk-pages",
    });

    const loaded = store.getTopic(topic.id)!;
    const journey = projectGraphView(loaded.nodes, loaded.edges, "journey", loaded.activeNodeId);
    assert.equal(journey.nodes.length, 2);
    assert.equal(journey.hiddenCount, 1);
    assert.equal(journey.nodes.find((n) => n.id === "tree-order")?.visibility, "frontier");

    const full = projectGraphView(loaded.nodes, loaded.edges, "full", loaded.activeNodeId);
    assert.equal(full.nodes.length, 3);
    assert.equal(full.hiddenCount, 0);

    const next = revealNextNodeInSlice(loaded.nodes, loaded.edges, loaded.activeNodeId);
    assert.equal(next?.id, "tree-order");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Global Knowledge Graph shares concepts across sessions without duplicating and survives session deletion", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-global-"));
  try {
    const store = new VaultStore(tmpDir);
    const s1 = store.createTopic({ title: "LLM itu apa", subjectType: "conceptual" });
    const mcp = new HarnessMcpHandler(store, () => {});

    mcp.executeTool("harness_upsert_graph", {
      topicId: s1.id,
      cluster: "LLM",
      nodes: [
        { id: "tokenisasi", title: "Tokenisasi & Embedding", summary: "Teks dipecah jadi token angka", revealed: true },
        { id: "self-attention", title: "Self-Attention", isCrux: true, revealed: true },
      ],
      edges: [{ source: "tokenisasi", target: "self-attention", label: "diproses oleh" }],
      activeNodeId: "self-attention",
    });

    mcp.executeTool("harness_start_practice", {
      topicId: s1.id,
      mode: "conceptual",
      targetNodeIds: ["self-attention"],
      prompt: "Jelaskan peran Q, K, V pada Self-Attention.",
      hints: ["Bayangkan mekanisme lookup terboboti"],
    });

    mcp.executeTool("harness_record_practice_result", {
      topicId: s1.id,
      passed: true,
      feedback: "Penjelasan QKV sudah tepat.",
    });

    // Session 2 on the SAME theme reuses "self-attention" and extends it with "kv-cache"
    const s2 = store.createTopic({ title: "Bahas KV Cache pada LLM" });
    const searchRes = JSON.parse(mcp.executeTool("harness_search_graph", { query: "attention" })) as {
      matches: Array<{ id: string; status: string }>;
    };
    assert.equal(searchRes.matches.length, 1);
    assert.equal(searchRes.matches[0].id, "self-attention");
    assert.equal(searchRes.matches[0].status, "verified");

    mcp.executeTool("harness_upsert_graph", {
      topicId: s2.id,
      cluster: "LLM",
      nodes: [
        // Even if passed as unseen, verified status must NOT downgrade!
        { id: "self-attention", title: "Self-Attention", status: "unseen" },
        { id: "kv-cache", title: "KV Cache", status: "in-progress", revealed: true },
      ],
      edges: [{ source: "self-attention", target: "kv-cache", label: "dioptimalkan oleh" }],
      activeNodeId: "kv-cache",
    });

    const graph = store.getGraph();
    assert.equal(graph.nodes.length, 3);
    const attn = graph.nodes.find((n) => n.id === "self-attention")!;
    assert.equal(attn.status, "verified");
    assert.deepEqual(attn.sessionIds.sort(), [s1.id, s2.id].sort());

    // Global Obsidian concept Markdown & Master Note exist
    const conceptMd = fs.readFileSync(path.join(tmpDir, "concepts", "self-attention.md"), "utf8");
    assert.match(conceptMd, /status: verified/);
    assert.match(conceptMd, /\[\[008 - LearnHarness\/concepts\/tokenisasi\|Tokenisasi & Embedding\]\]/);

    const masterMd = fs.readFileSync(path.join(tmpDir, "008 - LearnHarness.md"), "utf8");
    assert.match(masterMd, /### LLM/);
    assert.match(masterMd, /```mermaid/);

    // Deleting session 1 keeps the global Knowledge Graph intact and due reviews still resolve!
    store.deleteTopic(s1.id);
    assert.equal(store.getGraph().nodes.length, 3);
    const due = getGlobalDueReviews(store.getGraph(), store.listSessions(), attn.nextReviewAt!);
    assert.equal(due.length, 1);
    assert.equal(due[0].nodeId, "self-attention");
    assert.equal(due[0].topicId, s2.id);

    const mermaid = exportMermaidGraph(graph.nodes, graph.edges);
    assert.match(mermaid, /self_attention -->\|"dioptimalkan oleh"\| kv_cache/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("VaultStore auto-migrates legacy v0.1 per-topic folders into Global Graph + sessions without data loss", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-migrate-"));
  try {
    // Seed a legacy v0.1 topic folder + settings
    const oldTopicDir = path.join(tmpDir, "llm-itu-apa");
    fs.mkdirSync(path.join(oldTopicDir, ".harness"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".harness-settings.json"),
      JSON.stringify({ theme: "dark", defaultModel: "gemini-4-neon-high" }),
    );
    fs.writeFileSync(
      path.join(oldTopicDir, ".harness", "state.json"),
      JSON.stringify({
        id: "llm-itu-apa",
        title: "LLM itu apa",
        phase: "explore",
        graphMode: "journey",
        activeNodeId: "inti-llm",
        nodes: [
          {
            id: "inti-llm",
            title: "Inti LLM",
            summary: "Prediksi token berikutnya",
            premises: [],
            claims: ["LLM memprediksi token"],
            status: "understood",
            isCrux: false,
            revealed: true,
            recallStage: 0,
            nextReviewAt: null,
            updatedAt: "2026-12-14T16:00:00.000Z",
          },
        ],
        edges: [],
        createdAt: "2026-12-14T16:00:00.000Z",
        updatedAt: "2026-12-14T16:00:00.000Z",
      }),
    );
    fs.writeFileSync(
      path.join(oldTopicDir, ".harness", "messages.jsonl"),
      JSON.stringify({
        id: "m1",
        role: "user",
        content: "LLM itu apa?",
        phase: "orient",
        createdAt: "2026-12-14T16:00:00.000Z",
      }) + "\n",
    );

    const store = new VaultStore(tmpDir);
    // Legacy folder migrated & cleaned
    assert.equal(fs.existsSync(oldTopicDir), false);
    assert.equal(store.getGraph().nodes.length, 1);
    assert.equal(store.getGraph().nodes[0].id, "inti-llm");
    assert.equal(store.getGraph().nodes[0].cluster, "LLM itu apa");

    const migratedSession = store.getTopic("llm-itu-apa");
    assert.ok(migratedSession);
    assert.equal(migratedSession.nodes.length, 1);
    assert.equal(store.getMessages("llm-itu-apa").length, 1);
    assert.ok(fs.existsSync(path.join(tmpDir, "concepts", "inti-llm.md")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("SourcePolicy persists in settings, injects into turn prompt, and harness_search_vault reads 003 - Learning", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-policy-"));
  try {
    const vaultDir = path.join(rootDir, "008 - LearnHarness");
    const learningDir = path.join(rootDir, "003 - Learning");
    fs.mkdirSync(learningDir, { recursive: true });
    fs.writeFileSync(
      path.join(learningDir, "PBO-SOLID.md"),
      "# SOLID Principles\nSingle Responsibility Principle menjaga tiap kelas punya satu alasan berubah.\n",
    );

    const store = new VaultStore(vaultDir);
    assert.equal(store.loadSettings().sourcePolicy, "search_first");
    store.saveSettings({ sourcePolicy: "vault_only" });
    assert.equal(store.loadSettings().sourcePolicy, "vault_only");

    const mcp = new HarnessMcpHandler(store, () => {});
    const found = JSON.parse(mcp.executeTool("harness_search_vault", { query: "SOLID" })) as {
      count: number;
      notes: Array<{ file: string; title: string }>;
    };
    assert.equal(found.count, 1);
    assert.equal(found.notes[0].title, "SOLID Principles");

    const session = store.createTopic({ title: "SOLID Review" });
    const prompt = buildTurnPrompt(session, store.getGraph(), "Jelaskan SRP", undefined, "vault_only");
    assert.match(prompt, /sourcePolicy: vault_only \(STRICT: DO NOT call search_web/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
