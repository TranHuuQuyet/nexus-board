# Changelog

All notable changes to **Nexus Board** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-31

### Added
- **Zero-Restart CLI Tool Bridge (`nexus-board call <tool> [json] [--stdin]`):** Allows any AI agent (Antigravity, Cursor, Claude Code) to invoke all 5 Nexus Board tools immediately after `npx nexus-board init` without restarting the IDE or waiting for MCP connection, complete with `256 KB` bounded `--stdin` support for multiline Mermaid diagrams, detached Web Daemon auto-start, and `userUpdates` piggybacking.
- **Multi-OS CI Matrix:** GitHub Actions CI now runs `typecheck`, `build`, `test`, and `npm pack --dry-run` across **Ubuntu, macOS, and Windows** (Node 22).

### Changed
- Updated generated IDE skills/rules (`Claude Code`, `Cursor`, `Antigravity` — still `< 35` lines) and Web Dashboard Cold-Start / Wakeup prompts to include the `npx nexus-board call` fallback.
- `MCP_SERVER_VERSION` and `nexus-board --version` now resolve dynamically from `package.json`.
- Combined Web UI task mutations + `user_events` writes and `createApprovalWithArchitecture` (`architecture_versions` + `approvals`) into single atomic SQLite transactions.

### Security & Fixes
- Enforced `lstatSync` + `realpathSync` symlink containment checks across all `init` and `clean` target paths, `.agent-roadmap/*` internals, and backup paths.
- Switched Git baseline/diff engine to `lstatSync` + `readlinkSync` and added a `5 MiB` cap (`MAX_GIT_HASH_BYTES`) to prevent unbounded memory reads on large dirty/untracked files.
- Stabilized the HTTP `413` oversized-payload test on Windows (`TCP RST` avoidance).

## [0.1.1] - 2026-12-30

### Added
- Official **Nexus Board (`nexB`)** vector brand assets (`docs/assets/logo.svg`, `banner-dark.svg`, `banner-light.svg`) and Retina Light/Dark dashboard screenshots in `README.md`.

### Changed
- Upgraded `README.md` with live npm/CI badges, comparison table, theme-aware `<picture>` hero banner, and interactive feature tour.
- Replaced the temporary `N` square badge and browser favicon in the Web Dashboard (`web/`) with the official transparent `nexB` SVG logo seamlessly blended into both Light and Dark headers.

### Fixed
- Added explicit SVG dimensions and relative paths for GitHub banner rendering.
- Eliminated flaky `EPIPE` and transient `notifyWebServer` timeout failures under parallel test execution.

## [0.1.0] - 2026-12-30

### Added
- **Local-First SQLite WAL Storage (`src/db/`):** Zero-native-addon persistence via Node.js `>= 22.5` built-in `node:sqlite`, atomic Git-safe `snapshot.json` sync, and auto-generated read-only `ROADMAP.md` & `ARCHITECTURE.md`.
- **Lazy-Handshake MCP Server (`src/mcp/`):** `< 50ms` stdio startup with 5 Token-Diet tools (`roadmap_get`, `roadmap_upsert`, `task_update`, `request_milestone_approval`, `architecture_update`), scoped Git baseline diff summaries, Smart Hybrid approval wait, and automatic `userUpdates` piggybacking.
- **127.0.0.1 HTTP/SSE Control Plane (`src/server/`):** Loopback-only local server with instant SSE push + `PRAGMA data_version` fallback, 2-way task/approval/settings REST API, Code Drift detector, DNS-rebinding/CSRF/path-traversal guards, and 30-minute idle auto-shutdown.
- **Lucian Dual-Theme Web Dashboard (`web/`):** IDE Split-View (`>= 420px`) & browser cockpit featuring Live Architecture Radar (interactive Mermaid v13 SVG with Safe Render Fallback and Version History), Phase List & 4-Column Kanban with drag-and-drop, Point-and-Comment line/node approval review, Cold-Start Setup, and Honest Wakeup Bar.
- **CLI & IDE Adapters (`src/cli/`):** `npx nexus-board` CLI (`init`, `start`, `clean`, `mcp`, `serve`, `hook-stop`) with `--dry-run`, idempotent backups, detached Web Daemon management, and surgical uninstall for Claude Code, Cursor, and Antigravity.
