import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ModelInfo, ToolActivity } from "../../core/types.ts";
import { HARNESS_SYSTEM_RULES } from "../prompt-builder.ts";
import type { EngineAdapter, EnginePromptInput, EngineTurnInput, EngineTurnResult } from "./types.ts";

let cachedModels: { at: number; models: ModelInfo[] } | null = null;

export function listAgyModels(forceRefresh = false): Promise<ModelInfo[]> {
  if (!forceRefresh && cachedModels && Date.now() - cachedModels.at < 60_000) {
    return Promise.resolve(cachedModels.models);
  }

  return new Promise((resolve) => {
    execFile("agy", ["models"], { timeout: 15_000 }, (err, stdout) => {
      if (err) {
        resolve(
          cachedModels?.models ?? [
            { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
            { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
          ],
        );
        return;
      }

      const models: ModelInfo[] = [];
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("Fetching")) continue;
        const tabIdx = line.indexOf("\t");
        if (tabIdx > 0) {
          models.push({
            id: line.slice(0, tabIdx).trim(),
            label: line.slice(tabIdx + 1).trim(),
          });
        } else {
          const parts = line.split(/\s{2,}/);
          if (parts.length >= 2) {
            models.push({ id: parts[0].trim(), label: parts.slice(1).join(" ").trim() });
          }
        }
      }

      if (models.length > 0) {
        cachedModels = { at: Date.now(), models };
        resolve(models);
      } else {
        resolve([{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }]);
      }
    });
  });
}

