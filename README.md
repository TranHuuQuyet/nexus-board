# Nexus Board

**Local-first Living Architecture Radar & 2-Way Control Plane for AI Coding Agents.**

Nexus Board gives developers a real-time visual cockpit on `127.0.0.1` — built to sit side-by-side inside your IDE's **Simple Browser Split-View (`>= 420px`)** or in a standalone browser — when orchestrating one or more AI coding agents (**Claude Code**, **Cursor**, **Antigravity**).

- **Invisible for Trivial Tasks:** Zero token overhead and zero latency on Q&A or 1–2 file bug fixes. Activates only for multi-step features (`>= 3` steps), architectural changes, or multi-agent work.
- **Live Architecture Radar:** Renders a high-level Mermaid.js system map (`<= 12` nodes, `securityLevel: 'strict'`) that lights up live by task status (`done`, `in_progress`, `needs_review`, `blocked`, `Code Drift`), with Safe Render Fallback if an agent sends invalid Mermaid syntax.
- **Point-and-Comment Review & 2-Way Control:** Click directly on numbered plan lines (`L1..Ln`) or Mermaid diagram blocks to pin structured review comments, create/edit/reorder tasks on the Web, and piggyback `userUpdates` back to AI agents on their next MCP call.
- **100% Local-First & Zero Native Addons:** Powered by Node.js `>= 22.5` built-in `node:sqlite` (WAL mode), binds strictly to `127.0.0.1`, zero telemetry, zero outbound network calls, lazy MCP handshake (`< 50ms`), detached Web Daemon auto-start, and 30-minute idle auto-shutdown.

---

## Architecture Overview

```mermaid
flowchart LR
  IDE[Claude Code / Cursor / Antigravity] -->|MCP stdio < 50ms| MCP[Nexus MCP Server]
  MCP -->|WAL + snapshot.json| DB[(node:sqlite)]
  MCP -->|Auto-spawn & notify| HTTP[Local HTTP/SSE 127.0.0.1]
  HTTP -->|PRAGMA data_version + SSE| UI[Lucian Dual-Theme Dashboard]
  UI -->|2-Way REST + Point-and-Comment| HTTP
  CLI[npx nexus-board] -->|init / start / clean| IDE
```

---

## Requirements

- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` — no `node-gyp` or C++ build tools required)

---

## Quick Start

### 1. Preview & Initialize in Any Repository
```bash
# Preview every file change without writing to disk
npx nexus-board init --dry-run

# Configure Claude Code, Cursor, and Antigravity adapters (idempotent + automatic backups)
npx nexus-board init

# Or select specific IDE adapters
npx nexus-board init --agents claude,cursor
```

This creates `.agent-roadmap/` (`state.db` gitignored, `snapshot.json` Git-safe sync source, read-only `ROADMAP.md` & `ARCHITECTURE.md`) and writes concise `< 35`-line protocol rules for your selected IDEs.

### 2. Open the Dashboard (IDE Split-View or Browser)
```bash
# Print the 127.0.0.1 URL + IDE Simple Browser Split-View instructions
npx nexus-board start --ide

