import type { EngineDescriptor } from "../../core/types.ts";
import { agyAdapter } from "./agy.ts";
import { opencodeAdapter } from "./opencode.ts";
import type { EngineAdapter } from "./types.ts";

const adapters = new Map<string, EngineAdapter>(
  [agyAdapter, opencodeAdapter].map((adapter): [string, EngineAdapter] => [adapter.id, adapter]),
);

export function listEngines(): EngineAdapter[] {
  return Array.from(adapters.values());
}

export function hasEngine(id: string): boolean {
  return adapters.has(id);
}

export function getEngine(id: string): EngineAdapter {
  const adapter = adapters.get(id);
  if (!adapter) throw new Error(`Engine tidak dikenal: "${id}"`);
  return adapter;
}

export function listEngineDescriptors(): EngineDescriptor[] {
  return listEngines().map(({ id, label, defaultModel }) => ({ id, label, defaultModel }));
}

export function defaultModelsByEngine(): Record<string, string> {
  return Object.fromEntries(listEngines().map((adapter) => [adapter.id, adapter.defaultModel]));
}
