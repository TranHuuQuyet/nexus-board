<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/assets/banner-light.svg" />
    <img src="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/assets/banner-light.svg" alt="Nexus Board — Living Architecture Radar for AI Agents" width="560" />
  </picture>
</p>

**The local-first Living Architecture Radar & 2-Way Control Plane for AI Coding Agents.**

Watch **Claude Code**, **Cursor**, and **Antigravity** execute multi-step work on a live Mermaid architecture map — and steer them back with **Point-and-Comment** reviews from your IDE split-view.

<p>
  <a href="https://www.npmjs.com/package/nexus-board"><img src="https://img.shields.io/npm/v/nexus-board?style=flat-square&color=111827&label=npm" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/nexus-board"><img src="https://img.shields.io/npm/dm/nexus-board?style=flat-square&color=2563eb&label=downloads" alt="npm downloads" /></a>
  <a href="https://github.com/TranHuuQuyet/nexus-board/actions/workflows/ci.yml"><img src="https://github.com/TranHuuQuyet/nexus-board/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.5.0-339933?style=flat-square" alt="Node.js >= 22.5.0" /></a>
  <a href="https://github.com/TranHuuQuyet/nexus-board/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#quick-start">Quick Start</a> &nbsp;&middot;&nbsp;
  <a href="#why-nexus-board">Why Nexus Board?</a> &nbsp;&middot;&nbsp;
  <a href="#feature-tour">Feature Tour</a> &nbsp;&middot;&nbsp;
  <a href="#ide--agent-setup">IDE Setup</a> &nbsp;&middot;&nbsp;
  <a href="#mcp-tools">MCP Tools</a> &nbsp;&middot;&nbsp;
  <a href="#cli-reference">CLI</a> &nbsp;&middot;&nbsp;
  <a href="#security--local-first-guarantees">Security</a>
</p>

```bash
npx nexus-board init
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/screenshots/radar-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/screenshots/radar-light.png" />
  <img src="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/screenshots/radar-dark.png" alt="Nexus Board — Live Architecture Radar & Milestone Gate Review" width="100%" />
</picture>

<sub>Automatically adapts to GitHub's Light &amp; Dark themes — just like the built-in Lucian Dual-Theme Dashboard.</sub>

</div>

---

## Why Nexus Board?

Orchestrating AI coding agents across multi-step features quickly turns into terminal scroll fatigue: plans drift from code, Markdown TODO lists go stale, and steering an agent mid-flight means interrupting its loop with wall-of-text prompts.

Most developer dashboards fail long-term adoption because they burn thousands of context tokens, require native C++ builds, or force a separate cloud SaaS tool into your workflow. **Nexus Board is engineered to stay invisible until you need it:**

| Capability | Static `TODO.md` | Cloud / SaaS AI Boards | **Nexus Board** |
| :--- | :---: | :---: | :---: |
| **Token overhead on Q&A / 1–2 file fixes** | Low | High | **Zero** *(Invisible Mode)* |
| **MCP response budget** | Unbounded | 1,000–5,000 tokens | **`< 250` tokens** *(Token-Diet)* |
| **Live Architecture Map synced to tasks** | None | Manual / static | **Interactive Mermaid SVG** |
| **Human-to-Agent 2-way steering** | Copy-paste chat | Polling / webhooks | **Point-and-Comment + MCP piggyback** |
| **Setup & runtime dependencies** | None | Cloud account / DB | **`npx` + built-in `node:sqlite`** *(zero native addons)* |
| **Privacy & network boundary** | Local | External cloud | **`127.0.0.1` loopback only, zero telemetry** |

---

## Quick Start

> **Prerequisite:** Node.js `>= 22.5.0` (uses Node's built-in `node:sqlite` — no `node-gyp`, Python, or C++ compiler needed).

### 1. Preview & Initialize in Any Repository

```bash
# Preview every file change safely without writing to disk
npx nexus-board init --dry-run

# Configure Claude Code, Cursor, and Antigravity adapters (idempotent + automatic backups)
npx nexus-board init

