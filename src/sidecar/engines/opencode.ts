import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ModelInfo, ToolActivity } from "../../core/types.ts";
import { HARNESS_SYSTEM_RULES } from "../prompt-builder.ts";
import type {
  EngineAdapter,
  EnginePromptInput,
  EngineTurnInput,
  EngineTurnResult,
} from "./types.ts";

let cachedModels: { at: number; models: ModelInfo[] } | null = null;
let cachedWorkspace: { workspaceDir: string; mcpPort: number } | null = null;

export function buildOpenCodeSystemRules(): string {
  return HARNESS_SYSTEM_RULES
    .replaceAll("learnharness_core", "learnharness")
    .replaceAll("`read_file` / `view_file`", "`read` (plus `glob` / `grep`)")
    .replaceAll("harness_", "learnharness_harness_")
    .replaceAll("search_web", "websearch")
    .replaceAll("read_file", "read")
    .replaceAll("view_file", "read");
}

function openCodeEnv(workspaceDir: string): NodeJS.ProcessEnv {
  const configDir = path.join(workspaceDir, ".opencode-config");
  fs.mkdirSync(configDir, { recursive: true });
  return {
    ...process.env,
    OPENCODE_CONFIG_DIR: configDir,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
  };
}

/**
 * Project-local workspace for OpenCode: isolated config dir so the user's global
 * AGENTS.md/opencode.json never leaks in, while auth stays in the shared data dir.
 */
export function ensureOpenCodeWorkspace(workspaceDir: string, mcpPort: number): void {
  if (
    cachedWorkspace?.workspaceDir === workspaceDir &&
    cachedWorkspace.mcpPort === mcpPort &&
    fs.existsSync(path.join(workspaceDir, "AGENTS.md")) &&
    fs.existsSync(path.join(workspaceDir, "opencode.json"))
  ) {
    return;
  }

  fs.mkdirSync(workspaceDir, { recursive: true });
  const configDir = path.join(workspaceDir, ".opencode-config");
  fs.mkdirSync(configDir, { recursive: true });

  const config = {
    $schema: "https://opencode.ai/config.json",
    default_agent: "tutor",
    snapshots: false,
    agents: {
      tutor: {
        description: "BelajarHarness cognitive tutor (MCP-only, read-only)",
        mode: "primary",
        permissions: [
          { action: "edit", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "deny" },
          { action: "subagent", resource: "*", effect: "deny" },
          { action: "execute", resource: "*", effect: "deny" },
          { action: "question", resource: "*", effect: "deny" },
          { action: "generate_image", resource: "*", effect: "deny" },
          { action: "generate_video", resource: "*", effect: "deny" },
          { action: "automation_*", resource: "*", effect: "deny" },
          { action: "opencode_*", resource: "*", effect: "deny" },
          { action: "skill", resource: "*", effect: "deny" },
        ],
      },
      summarizer: {
        description: "BelajarHarness one-shot thread summarizer (no tools)",
        mode: "primary",
        permissions: [
          { action: "edit", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "deny" },
          { action: "subagent", resource: "*", effect: "deny" },
          { action: "execute", resource: "*", effect: "deny" },
          { action: "question", resource: "*", effect: "deny" },
          { action: "generate_image", resource: "*", effect: "deny" },
          { action: "generate_video", resource: "*", effect: "deny" },
          { action: "automation_*", resource: "*", effect: "deny" },
          { action: "opencode_*", resource: "*", effect: "deny" },
          { action: "skill", resource: "*", effect: "deny" },
          { action: "read", resource: "*", effect: "deny" },
          { action: "glob", resource: "*", effect: "deny" },
          { action: "grep", resource: "*", effect: "deny" },
          { action: "websearch", resource: "*", effect: "deny" },
          { action: "webfetch", resource: "*", effect: "deny" },
          { action: "learnharness_*", resource: "*", effect: "deny" },
        ],
      },
    },
    mcp: {
      servers: {
        learnharness: {
          type: "remote",
          url: `http://127.0.0.1:${mcpPort}/mcp`,
          oauth: false,
          codemode: false,
          // BelajarHarness MCP speaks protocol 2025-03-26; skip the 2026-07-28 probe.
          protocol: "legacy",
        },
      },
    },
  };

  fs.writeFileSync(
    path.join(workspaceDir, "opencode.json"),
    JSON.stringify(config, null, 2) + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(workspaceDir, "AGENTS.md"),
    buildOpenCodeSystemRules(),
    "utf8",
  );
  cachedWorkspace = { workspaceDir, mcpPort };
}

