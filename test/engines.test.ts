import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getEngine, listEngineDescriptors } from "../src/sidecar/engines/index.ts";
import { VaultStore } from "../src/sidecar/vault-store.ts";

test("Engine registry exposes normalized descriptors and tool names", () => {
  const descriptors = listEngineDescriptors();
  assert.deepEqual(
    descriptors.map((d) => d.id),
    ["agy", "opencode"],
  );
  assert.equal(descriptors[0].label, "agy CLI");
  assert.equal(getEngine("opencode").defaultModel, "opencode/big-pickle");
  assert.equal(getEngine("agy").toolNames.webSearch, "search_web");
  assert.equal(getEngine("opencode").toolNames.webSearch, "websearch");
  assert.throws(() => getEngine("missing"), /Engine tidak dikenal/);
});

test("VaultStore migrates legacy per-engine settings and session IDs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-engines-"));
  try {
    const store = new VaultStore(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, ".harness", "settings.json"),
      JSON.stringify({
        vaultDir: tmpDir,
        engine: "opencode",
        defaultModel: "gemini-legacy",
        opencodeModel: "opencode/legacy-model",
        theme: "light",
      }),
    );
    const sessionDir = path.join(tmpDir, "sessions", "legacy-chat");
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, "session.json"),
      JSON.stringify({
        id: "legacy-chat",
        title: "Legacy Chat",
        goal: "",
        subjectType: "auto",
        phase: "orient",
        graphMode: "journey",
        activeNodeId: null,
        focusNodeIds: [],
        passiveStreak: 0,
        attachments: [],
        engine: "opencode",
        agyConversationId: "agy-old",
        opencodeSessionId: "oc-old",
        model: "opencode/legacy-model",
        practice: null,
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
      }),
    );

    const settings = store.loadSettings();
    assert.equal(settings.engine, "opencode");
    assert.equal(settings.modelsByEngine.agy, "gemini-legacy");
    assert.equal(settings.modelsByEngine.opencode, "opencode/legacy-model");
    assert.equal(settings.compaction.enabled, true);
    assert.equal(settings.compaction.triggerTurns, 8);

    const session = store.getSession("legacy-chat")!;
    assert.deepEqual(session.engineSessionIds, { agy: "agy-old", opencode: "oc-old" });
    assert.equal("agyConversationId" in session, false);
    assert.equal("opencodeSessionId" in session, false);

    const updated = store.saveSettings({ engine: "opencode", modelsByEngine: { agy: "gemini-new" } });
    assert.deepEqual(updated.modelsByEngine, {
      agy: "gemini-new",
      opencode: "opencode/legacy-model",
    });

    const created = store.createTopic({ title: "Topik OpenCode", engine: "opencode" });
    assert.equal(created.engine, "opencode");
    assert.equal(created.model, "opencode/legacy-model");
    assert.deepEqual(created.engineSessionIds, {});
    assert.equal(created.threadSummary, null);
    assert.equal(created.compactedMessageCount, 0);

    const compacted = store.saveSettings({
      compaction: { ...settings.compaction, enabled: false, strategy: "deterministic", triggerTurns: 4 },
    });
    assert.equal(compacted.compaction.enabled, false);
    assert.equal(compacted.compaction.strategy, "deterministic");
    assert.equal(compacted.compaction.triggerTurns, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