# Or start and open in your default browser
npx nexus-board start
```

> **Zero-Command Startup:** You do not need to run `start` manually. On the first MCP tool call from your AI agent, Nexus Board automatically spawns the background Web Server on `127.0.0.1` and shuts it down cleanly after 30 minutes of idle time (`0` SSE clients and `0` MCP activity).

### 3. Clean Uninstall (1 Command)
```bash
npx nexus-board clean
```
Stops any running local daemon (verified by PID), surgically removes only `nexus-board` entries from `.mcp.json`, `.cursor/mcp.json`, `.claude/settings.json`, and `.gitignore` (preserving all other user MCP servers/hooks), and deletes `.agent-roadmap/`.

---

## Supported IDE Adapters

| Adapter | Flag | Configured Files |
| :--- | :--- | :--- |
| **Claude Code** | `claude` | `.mcp.json`, `.claude/skills/nexus-board/SKILL.md` (`< 35` lines), `.claude/settings.json` (`Stop` hook for instant idle sync) |
| **Cursor** | `cursor` | `.cursor/mcp.json`, `.cursor/rules/nexus-board.mdc` (`< 35` lines) |
| **Antigravity** | `antigravity` | `.mcp.json`, `.agents/skills/nexus-board/SKILL.md` (`< 35` lines) |

---

## MCP Tools (Token-Diet `< 250` Tokens)

| Tool | Purpose |
| :--- | :--- |
| `roadmap_get(taskId?)` | Compact Token-Diet summary (`< 250` tokens) with active/next tasks, Dashboard URL, and pending reviews — or full task logs & Git summary when `taskId` is passed. |
| `roadmap_upsert(projectName?, phases[])` | Idempotently creates or updates phases & tasks by ID (with optional `archNodeId`) without overwriting existing progress or user-created tasks. |
| `task_update(taskId, status, ...)` | Updates status, logs notes, records implicit agent heartbeat & `retry_count`, captures Git baseline on `in_progress`, and computes scoped Git diff summaries (`+x/-y`) on `done`. |
| `request_milestone_approval(...)` | Smart Hybrid human-in-the-loop gate: waits up to `45s` only when a Dashboard tab is open (`activeSseClients > 0`); otherwise returns `pending` immediately with the Dashboard URL. |
| `architecture_update(title, mermaidCode, ...)` | Saves a versioned Mermaid architecture diagram (`<= 12` recommended nodes), warns on dropped active `archNodeId` links, and updates `ARCHITECTURE.md`. |

All 5 tools automatically piggyback pending Web UI actions (`userUpdates`) into their responses so 2-way human instructions reach active agents without polling.

---

## Dashboard Highlights

- **Dual Light & Dark Theme** with Lucian Bento Floating-Panel layout (`#219` circular reveal toggle) and automatic Mermaid dual-theme palette syncing.
- **Roadmap Board:** Switch between **Phase List (% progress)** and **4-Column Kanban** (`Todo` | `In Progress` | `Review / Blocked` | `Done`) with drag-and-drop (`#255`), keyboard priority reordering, Code Drift badges, and `TaskDrawer` history/editing.
- **Live Architecture Radar:** Click directly on any SVG module block to inspect linked tasks & Git diffs, switch Version History, Zoom/Pan, or pin review annotations.
- **Point-and-Comment Approval Review (`#455`):** Attach line-level (`L1..Ln`) and architecture-node (`node:<id>`) feedback pins before approving or requesting changes.
- **Cold-Start Setup (`#440`) & Honest Wakeup Bar (`#008`):** 1-click prompt copy for scanning existing repositories or waking idle agents.

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `nexus-board init [--agents ...] [--dry-run] [--dir <path>]` | Initialize `.agent-roadmap/` and configure IDE adapters. |
| `nexus-board start [--port <port>] [--ide] [--no-open] [--dir <path>]` | Start or reuse the `127.0.0.1` Web Dashboard. |
| `nexus-board clean [--dir <path>]` | Stop local daemon, restore IDE configs surgically, and remove `.agent-roadmap/`. |
| `nexus-board mcp [--dir <path>]` | Run the Lazy-Handshake `stdio` MCP server (auto-starts Web Daemon on first tool call). |
| `nexus-board serve [--port <port>] [--idle-minutes <min>] [--dir <path>]` | Run the local HTTP/SSE Web Server in the foreground. |
| `nexus-board hook-stop [--dir <path>] [--agent-id <id>]` | Non-blocking Claude Code `Stop` hook to mark active agent `idle` immediately. |

---

## Development

```bash
# Install dependencies
npm install

# Type-check both backend/CLI and web dashboard (strict: true, zero any)
npm run typecheck

# Build production React bundle (dist/public/) and Node CLI binary (dist/cli.js)
npm run build

# Run full unit & E2E test suite (Vitest)
npm test
```

### Repository Layout

- `src/db/` — `node:sqlite` WAL storage engine, Zod schemas, atomic `snapshot.json` / Markdown sync
- `src/mcp/` — Lazy-handshake MCP `stdio` server, safe Git baseline diff engine, daemon bridge
- `src/server/` — `127.0.0.1` HTTP/SSE server, 2-way REST API, Code Drift detector, idle auto-shutdown
- `web/` — React + Vite + Tailwind CSS + Mermaid dashboard with Lucian UX/UI dual-theme components
- `src/cli/` — `commander` CLI, detached daemon manager, IDE adapters, `tsup` bundle config
- `tests/` — Deterministic unit, concurrency, integration, and binary E2E tests

---

## Credits & License

- Licensed under the [MIT License](LICENSE).
- Interactive dashboard UI components (`#008`, `#039`, `#072`, `#090`, `#219`, `#255`, `#440`, `#455`) and `--ux-*` dual-theme design tokens are ported from [Lucian UX/UI Prompt](https://lucianlabs.dev/uxui-prompt/) (`MIT License (c) 2026 Seokwoooo`).