export function listOpenCodeModels(
  workspaceDir: string,
  forceRefresh = false,
): Promise<ModelInfo[]> {
  if (!forceRefresh && cachedModels && Date.now() - cachedModels.at < 60_000) {
    return Promise.resolve(cachedModels.models);
  }

  return new Promise((resolve) => {
    execFile(
      "opencode",
      ["models"],
      { timeout: 15_000, env: openCodeEnv(workspaceDir) },
      (err, stdout) => {
        if (err) {
          resolve(cachedModels?.models ?? []);
          return;
        }
        const models: ModelInfo[] = [];
        for (const rawLine of stdout.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || !line.includes("/") || /\s/.test(line)) continue;
          models.push({ id: line, label: line });
        }
        if (models.length > 0) {
          cachedModels = { at: Date.now(), models };
        }
        resolve(models);
      },
    );
  });
}

const HARNESS_TOOL_LABELS: Record<string, string> = {
  harness_get_state: "Membaca state belajar",
  harness_search_graph: "Mencari konsep di Global Graph",
  harness_search_vault: "Mencari catatan di Vault (003 - Learning)",
  harness_set_phase: "Mengubah fase belajar",
  harness_upsert_graph: "Memperbarui Global Knowledge Graph",
  harness_reveal_next: "Membuka node berikutnya",
  harness_update_mastery: "Mencatat pemahaman konsep",
  harness_start_practice: "Menyiapkan tantangan Practice",
  harness_record_practice_result: "Mencatat hasil Practice & jadwal recall",
};

function summarizeOpenCodeTool(
  toolName: string,
  toolInput: Record<string, unknown>,
): ToolActivity {
  const bare = toolName.replace(/^learnharness_/, "");
  const friendly = HARNESS_TOOL_LABELS[bare];
  if (friendly) return { name: toolName, summary: friendly };

  if (toolName === "read" || toolName === "glob" || toolName === "grep") {
    const target = String(toolInput.filePath || toolInput.path || toolInput.pattern || "");
    return {
      name: toolName,
      summary: target ? `Membaca ${path.basename(target)}` : "Membaca file",
    };
  }
  if (toolName === "websearch" || toolName === "webfetch") {
    const q = String(toolInput.query || toolInput.url || "");
    return { name: toolName, summary: q ? `Riset web: ${q.slice(0, 48)}` : "Riset web" };
  }
  return { name: toolName, summary: `Tool: ${toolName}` };
}

export interface OpenCodeEventState {
  sessionId: string | null;
  finalText: string;
  toolEvents: ToolActivity[];
  errorMessage: string | null;
  partTexts: Map<string, string>;
  partOrder: string[];
  seenToolCalls: Set<string>;
}

export function createOpenCodeEventState(initialSessionId: string | null): OpenCodeEventState {
  return {
    sessionId: initialSessionId,
    finalText: "",
    toolEvents: [],
    errorMessage: null,
    partTexts: new Map(),
    partOrder: [],
    seenToolCalls: new Set(),
  };
}

function syncFinalText(state: OpenCodeEventState): void {
  state.finalText = state.partOrder
    .map((id) => state.partTexts.get(id) ?? "")
    .join("")
    .trim();
}

export function consumeOpenCodeEventLine(
  line: string,
  state: OpenCodeEventState,
  callbacks?: {
    onDelta?: (delta: string) => void;
    onToolActivity?: (activity: ToolActivity) => void;
  },
): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;

  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }

  if (typeof ev.sessionID === "string" && ev.sessionID) {
    state.sessionId = ev.sessionID;
  }

  if (ev.type === "error" && ev.error && typeof ev.error === "object") {
    const err = ev.error as Record<string, unknown>;
    state.errorMessage = String(err.message || err.type || "OpenCode error");
    return;
  }

  if (!ev.part || typeof ev.part !== "object") return;
  const part = ev.part as Record<string, unknown>;

  if (ev.type === "text" && part.type === "text" && typeof part.text === "string") {
    const partId = typeof part.id === "string" ? part.id : "";
    if (!partId) return;
    const prev = state.partTexts.get(partId) ?? "";
    if (!state.partTexts.has(partId)) state.partOrder.push(partId);
    if (part.text === prev) return;
    const delta = part.text.startsWith(prev) ? part.text.slice(prev.length) : part.text;
    state.partTexts.set(partId, part.text);
    syncFinalText(state);
    if (delta) callbacks?.onDelta?.(delta);
    return;
  }

  if (ev.type === "tool_use" && part.type === "tool" && typeof part.tool === "string") {
    const callId = typeof part.id === "string" ? part.id : "";
    if (callId && state.seenToolCalls.has(callId)) return;
    if (callId) state.seenToolCalls.add(callId);
    const toolState = (part.state ?? {}) as Record<string, unknown>;
    const toolInput =
      toolState.input && typeof toolState.input === "object"
        ? (toolState.input as Record<string, unknown>)
        : {};
    const activity = summarizeOpenCodeTool(part.tool, toolInput);
    state.toolEvents.push(activity);
    callbacks?.onToolActivity?.(activity);
  }
}