function ensureAgyPluginWorkspace(workspaceDir: string, mcpPort: number): void {
  const pluginDir = path.join(workspaceDir, ".agents", "plugins", "learnharness");
  const rulesDir = path.join(pluginDir, "rules");
  fs.mkdirSync(rulesDir, { recursive: true });

  fs.writeFileSync(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify({ name: "learnharness" }, null, 2) + "\n",
    "utf8",
  );

  fs.writeFileSync(
    path.join(pluginDir, "mcp_config.json"),
    JSON.stringify(
      {
        mcpServers: {
          core: {
            url: `http://127.0.0.1:${mcpPort}/mcp`,
          },
        },
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  fs.writeFileSync(path.join(rulesDir, "AGENTS.md"), HARNESS_SYSTEM_RULES, "utf8");
}

function collectAddDirs(attachments: string[]): string[] {
  const dirs = new Set<string>();
  for (const rawPath of attachments) {
    try {
      const resolved = path.resolve(rawPath);
      if (!fs.existsSync(resolved)) continue;
      const stat = fs.statSync(resolved);
      dirs.add(stat.isDirectory() ? resolved : path.dirname(resolved));
    } catch {
      // Ignore inaccessible paths; agy will mention if unreadable.
    }
  }
  return Array.from(dirs);
}

function summarizeToolEvent(toolName: string, params: Record<string, unknown> | undefined): ToolActivity {
  if (toolName === "call_mcp_tool") {
    const innerName = String(params?.ToolName || "harness");
    const friendly: Record<string, string> = {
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
    return {
      name: innerName,
      summary: friendly[innerName] ?? `MCP: ${innerName}`,
    };
  }
  if (toolName === "read_file" || toolName === "view_file") {
    const p = String(params?.Path || params?.AbsolutePath || "");
    return { name: toolName, summary: p ? `Membaca ${path.basename(p)}` : "Membaca file" };
  }
  if (toolName === "search_web") {
    const q = String(params?.query || "");
    return { name: toolName, summary: q ? `Riset web: ${q.slice(0, 48)}` : "Riset web" };
  }
  return { name: toolName, summary: `Tool: ${toolName}` };
}

export function runAgyTurn(input: EngineTurnInput): Promise<EngineTurnResult> {
  return new Promise((resolve, reject) => {
    const args: string[] = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--dangerously-skip-permissions",
    ];

    if (input.sessionId) {
      args.push("--conversation", input.sessionId);
    }

    if (input.model) {
      args.push("--model", input.model);
    }

    for (const dir of collectAddDirs(input.attachments)) {
      args.push("--add-dir", dir);
    }

    const child = spawn("agy", args, {
      cwd: input.workspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let stdoutBuffer = "";
    let stderrBuffer = "";
    let conversationId: string | null = input.sessionId;
    let streamedText = "";
    let finalResponseText = "";
    const toolEvents: ToolActivity[] = [];
    const seenToolStepIndices = new Set<number>();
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

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (ev.event === "init" && typeof ev.conversation_id === "string") {
        conversationId = ev.conversation_id;
        return;
      }

      if (ev.event === "step_update" && ev.step_update && typeof ev.step_update === "object") {
        const step = ev.step_update as Record<string, unknown>;
        if (typeof step.conversation_id === "string") {
          conversationId = step.conversation_id;
        }

        if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
          streamedText += step.text_delta;
          input.onDelta(step.text_delta);
        }

        if (step.step_type === "tool" && typeof step.tool_name === "string") {
          const stepIndex = typeof step.step_index === "number" ? step.step_index : -1;
          if (stepIndex === -1 || !seenToolStepIndices.has(stepIndex)) {
            if (stepIndex !== -1) seenToolStepIndices.add(stepIndex);
            const toolInfo = (step.tool_info ?? {}) as Record<string, unknown>;
            const params = (toolInfo.parameters ?? {}) as Record<string, unknown>;
            const activity = summarizeToolEvent(step.tool_name, params);
            // Skip internal schema-read chatter so the UI only shows meaningful harness/source actions.
            if (
              !(
                step.tool_name === "read_file" &&
                String(params.Path || "").includes("/.gemini/antigravity-cli/mcp/")
              )
            ) {
              toolEvents.push(activity);
              input.onToolActivity(activity);
            }
          }
        }
        return;
      }

      if (ev.event === "result" && ev.result && typeof ev.result === "object") {
        const res = ev.result as Record<string, unknown>;
        if (typeof res.conversation_id === "string") {
          conversationId = res.conversation_id;
        }
        if (typeof res.response === "string") {
          finalResponseText = res.response;
        }
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let idx = stdoutBuffer.indexOf("\n");
      while (idx !== -1) {
        const line = stdoutBuffer.slice(0, idx);
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        processLine(line);
        idx = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      input.signal?.removeEventListener("abort", onAbort);
      reject(new Error(`Gagal menjalankan agy CLI: ${err.message}`));
    });

    child.on("close", (code) => {
      input.signal?.removeEventListener("abort", onAbort);
      if (stdoutBuffer.trim()) processLine(stdoutBuffer);

      if (aborted) {
        reject(new Error("Sesi dibatalkan oleh pengguna."));
        return;
      }

      const text = (streamedText || finalResponseText).trim();
      if (code !== 0 && !text) {
        const detail = stderrBuffer.trim() || `agy keluar dengan kode ${code}`;
        reject(new Error(detail));
        return;
      }

      resolve({
        sessionId: conversationId,
        text,
        toolEvents,
      });
    });
  });
}

export function runAgyPrompt(input: EnginePromptInput): Promise<string> {
  return new Promise((resolve, reject) => {
    const args: string[] = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--disable-slash-commands",
      "--dangerously-skip-permissions",
    ];
    if (input.model) args.push("--model", input.model);

    const child = spawn("agy", args, {
      cwd: input.workspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let stdoutBuffer = "";
    let stderrBuffer = "";
    let streamedText = "";
    let finalResponseText = "";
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

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }
      if (ev.event === "step_update" && ev.step_update && typeof ev.step_update === "object") {
        const step = ev.step_update as Record<string, unknown>;
        if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
          streamedText += step.text_delta;
        }
        return;
      }
      if (ev.event === "result" && ev.result && typeof ev.result === "object") {
        const res = ev.result as Record<string, unknown>;
        if (typeof res.response === "string") finalResponseText = res.response;
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let idx = stdoutBuffer.indexOf("\n");
      while (idx !== -1) {
        processLine(stdoutBuffer.slice(0, idx));
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        idx = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      input.signal?.removeEventListener("abort", onAbort);
      reject(new Error(`Gagal menjalankan agy CLI: ${err.message}`));
    });
    child.on("close", (code) => {
      input.signal?.removeEventListener("abort", onAbort);
      if (stdoutBuffer.trim()) processLine(stdoutBuffer);
      if (aborted) {
        reject(new Error("Ringkasan dibatalkan."));
        return;
      }
      const text = (streamedText || finalResponseText).trim();
      if (code !== 0 && !text) {
        reject(new Error(stderrBuffer.trim() || `agy keluar dengan kode ${code}`));
        return;
      }
      resolve(text);
    });
  });
}

export const agyAdapter: EngineAdapter = {
  id: "agy",
  label: "agy CLI",
  defaultModel: "gemini-4-neon-high",
  toolNames: {
    webSearch: "search_web",
    searchVault: "harness_search_vault",
  },
  ensureWorkspace(workspaceDir, ctx) {
    ensureAgyPluginWorkspace(workspaceDir, ctx.mcpPort);
  },
  listModels(_workspaceDir, forceRefresh = false) {
    return listAgyModels(forceRefresh);
  },
  runTurn(input) {
    return runAgyTurn(input);
  },
  runPrompt(input) {
    return runAgyPrompt(input);
  },
};
