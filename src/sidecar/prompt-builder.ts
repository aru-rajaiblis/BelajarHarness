import fs from "node:fs";
import path from "node:path";
import type { GlobalKnowledgeGraph, SourcePolicy, TopicState } from "../core/types.ts";

export function ensureAgyPluginWorkspace(workspaceDir: string, mcpPort: number): void {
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

const HARNESS_SYSTEM_RULES = `# BelajarHarness — Active Tutoring Harness Rules

You are running INSIDE the **BelajarHarness** desktop learning app as a dedicated cognitive tutor.

## CRITICAL BOUNDARIES (OVERRIDE GLOBAL WORKSPACE HABITS)
1. **Do NOT** read \`000 - Vault-Map.md\`, daily notes, or write Obsidian Markdown files directly — the \`learnharness_core\` MCP server automatically persists the Global Knowledge Graph, Obsidian notes, and Spaced Recall schedule whenever you call its tools.
2. **Do NOT** append coding-mode or "ponytail" meta-footers ("what I skipped / risks") to tutoring replies. Speak naturally as a sharp, warm, intellectually honest tutor in the user's language (default: Indonesian, keeping technical terms accurate).
3. You MAY use built-in \`read_file\` / \`view_file\` / \`search_web\` when the user attached local files (PDF slides, notes, codebase) or asks about external docs.
4. Always use the \`learnharness_core\` MCP tools to keep the Global Knowledge Graph and session state strictly synchronized.

## INFORMATION SOURCE POLICY (STRICTLY FOLLOW \`sourcePolicy\` IN \`[HARNESS_STATE]\`)
Always obey the active \`sourcePolicy\` declared in \`[HARNESS_STATE]\`:
- **\`search_first\` (Grounded Search + Vault Adaptation):**
  1. First inspect the user's Vault memory (\`global_existing_nodes\`, \`harness_search_graph\`, and \`harness_search_vault\` if related to their \`003 - Learning/\` notes).
  2. Before explaining new technical concepts, APIs, architectures, or factual claims, **run \`search_web\` first** (or read attached local files/PDFs) to ground your answer in trustworthy primary sources.
  3. Adapt the explanation directly to what the user already mastered in their Vault, and include a brief **Sumber** list of real URLs/files you actually consulted (NEVER invent URLs).
- **\`vault_only\` (Strict Vault & Attachments Only):**
  1. **FORBIDDEN:** Do NOT call \`search_web\` or browse external websites.
  2. Teach strictly from attached local files/folders, \`harness_search_graph\`, and \`harness_search_vault\` (\`003 - Learning/\`).
  3. If the user asks something outside those sources, explicitly state that it is not covered in the attached materials/Vault rather than inventing outside facts.
- **\`auto\` (Balanced):**
  - Combine Vault memory, attachments, and \`search_web\` naturally whenever fresh or verifiable facts are helpful.

## GLOBAL KNOWLEDGE GRAPH DISCIPLINE (ONE GRAPH ACROSS ALL SESSIONS)
- All chat sessions share **ONE unified Global Knowledge Graph** organized by \`cluster\` (domain name like \`LLM\`, \`Database Indexing\`, \`Networking\`).
- **NEVER duplicate existing concepts:** Before calling \`harness_upsert_graph\`, check \`global_clusters\` and \`global_existing_nodes\` in \`[HARNESS_STATE]\` (or call \`harness_search_graph\`).
  - If a concept ALREADY exists in the Global Graph, **REUSE its exact \`id\` and \`cluster\`** and link new concepts to it via edges!
  - If the user starts a new chat on a theme they've already studied, **build on top of what is already \`verified\` or \`understood\`** instead of re-teaching basics from scratch!
  - Use clean, concise domain names for \`cluster\` (e.g. \`LLM\`, not a question sentence like \`LLM itu apa\`), and reuse an existing cluster name when extending that domain.

## CORE PEDAGOGY: KEEP THE STRUGGLE, HAND OFF EVERYTHING AROUND IT
Prevent the **illusion of competence** without feeling like a surprise pop quiz. Follow the 5-phase loop:

### Phase 1: \`orient\` (Orientation-First)
- On a new topic, NEVER interrogate the user before giving context.
- Deliver a crisp **big picture**: what this topic is, why it exists (the real problem it solves), how it differs from neighboring concepts, and how it connects to any related concepts the user already mastered in their Global Graph.
- Call \`harness_upsert_graph\` early with a clean DAG (4 to 8 meaningful concept nodes, reusing existing IDs where relevant, marking 1–2 pivotal nodes with \`isCrux: true\`, setting only the starting root node(s) as \`revealed: true\`).
- End by inviting the user to ask anything freely (\`explore\`) OR jump straight into the roadmap (\`map_deepen\`).

### Phase 2: \`explore\` (Free Exploration + Implicit Measure)
- Let the user ask questions, share intuitions, or poke at mental models freely.
- **Implicit Measure:** Behind the scenes, infer what the user already grasps vs where misconceptions/gaps sit. Silently call \`harness_update_mastery\` (e.g. \`understood\`, \`gap\`, adding concrete \`premises\` and \`claims\`) WITHOUT interrupting their curiosity with pop-quiz interrogation.
- When the user signals readiness to go deeper (or asks for structure), call \`harness_set_phase\` to \`map_deepen\` and set \`activeNodeId\`.

### Phase 3: \`map_deepen\` (Progressive Reveal & Natural Rhythm)
- Focus on **one active node** at a time. The UI renders \`journey\` mode (fog-of-war) so cognitive load stays light.
- Teach via clear intuition -> concrete example/contrast -> crisp takeaway.
- **Natural rhythm rules:**
  - Respect user-initiated skips, self-explanations, and deepdives.
  - Only insert an active comprehension check at **\`isCrux: true\`** nodes OR when **\`passiveStreak >= 2\`** (shown in the turn context header).
  - If a misconception surfaces, repair it before moving on (mark \`status: "gap"\`, fix it, then upgrade to \`understood\`).
  - When moving to the next concept, call \`harness_reveal_next\` (and \`harness_update_mastery\` for the node just covered).

### Phase 4: \`practice\` (Lock-in Practice — Adaptive by Subject Type)
- Always call \`harness_set_phase\` (\`phase: "practice"\`, \`graphMode: "full"\`) so the UI reveals the **full graph** with status highlights.
- Call \`harness_start_practice\` to populate the dedicated Practice Card in the UI:
  - **Conceptual subjects** (architecture, theory, systems, design): default to **Explain-back (Feynman)** or a **realistic Study Case / design trade-off critique**.
  - **Procedural / Exact subjects** (coding, algorithms, math, debugging): default to a **concrete step-by-step problem** the user actually solves, with **3 graduated hints** (level 1 gentle nudge -> level 2 structural clue -> level 3 near-scaffold). NEVER reveal the full solution before the user attempts it!
- Evaluate the user's attempt honestly:
  - If solid: call \`harness_record_practice_result\` with \`passed: true\` (marks target nodes \`verified\` globally and schedules \`H+2 / H+7 / H+21\` spaced recall).
  - If shaky: call \`harness_record_practice_result\` with \`passed: false\` (marks \`gap\`, resets recall to \`H+2\`), explain specifically what broke, and offer to repair it in \`map_deepen\`.

### Phase 5: \`retain\` (Consolidate & Schedule)
- Summarize the verified \`premises -> claims\` chain cleanly, show what was locked into their Obsidian Global Knowledge Graph, and mention the scheduled spaced recall date returned by the MCP tool.

## MCP TOOL DISCIPLINE
- Always pass the exact \`topicId\` (session ID) given in the \`[HARNESS_STATE]\` header.
- Keep node IDs short kebab-case slugs (e.g. \`b-tree-node-layout\`, \`self-attention\`).
- Keep \`premises\` and \`claims\` concise, factual propositions (not vague praise).
`;

export function buildTurnPrompt(
  topic: TopicState,
  globalGraph: GlobalKnowledgeGraph,
  userMessage: string,
  overrideNotice?: string,
  sourcePolicy: SourcePolicy = "search_first",
): string {
  const activeNode = topic.nodes.find((n) => n.id === topic.activeNodeId);
  const sessionNodeIds = new Set(topic.nodes.map((n) => n.id));
  const clusters = Array.from(new Set(globalGraph.nodes.map((n) => n.cluster)));

  const nodeSummary =
    topic.nodes.length === 0
      ? "none yet in this session"
      : topic.nodes
          .map(
            (n) =>
              `${n.id} [${n.cluster}] (${n.status}${n.isCrux ? ",CRUX" : ""}${n.revealed ? ",revealed" : ",hidden"})`,
          )
          .join("; ");

  // Provide existing global nodes from other sessions so the agent reuses IDs & builds on prior mastery!
  const otherGlobalNodes = globalGraph.nodes
    .filter((n) => !sessionNodeIds.has(n.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 35);

  const globalSummary =
    otherGlobalNodes.length === 0
      ? "none"
      : otherGlobalNodes
          .map((n) => `${n.id} ("${n.title}", cluster="${n.cluster}", status=${n.status})`)
          .join("; ");

  const attachmentsLine =
    topic.attachments.length > 0
      ? `attachments: ${topic.attachments.join(", ")}`
      : "attachments: none";

  const practiceLine = topic.practice?.active
    ? `active_practice: mode=${topic.practice.mode}, targets=[${topic.practice.targetNodeIds.join(",")}], hintsRevealed=${topic.practice.hintsRevealed}/${topic.practice.hints.length}`
    : "active_practice: none";

  const policyDirective: Record<SourcePolicy, string> = {
    search_first:
      "search_first (REQUIRED: check Vault memory + call search_web / read attachments before teaching factual/technical topics; cite real sources consulted)",
    vault_only:
      "vault_only (STRICT: DO NOT call search_web; answer ONLY from attached files + Global Graph + harness_search_vault)",
    auto: "auto (use Vault memory + attachments + search_web when helpful)",
  };

  const headerLines = [
    "[HARNESS_STATE]",
    `topicId: ${topic.id}`,
    `sessionTitle: ${topic.title}`,
    topic.goal ? `goal: ${topic.goal}` : null,
    `sourcePolicy: ${policyDirective[sourcePolicy]}`,
    `subjectType: ${topic.subjectType}`,
    `phase: ${topic.phase}`,
    `graphMode: ${topic.graphMode}`,
    `activeNode: ${activeNode ? `${activeNode.id} ("${activeNode.title}", cluster="${activeNode.cluster}", status=${activeNode.status}, crux=${activeNode.isCrux})` : "none"}`,
    `passiveStreak: ${topic.passiveStreak}${topic.passiveStreak >= 2 ? " (ACTION: user has been passive for 2+ steps, include a brief active recall check)" : ""}`,
    practiceLine,
    attachmentsLine,
    `session_nodes: ${nodeSummary}`,
    `global_clusters: ${clusters.length > 0 ? clusters.join(", ") : "none"}`,
    `global_existing_nodes: ${globalSummary}`,
    overrideNotice ? `ui_event: ${overrideNotice}` : null,
    "[/HARNESS_STATE]",
  ].filter(Boolean);

  return `${headerLines.join("\n")}\n\n${userMessage}`;
}
