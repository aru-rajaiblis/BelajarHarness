import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exportMermaidGraph, projectGraphView, revealNextNode } from "../src/core/graph.ts";
import { advanceRecall, getDueReviews } from "../src/core/scheduler.ts";
import { HarnessMcpHandler } from "../src/sidecar/mcp-server.ts";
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

    const next = revealNextNode(loaded);
    assert.equal(next?.id, "tree-order");
    assert.equal(loaded.activeNodeId, "tree-order");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Hybrid VaultStore syncs Obsidian Markdown, concept [[Wiki Links]], Mermaid, and Due Reviews", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-vault-"));
  try {
    const store = new VaultStore(tmpDir);
    const topic = store.createTopic({ title: "Raft Consensus", subjectType: "conceptual" });
    const mcp = new HarnessMcpHandler(store, () => {});

    mcp.executeTool("harness_upsert_graph", {
      topicId: topic.id,
      nodes: [
        { id: "quorum", title: "Quorum Majority", summary: "Over half of nodes must agree", revealed: true },
        { id: "leader-election", title: "Leader Election", isCrux: true, revealed: true },
      ],
      edges: [{ source: "quorum", target: "leader-election", label: "enables" }],
      activeNodeId: "leader-election",
    });

    mcp.executeTool("harness_start_practice", {
      topicId: topic.id,
      mode: "conceptual",
      targetNodeIds: ["leader-election"],
      prompt: "Jelaskan kenapa split vote bisa terjadi dan bagaimana Raft memecahkannya.",
      hints: ["Pikirkan soal timer"],
    });

    mcp.executeTool("harness_record_practice_result", {
      topicId: topic.id,
      passed: true,
      feedback: "Penjelasan randomized election timeout sudah tepat.",
    });

    const saved = store.getTopic(topic.id)!;
    assert.equal(saved.phase, "retain");
    assert.equal(saved.graphMode, "full");
    const leader = saved.nodes.find((n) => n.id === "leader-election")!;
    assert.equal(leader.status, "verified");
    assert.equal(leader.recallStage, 1);
    assert.ok(leader.nextReviewAt);

    // Check Obsidian Markdown files
    const topicMd = fs.readFileSync(path.join(tmpDir, topic.id, `${topic.id}.md`), "utf8");
    assert.match(topicMd, /```mermaid/);
    assert.match(topicMd, /\[\[008 - LearnHarness\/raft-consensus\/concepts\/leader-election\|Leader Election\]\]/);

    const conceptMd = fs.readFileSync(
      path.join(tmpDir, topic.id, "concepts", "leader-election.md"),
      "utf8",
    );
    assert.match(conceptMd, /status: verified/);
    assert.match(conceptMd, /\[\[008 - LearnHarness\/raft-consensus\/concepts\/quorum\|Quorum Majority\]\]/);

    const masterMd = fs.readFileSync(path.join(tmpDir, "008 - LearnHarness.md"), "utf8");
    assert.match(masterMd, /Raft Consensus/);

    // Due review check on future date
    const due = getDueReviews([saved], leader.nextReviewAt!);
    assert.equal(due.length, 1);
    assert.equal(due[0].nodeId, "leader-election");

    const mermaid = exportMermaidGraph(saved);
    assert.match(mermaid, /quorum -->\|"enables"\| leader_election/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
