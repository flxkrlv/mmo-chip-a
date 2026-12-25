# AGENTS.md

`mmo-chip-a` is a browser + desktop IC reverse-engineering tool: die viewer, analog extraction, ERC/LVS, GDSII import/export, MCP server, optional ML sidecar.

## Layout

- `frontend/`, `backend/`, `shared/` — npm workspaces for the web app and shared code.
- `desktop-tauri/` — main desktop shell (Tauri 2).
- `desktop/` — legacy Electron shell; keep it working unless the task touches it.
- `ml/` — optional ML sidecar; `scripts/` — build/install tooling; `tools/` — helper tools.
- `docs/` — documentation index in `docs/README.md`.
- `archive/` — historical notes/plans/scripts, not used by builds or runtime.
- `checkpoints/model.pt` — default sidecar checkpoint; do not delete.

## Ground rules

- Do not delete, overwrite, move, or revert uncommitted/untracked files unless explicitly asked.
- Do not rewrite git history or force-push.
- Do not commit secrets, build artifacts, or generated caches (`node_modules/`, `dist*/`, `target/`, `desktop-tauri/build/`, `dist-tauri/`).
- Make focused, minimal changes; match existing naming and style.
- Do not weaken, skip, or delete tests to make a build pass.
- Keep docs and links accurate when behavior or paths change.
- Ask before destructive or irreversible operations (mass deletion, deploy, publishing).

## Build and test

- Node.js 24.x; repository uses npm workspaces.
- `npm test` — backend + frontend tests (clear `JWT_SECRET` and `MMOCHIP_TOKEN` from the shell first; they can make auth tests fail with 401).
- `npm run build` — build backend and frontend.
- `npm run version:set -- <version>` — bump version across manifests.
- Tauri shell (main desktop): see `docs/TAURI_BUILD.md`; Rust tests: `cargo test --manifest-path desktop-tauri/src-tauri/Cargo.toml`.
- Electron shell (legacy): see `docs/DESKTOP_BUILD.md`.
- ML sidecar setup: see `docs/user-guide.md` and `scripts/setup_ml*`.

## Docs

- Start at `docs/README.md`.
- User guides, build guides and MCP docs live at the top of `docs/`.
- Category guides: `docs/guides/`; designs and plans: `docs/design/`; reports: `docs/reports/`; release notes: `docs/releases/`.
- Historical material: `docs/archive/` and `archive/`.
