# Changelog

All notable changes to **Nexus Board** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-30

### Added
- **Local-First SQLite WAL Storage (`src/db/`):** Zero-native-addon persistence via Node.js `>= 22.5` built-in `node:sqlite`, atomic Git-safe `snapshot.json` sync, and auto-generated read-only `ROADMAP.md` & `ARCHITECTURE.md`.
- **Lazy-Handshake MCP Server (`src/mcp/`):** `< 50ms` stdio startup with 5 Token-Diet tools (`roadmap_get`, `roadmap_upsert`, `task_update`, `request_milestone_approval`, `architecture_update`), scoped Git baseline diff summaries, Smart Hybrid approval wait, and automatic `userUpdates` piggybacking.
- **127.0.0.1 HTTP/SSE Control Plane (`src/server/`):** Loopback-only local server with instant SSE push + `PRAGMA data_version` fallback, 2-way task/approval/settings REST API, Code Drift detector, DNS-rebinding/CSRF/path-traversal guards, and 30-minute idle auto-shutdown.
- **Lucian Dual-Theme Web Dashboard (`web/`):** IDE Split-View (`>= 420px`) & browser cockpit featuring Live Architecture Radar (interactive Mermaid v13 SVG with Safe Render Fallback and Version History), Phase List & 4-Column Kanban with drag-and-drop, Point-and-Comment line/node approval review, Cold-Start Setup, and Honest Wakeup Bar.
- **CLI & IDE Adapters (`src/cli/`):** `npx nexus-board` CLI (`init`, `start`, `clean`, `mcp`, `serve`, `hook-stop`) with `--dry-run`, idempotent backups, detached Web Daemon management, and surgical uninstall for Claude Code, Cursor, and Antigravity.