# Or target specific IDEs only
npx nexus-board init --agents claude,cursor
```

### 2. Open Side-by-Side in Your IDE (or Browser)

```bash
# Print the 127.0.0.1 URL + IDE Simple Browser Split-View instructions (>= 420px)
npx nexus-board start --ide

# Or launch directly in your default browser
npx nexus-board start
```

> **Zero-Command Auto-Start:** You rarely need to run `start` manually. On the first MCP tool call from any connected agent, Nexus Board automatically spawns its detached background server on `127.0.0.1` and shuts it down cleanly after **30 minutes** of idle time (`0` SSE clients and `0` MCP activity).

### 3. Clean Uninstall (1 Command)

```bash
npx nexus-board clean
```

Stops any running local daemon (verified by PID), surgically strips only `nexus-board` entries from `.mcp.json`, `.cursor/mcp.json`, `.claude/settings.json`, and `.gitignore` (preserving all other MCP servers and hooks), and deletes `.agent-roadmap/`.

---

## Feature Tour

### 1. Live Architecture Radar & Dual-Theme Cockpit

Every task can link to an architecture block via `archNodeId`. As agents move tasks across `todo`, `in_progress`, `needs_review`, `blocked`, and `done`, the Mermaid system map (`<= 12` recommended nodes) lights up in real time. Click any SVG node to inspect its linked tasks, scoped Git diff (`+x/-y`), Version History, or pin architecture feedback directly.

<details>
<summary><strong>Preview Light Mode Theme</strong> (click to expand)</summary>
<br />
<img src="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/screenshots/radar-light.png" alt="Nexus Board — Light Mode Architecture Radar" width="100%" />
</details>

### 2. 4-Column Kanban & Phase Progress Board

Switch seamlessly between **Phase List (% completion)** and **4-Column Kanban** (`Todo` | `In Progress` | `Review / Blocked` | `Done`) with drag-and-drop, keyboard priority reordering, retry/stuck badges, scoped Git diff summaries, and live **Code Drift** alerts when files change outside active agent tasks.

<img src="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/screenshots/kanban-dark.png" alt="Nexus Board — 4-Column Kanban Roadmap Board" width="100%" />

### 3. Point-and-Comment Milestone Approval Gates

Before an agent executes a major architectural change or merges a milestone, it calls `request_milestone_approval`. Click directly on numbered plan lines (`L1..Ln`) or architecture nodes (`node:<id>`) to attach surgical feedback pins — then click **Request Changes** or **Approve Milestone**.

<img src="https://raw.githubusercontent.com/TranHuuQuyet/nexus-board/main/docs/screenshots/approval-review.png" alt="Nexus Board — Point-and-Comment Milestone Approval Gate" width="100%" />

- **Smart Hybrid Wait:** Waits up to `45s` for instant human review only when a Dashboard tab is actively connected (`activeSseClients > 0`); otherwise returns `pending` immediately with the Dashboard URL so agents never stall blindly.
- **2-Way Piggybacking:** Every task edit, reorder, creation, or review decision made on the Web UI is queued into `user_events` and automatically piggybacked into the agent's next MCP response.

---

## IDE & Agent Setup

Nexus Board ships first-class adapters for all three major AI coding environments. Every rule/skill file is strictly kept under **35 lines** so it stays lightweight in your agent's system prompt.

| IDE / Agent | Flag | Configured Files | Special Integration |
| :--- | :--- | :--- | :--- |
| **Claude Code** | `claude` | `.mcp.json`, `.claude/skills/nexus-board/SKILL.md`, `.claude/settings.json` | Registers a non-blocking `Stop` hook (`hook-stop`) for instant `idle` sync |
| **Cursor** | `cursor` | `.cursor/mcp.json`, `.cursor/rules/nexus-board.mdc` | Always-applied concise `.mdc` rule with Invisible Mode thresholds |
| **Antigravity** | `antigravity` | `.mcp.json`, `.agents/skills/nexus-board/SKILL.md` | Native workspace skill discovery + shared `.mcp.json` |

<details>
<summary><strong>What files does <code>npx nexus-board init</code> create in my repository?</strong></summary>

- `.agent-roadmap/state.db` *(auto-gitignored)* — Local SQLite WAL runtime database
- `.agent-roadmap/server.json` & `server.lock` *(auto-gitignored)* — Ephemeral daemon port & lock metadata
- `.agent-roadmap/snapshot.json` *(Git-safe)* — Atomic JSON sync source so teammates share roadmap state cleanly
- `.agent-roadmap/ROADMAP.md` & `ARCHITECTURE.md` — Read-only human-readable snapshots auto-synced on mutations
- Selected IDE MCP configs & `< 35`-line protocol skills (with automatic `.bak` backups before modifying existing configs)

</details>

---

## MCP Tools

The stdio MCP server boots in **`< 50ms`** (lazy handshake — SQLite and the Web Daemon only spin up on the first real tool call) and exposes **5 Token-Diet tools**:

| Tool | Purpose |
| :--- | :--- |
| `roadmap_get(taskId?)` | Returns a compact `< 250`-token overview (active/next tasks, Dashboard URL, pending reviews) — or full task logs, approval history, and scoped Git summary when `taskId` is provided. |
| `roadmap_upsert(projectName?, phases[])` | Idempotently creates or updates phases & tasks by ID (with optional `archNodeId`) without overwriting existing progress or user-created Web UI tasks. |
| `task_update(taskId, status, ...)` | Updates task status & logs, records agent heartbeat and `retry_count`, captures a clean Git baseline on `in_progress`, and computes a scoped Git diff summary (`+x/-y`) on `done`. |
| `request_milestone_approval(...)` | Triggers a Smart Hybrid human-in-the-loop review gate with optional plan text and versioned Mermaid architecture diagram. |
| `architecture_update(title, mermaidCode, ...)` | Saves a versioned Mermaid diagram (`<= 12` recommended nodes), warns if active `archNodeId` links were dropped, and refreshes `ARCHITECTURE.md`. |

<details>
<summary><strong>Example: Compact Token-Diet Response &amp; 2-Way <code>userUpdates</code> Piggybacking</strong></summary>

```text
Project: Acme Cloud Billing v2 | Progress: 3/8 done (38%)
Dashboard: http://127.0.0.1:4321
Active: [t-metering-queue] Stream usage events (in_progress, #Queue)
Needs Review: [t-webhook-hmac] Stripe webhook verification (pending approval app-webhook-design)
Next: [t-metrics-otel] Export OpenTelemetry spans (todo, #Metrics)

Pending User Updates (from Web UI):
- [approval_resolved] app-webhook-design REJECTED: [L4] Include idempotency key in queue payload
- [task_created] Added user task [t-e2e-replay]: Add deterministic webhook replay suite
```

</details>

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `nexus-board init [--agents ...] [--dry-run] [--dir <path>]` | Initialize `.agent-roadmap/` and configure IDE adapters (`claude,cursor,antigravity`). |
| `nexus-board start [--port <port>] [--ide] [--no-open] [--dir <path>]` | Start or reuse the `127.0.0.1` Web Dashboard (`--ide` prints Split-View instructions). |
| `nexus-board clean [--dir <path>]` | Stop local daemon, surgically restore IDE configs, and remove `.agent-roadmap/`. |
| `nexus-board mcp [--dir <path>]` | Run the Lazy-Handshake `stdio` MCP server (invoked automatically by your IDE). |
| `nexus-board serve [--port <port>] [--idle-minutes <min>] [--dir <path>]` | Run the local HTTP/SSE Web Server in the foreground. |
| `nexus-board hook-stop [--dir <path>] [--agent-id <id>]` | Non-blocking Claude Code `Stop` hook to mark the active agent `idle` immediately. |

---

## How It Works

```mermaid
flowchart LR
  IDE["Claude Code / Cursor / Antigravity"] -->|"MCP stdio (< 50ms)"| MCP["Nexus MCP Server"]
  MCP -->|"WAL + snapshot.json"| DB[("node:sqlite")]
  MCP -->|"Auto-spawn & notify"| HTTP["Local HTTP/SSE (127.0.0.1)"]
  HTTP -->|"PRAGMA data_version + SSE"| UI["Lucian Dual-Theme Dashboard"]
  UI -->|"2-Way REST + Point-and-Comment"| HTTP
  CLI["npx nexus-board"] -->|"init / start / clean"| IDE
```

- **Zero-Lock Multi-Process Concurrency:** Multiple AI agents and the Web Server share `.agent-roadmap/state.db` concurrently in SQLite `WAL` mode (`busy_timeout = 5000`), backed by serialized atomic writes to `snapshot.json`.
- **Dual-Path Live Sync:** MCP mutations push instantly over `/api/internal/notify` to connected SSE clients, while a lightweight `PRAGMA data_version` fallback detects any out-of-band SQLite write automatically.
- **Safe Render Fallback:** If an agent emits malformed Mermaid syntax, the Architecture Radar degrades cleanly to raw source + error callout without crashing the dashboard.

---

## Security & Local-First Guarantees

Nexus Board is designed for strict corporate and local-only engineering environments:

- **Loopback-Only Binding:** Strictly binds to `127.0.0.1` (never `0.0.0.0` or LAN interfaces).
- **HTTP Hardening:** Rejects DNS-rebinding `Host` headers (`403`), cross-origin mutating `Origin` requests (`403`), payloads over `256 KB` (`413`), and static path traversal / symlink escapes (`403`).
- **Strict Diagram Rendering:** Renders all Mermaid graphs with `securityLevel: 'strict'` (no arbitrary HTML/script injection).
- **Zero Telemetry & Zero Outbound Network:** No analytics, no crash reporting, no external API calls, and no cloud accounts.
- **Zero Native Addons:** Uses Node.js `>= 22.5` built-in `node:sqlite` — nothing compiles on install.

---

## Development & Contributing

Contributions, bug reports, and IDE adapter improvements are welcome!

```bash
# 1. Clone and install
git clone https://github.com/TranHuuQuyet/nexus-board.git
cd nexus-board
npm install

# 2. Type-check both Node/CLI and React Web Dashboard (strict: true, zero any)
npm run typecheck

# 3. Build production React bundle (dist/public/) and Node CLI binary (dist/cli.js)
npm run build

# 4. Run the full unit, concurrency, integration & CLI E2E test suite
npm test
```

### Repository Structure

```text
nexus-board/
├── src/
│   ├── db/         # node:sqlite WAL engine, Zod schemas, atomic snapshot & Markdown sync
│   ├── mcp/        # Lazy-handshake stdio MCP server, safe Git diff engine, daemon bridge
│   ├── server/     # 127.0.0.1 HTTP/SSE server, 2-way REST API, Code Drift detector
│   └── cli/        # commander CLI, detached daemon manager, Claude/Cursor/Antigravity adapters
├── web/            # React + Vite + Tailwind CSS v4 + Mermaid v13 Lucian Dual-Theme UI
├── tests/          # Deterministic unit, 4-process WAL concurrency, integration & binary E2E tests
└── docs/           # Visual assets and documentation
```

See [CHANGELOG.md](CHANGELOG.md) for release history and open an [Issue](https://github.com/TranHuuQuyet/nexus-board/issues) to report bugs or propose features.

---

## Credits & License

- Released under the [MIT License](LICENSE) &copy; 2026 Tran Huu Quyet.
- Interactive dashboard UI components (`#008`, `#039`, `#072`, `#090`, `#219`, `#255`, `#440`, `#455`) and `--ux-*` dual-theme design tokens are ported from [Lucian UX/UI Prompt](https://lucianlabs.dev/uxui-prompt/) (`MIT License © 2026 Seokwoooo`).
