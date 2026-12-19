import assert from "node:assert/strict";
import test from "node:test";
import { buildTurnPrompt } from "../src/sidecar/prompt-builder.ts";
import {
  buildOpenCodeSystemRules,
  consumeOpenCodeEventLine,
  createOpenCodeEventState,
  opencodeAdapter,
} from "../src/sidecar/engines/opencode.ts";
import type { TopicState } from "../src/core/types.ts";

test("OpenCode NDJSON events stream deltas, tool activity, session ID, and errors", () => {
  const state = createOpenCodeEventState(null);
  const deltas: string[] = [];
  const tools: string[] = [];
  const callbacks = { onDelta: (d: string) => deltas.push(d), onToolActivity: (t: { name: string }) => tools.push(t.name) };

  consumeOpenCodeEventLine(JSON.stringify({ type: "step_start", sessionID: "ses_abc" }), state, callbacks);
  consumeOpenCodeEventLine(
    JSON.stringify({ type: "text", sessionID: "ses_abc", part: { id: "p1", type: "text", text: "Halo" } }),
    state,
    callbacks,
  );
  consumeOpenCodeEventLine(
    JSON.stringify({ type: "text", sessionID: "ses_abc", part: { id: "p1", type: "text", text: "Halo dunia" } }),
    state,
    callbacks,
  );
  consumeOpenCodeEventLine(
    JSON.stringify({
      type: "tool_use",
      sessionID: "ses_abc",
      part: { id: "t1", type: "tool", tool: "learnharness_harness_search_graph", state: { input: { query: "x" } } },
    }),
    state,
    callbacks,
  );
  consumeOpenCodeEventLine(
    JSON.stringify({
      type: "tool_use",
      sessionID: "ses_abc",
      part: { id: "t1", type: "tool", tool: "learnharness_harness_search_graph", state: { input: { query: "x" } } },
    }),
    state,
    callbacks,
  );

  assert.equal(state.sessionId, "ses_abc");
  assert.equal(state.finalText, "Halo dunia");
  assert.deepEqual(deltas, ["Halo", " dunia"]);
  assert.deepEqual(tools, ["learnharness_harness_search_graph"]);

  consumeOpenCodeEventLine(
    JSON.stringify({ type: "error", error: { type: "provider.free-limit", message: "limit reached" } }),
    state,
  );
  assert.equal(state.errorMessage, "limit reached");
});

test("OpenCode rules and turn prompt use OpenCode tool names", () => {
  const rules = buildOpenCodeSystemRules();
  assert.match(rules, /learnharness_harness_search_vault/);
  assert.match(rules, /`websearch`/);
  assert.doesNotMatch(rules, /`search_web`|`read_file`|`view_file`/);

  const topic: TopicState = {
    id: "s1",
    title: "T",
    goal: "",
    subjectType: "auto",
    phase: "orient",
    graphMode: "journey",
    activeNodeId: null,
    focusNodeIds: [],
    passiveStreak: 0,
    attachments: [],
    engine: "opencode",
    engineSessionIds: {},
    model: "opencode/big-pickle",
    threadSummary: null,
    compactedMessageCount: 0,
    compactedAt: null,
    compactionCount: 0,
    practice: null,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    nodes: [],
    edges: [],
    nextReviewAt: null,
  };
  const prompt = buildTurnPrompt(
    topic,
    { nodes: [], edges: [], updatedAt: "2026-12-19T00:00:00.000Z" },
    "Halo",
    undefined,
    "vault_only",
    opencodeAdapter.toolNames,
  );
  assert.match(prompt, /DO NOT call websearch/);
  assert.match(prompt, /learnharness_harness_search_vault/);
});
