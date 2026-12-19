import type {
  EngineDescriptor,
  EngineToolNames,
  ModelInfo,
  ToolActivity,
} from "../../core/types.ts";

export interface EngineTurnInput {
  workspaceDir: string;
  mcpPort: number;
  sessionId: string | null;
  title: string;
  attachments: string[];
  prompt: string;
  model: string | null;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  onToolActivity: (activity: ToolActivity) => void;
}

export interface EnginePromptInput {
  workspaceDir: string;
  mcpPort: number;
  model: string | null;
  prompt: string;
  signal?: AbortSignal;
}

export interface EngineTurnResult {
  sessionId: string | null;
  text: string;
  toolEvents: ToolActivity[];
}

export interface EngineAdapter extends EngineDescriptor {
  toolNames: EngineToolNames;
  ensureWorkspace(workspaceDir: string, ctx: { mcpPort: number }): void;
  listModels(workspaceDir: string, forceRefresh?: boolean): Promise<ModelInfo[]>;
  runTurn(input: EngineTurnInput): Promise<EngineTurnResult>;
  /** One-shot prompt with no session reuse, used for background summarization. */
  runPrompt(input: EnginePromptInput): Promise<string>;
}
