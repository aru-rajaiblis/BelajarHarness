# BelajarHarness

Aplikasi desktop *local-first* untuk belajar mendalam tanpa ilusi kompetensi, terinspirasi dari *LearnHarness* dengan alur 5 fase (*Orientation-first + Implicit Measure*) dan sinkronisasi langsung ke Obsidian Vault (`008 - LearnHarness/`).

## Arsitektur

- **Desktop Shell:** Tauri 2 (`src-tauri/`) + native file/folder dialog
- **Frontend:** React 19 + Vite + `@xyflow/react` + `@dagrejs/dagre` (Mode Jalan *fog-of-war* & Mode Menyeluruh)
- **Sidecar:** Node 26 TypeScript (`src/sidecar/server.ts`) — HTTP + SSE + Streamable HTTP MCP server (`/mcp`)
- **LLM Engine — adapter registry (`src/sidecar/engines/`):**
  - Kontrak `EngineAdapter` menyeragamkan `ensureWorkspace`, `listModels`, `runTurn`, `runPrompt`, dan `toolNames`; engine terdaftar di `engines/index.ts` dan otomatis muncul di `/api/engines` + dropdown Pengaturan.
  - `agy` CLI lokal (`stream-json`, `--conversation`) dengan plugin workspace-local (`.runtime/agy-workspace/.agents/plugins/learnharness/`) tanpa menyentuh konfigurasi global `agy`.
  - `opencode` CLI lokal (`run --format json --session --model`) dengan workspace terisolasi di `.runtime/opencode-workspace/` (`opencode.json` + `AGENTS.md`, `OPENCODE_CONFIG_DIR` terpisah, MCP remote ke sidecar, permission edit/shell ditolak).
  - ID sesi per engine disimpan di `session.json` sebagai `engineSessionIds` (mis. `{ "agy": "...", "opencode": "..." }`), dan pilihan model per engine di `settings.json` sebagai `modelsByEngine`; data lama (`agyConversationId`, `opencodeSessionId`, `defaultModel`, `opencodeModel`) dimigrasi otomatis saat dibaca.
  - Menambah CLI baru (mis. Claude Code): buat satu file adapter di `src/sidecar/engines/`, daftarkan di `engines/index.ts`, tanpa mengubah server, prompt builder, vault store, maupun UI.
- **Auto-Compaction & Ringkasan Thread (`src/sidecar/compaction.ts`):**
  - Sebelum giliran chat, jika pesan belum terkompaksi mencapai `triggerTurns` (default 8) atau estimasi `maxInputTokens` (default 12.000), sidecar merangkum thread lewat `adapter.runPrompt()` satu kali tanpa session resume.
  - Strategi: `auto` (LLM → fallback ringkasan deterministik lokal), `llm-ephemeral` (hanya LLM; gagal = tidak reset, coba lagi nanti), atau `deterministic` (tanpa token).
  - Konteks bacaan `sidecar` menyertakan slice Global Graph, lampiran, dan catatan `003 - Learning` yang relevan; `none` hanya memakai transkrip.
  - Ringkasan disimpan di `session.json` (`threadSummary`, `compactedMessageCount`, `compactedAt`, `compactionCount`), ID sesi semua engine di-reset, `messages.jsonl` tetap utuh untuk UI, dan giliran berikutnya menyuntikkan `[THREAD_SUMMARY]` ke prompt.
  - Dapat diatur dari Pengaturan (aktif/strategi/konteks/trigger/batas token/model summarizer) atau field `compaction` di `.harness/settings.json`.
- **Storage Hybrid di Vault Obsidian (`008 - LearnHarness/`):**
  - `008 - LearnHarness.md` — Master Note dengan Mermaid Global Graph, daftar klaster konsep, dan daftar sesi
  - `concepts/<node-id>.md` — 1 Knowledge Graph global terpadu ber-`[[Wiki Links]]` untuk Obsidian Graph View (dipakai bersama lintas sesi tanpa duplikat)
  - `sessions/<session-id>/` — `session.json` & `messages.jsonl` per sesi chat (menghapus sesi tidak menghapus konsep global)
  - `.harness/` — `graph.json` & `settings.json` (otomatis memigrasi folder topik format lama v0.1)

## Cara Menjalankan

```bash
pnpm install

# Mode web lokal (sidecar + Vite di http://localhost:1420)
pnpm dev

# Mode Desktop App Tauri 2 (Arch Linux butuh webkit2gtk-4.1)
sudo pacman -S webkit2gtk-4.1
pnpm tauri:dev
```

## Pengujian

```bash
pnpm typecheck
pnpm test
pnpm build:ui
```

## Kredit & Inspirasi

Konsep *agent harness* untuk belajar mendalam (*keep the struggle, hand off everything around it*) terinspirasi dari:

- **YouTube:** [Agent Harness for Learning Things — Eero Alvar](https://youtu.be/nfTDljFG2g0?si=vRACRI8KjJj34Hvp)
- **Referensi Open-Source:** [`amosblomqvist/learnharness`](https://github.com/amosblomqvist/learnharness) ([learnharness.ai](https://learnharness.ai))

