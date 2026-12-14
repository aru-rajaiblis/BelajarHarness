# BelajarHarness

Aplikasi desktop *local-first* untuk belajar mendalam tanpa ilusi kompetensi, terinspirasi dari *LearnHarness* dengan alur 5 fase (*Orientation-first + Implicit Measure*) dan sinkronisasi langsung ke Obsidian Vault (`008 - LearnHarness/`).

## Arsitektur

- **Desktop Shell:** Tauri 2 (`src-tauri/`) + native file/folder dialog
- **Frontend:** React 19 + Vite + `@xyflow/react` + `@dagrejs/dagre` (Mode Jalan *fog-of-war* & Mode Menyeluruh)
- **Sidecar:** Node 26 TypeScript (`src/sidecar/server.ts`) — HTTP + SSE + Streamable HTTP MCP server (`/mcp`)
- **LLM Engine:** `agy` CLI lokal (`stream-json`, `--conversation`, daftar model dinamis dari `agy models`) dengan plugin workspace-local (`.runtime/agy-workspace/.agents/plugins/learnharness/`) tanpa menyentuh konfigurasi global `agy`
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

