# AGENTS.md

## Cursor Cloud specific instructions

### Project overview

Electron-based desktop chat app (GTS Cowork) with a separate Express backend. See `CLAUDE.md` for full architecture, commands, and file structure.

### Services

| Service           | Command                                       | Port | Notes                                                 |
| ----------------- | --------------------------------------------- | ---- | ----------------------------------------------------- |
| Backend (Express) | `cd server && npm start`                      | 3001 | Must start before Electron. Health: `GET /api/health` |
| Electron App      | `npm start` (or `npm run dev` for hot-reload) | —    | Connects to backend at `localhost:3001`               |
| Both together     | `npm run dev`                                 | 3001 | Uses `concurrently` to launch server + Electron       |

### Key commands

All standard commands are documented in `CLAUDE.md`. Quick reference:

- **Lint**: `npm run lint` (ESLint 8, has 3 pre-existing indent errors in `skills/document-skills/pptx/scripts/html2pptx.js`)
- **Unit tests**: `npm run test:unit` (Vitest, 631 tests across 16 files)
- **All tests**: `npm test` (Vitest run)
- **Quick verify**: `npm run verify:quick` (lint + unit — will exit 1 due to pre-existing lint errors)
- **Standard verify**: `npm run verify` (lint + format + unit + API tests)
- **E2E tests**: `npm run test:e2e` (Playwright, requires running app)

### Environment variables

Copy `.env.example` to `.env`. Required keys:

- `ANTHROPIC_API_KEY` — needed for AI chat functionality
- `COMPOSIO_API_KEY` — optional, for extended tool integrations

### Gotchas

- **npm optional deps (rollup)**: If you see `Cannot find module @rollup/rollup-linux-x64-gnu`, delete `node_modules` and `package-lock.json`, then `npm install` again. This is a known npm bug with optional native bindings.
- **better-sqlite3**: The server depends on this native addon. Build tools (`python3`, `make`, `g++`) must be available.
- **Electron on headless VM**: Dbus errors in logs (`Failed to connect to the bus`) are harmless and expected when running without a full desktop environment. The app still renders correctly on Xvfb.
- **Pre-commit hook**: Uses `husky` + `lint-staged` to run ESLint + Prettier on staged files.
- **ES Modules in server**: `server/package.json` has `"type": "module"` — use `import`/`export` syntax there.