export function runOpenCodeTurn(input: EngineTurnInput): Promise<EngineTurnResult> {
  return new Promise((resolve, reject) => {
    ensureOpenCodeWorkspace(input.workspaceDir, input.mcpPort);

    const args: string[] = [
      "run",
      "--standalone",
      "--format",
      "json",
      "--auto",
      "--agent",
      "tutor",
    ];
    if (input.model) args.push("--model", input.model);
    if (input.sessionId) {
      args.push("--session", input.sessionId);
    } else {
      args.push("--title", input.title);
    }
    args.push(input.prompt);

    const child = spawn("opencode", args, {
      cwd: input.workspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: openCodeEnv(input.workspaceDir),
    });

    const state = createOpenCodeEventState(input.sessionId);
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 2000).unref();
    };

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const consumeLine = (line: string) => {
      consumeOpenCodeEventLine(line, state, {
        onDelta: input.onDelta,
        onToolActivity: input.onToolActivity,
      });
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let idx = stdoutBuffer.indexOf("\n");
      while (idx !== -1) {
        consumeLine(stdoutBuffer.slice(0, idx));
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        idx = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      input.signal?.removeEventListener("abort", onAbort);
      reject(new Error(`Gagal menjalankan opencode CLI: ${err.message}`));
    });

    child.on("close", (code) => {
      input.signal?.removeEventListener("abort", onAbort);
      if (stdoutBuffer.trim()) consumeLine(stdoutBuffer);

      if (aborted) {
        reject(new Error("Sesi dibatalkan oleh pengguna."));
        return;
      }

      if (state.errorMessage) {
        reject(new Error(state.errorMessage));
        return;
      }

      const text = state.finalText;
      if (code !== 0 && !text) {
        const detail = stderrBuffer.trim() || `opencode keluar dengan kode ${code}`;
        reject(new Error(detail));
        return;
      }

      resolve({
        sessionId: state.sessionId,
        text,
        toolEvents: state.toolEvents,
      });
    });
  });
}

export function runOpenCodePrompt(input: EnginePromptInput): Promise<string> {
  return new Promise((resolve, reject) => {
    ensureOpenCodeWorkspace(input.workspaceDir, input.mcpPort);

    const args: string[] = [
      "run",
      "--standalone",
      "--format",
      "json",
      "--auto",
      "--agent",
      "summarizer",
      "--title",
      "Ringkasan Thread",
    ];
    if (input.model) args.push("--model", input.model);
    args.push(input.prompt);

    const child = spawn("opencode", args, {
      cwd: input.workspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: openCodeEnv(input.workspaceDir),
    });

    const state = createOpenCodeEventState(null);
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 2000).unref();
    };
    if (input.signal) {
      if (input.signal.aborted) onAbort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
    }

    const consumeLine = (line: string) => {
      consumeOpenCodeEventLine(line, state);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let idx = stdoutBuffer.indexOf("\n");
      while (idx !== -1) {
        consumeLine(stdoutBuffer.slice(0, idx));
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        idx = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      input.signal?.removeEventListener("abort", onAbort);
      reject(new Error(`Gagal menjalankan opencode CLI: ${err.message}`));
    });
    child.on("close", (code) => {
      input.signal?.removeEventListener("abort", onAbort);
      if (stdoutBuffer.trim()) consumeLine(stdoutBuffer);
      if (aborted) {
        reject(new Error("Ringkasan dibatalkan."));
        return;
      }
      if (state.errorMessage) {
        reject(new Error(state.errorMessage));
        return;
      }
      const text = state.finalText;
      if (code !== 0 && !text) {
        reject(new Error(stderrBuffer.trim() || `opencode keluar dengan kode ${code}`));
        return;
      }
      resolve(text);
    });
  });
}

export const opencodeAdapter: EngineAdapter = {
  id: "opencode",
  label: "OpenCode CLI",
  defaultModel: "opencode/big-pickle",
  toolNames: {
    webSearch: "websearch",
    searchVault: "learnharness_harness_search_vault",
  },
  ensureWorkspace(workspaceDir, ctx) {
    ensureOpenCodeWorkspace(workspaceDir, ctx.mcpPort);
  },
  listModels(workspaceDir, forceRefresh = false) {
    return listOpenCodeModels(workspaceDir, forceRefresh);
  },
  runTurn(input) {
    return runOpenCodeTurn(input);
  },
  runPrompt(input) {
    return runOpenCodePrompt(input);
  },
};
