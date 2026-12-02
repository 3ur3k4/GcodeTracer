# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Gcode Tracer: a macOS-only Electron + Vue 3 + Pinia GRBL G-code sender. Full requirements/design doc (in Japanese) lives at `docs/redesign_requirements.md` — read it for the rationale behind the architecture below before making structural changes.

## Commands

```bash
npm run dev         # vite dev server + electron
npm run build       # typecheck then vite build (renderer + electron main — no packaging)
npm run package     # build then electron-builder → release/ に dmg/zip を生成
npm run typecheck   # tsc (electron/shared) + vue-tsc (src) — no emit, run both before considering a change done
npm test            # vitest run (electron/**/*.test.ts only — see vite.config.ts `test.include`)
npx vitest run electron/grbl/parser.test.ts   # run a single test file
```

`postinstall` runs `electron-rebuild -f -w serialport` — needed because `serialport` is a native addon; if Electron's ABI/version changes, rerun `npm install` rather than hand-rebuilding.

## Architecture: single-owner modules, no cross-cutting state

The core constraint driving this codebase: **GRBL protocol knowledge and machine state live in exactly one place in the Main process**; everything else either feeds that place or reads from it. This is deliberate (see §3 of the requirements doc) to keep each module small enough that an agent can change it safely after reading only that one file. Do not break these invariants:

- **Parsing**: only `electron/grbl/parser.ts` parses raw GRBL responses (`ok`/`error:N`/`<...>` status reports/alarms/welcome). Never parse GRBL strings anywhere else, including Renderer components.
- **State**: only `electron/grbl/state.ts` (`GrblState`) holds `AppState`. Other modules read/write it only through its public methods (e.g. `setConnection`, `applyGrblEvent`, `setJobProgress`, `appendConsoleLine`) — never reach into another module's private fields.
- **Serial writes**: only `electron/grbl/scheduler.ts` (`GrblScheduler`) writes to the serial port. Jog, console, and job sends all go through `scheduler.enqueue()` — there is no direct-write path, even for one-off commands.
- **IPC boundary**: only `electron/ipc/gateway.ts` (`IpcGateway`) touches `ipcMain`/sends to the renderer. Renderer→Main messages are validated against the zod schema in `shared/ipcContract.ts` before being dispatched to handlers; Main→Renderer state is pushed on a single throttled channel (`IPC_CHANNELS.stateChanged`), never as separate per-feature events.
- **Renderer**: Vue components never parse serial data or hold their own copy of machine state. They read from the single Pinia store (populated via `useIpc().onState`) and dispatch user actions via `useIpc()` (`src/composables/useIpc.ts`), which wraps `window.api` (exposed by `electron/preload.ts`).

Each module directory under `electron/` (`serial/`, `grbl/`, `job/`, `ipc/`, `osc/`, `settings/`, `log/`) has a `README.md` stating its responsibility and invariants — read the relevant one before editing that directory.

### Module responsibilities (Main process)

- `electron/serial/transport.ts` — port list/open/close/write/read only. Knows nothing about GRBL syntax or line framing. `mockTransport.ts` is the test double (returns canned `ok`/`error:N`/status strings) used in place of real hardware.
- `electron/grbl/parser.ts` — raw bytes → structured events. Stateless except for newline-framing buffer; no cross-report memory (e.g. WCO caching belongs to `state.ts`, not here).
- `electron/grbl/state.ts` — the single `AppState` (Single Source of Truth), built from parser events.
- `electron/grbl/scheduler.ts` — Character-Counting send queue (GRBL's 127-byte RX buffer) plus immediate-bypass realtime commands (`?`, `~`, `!`, 0x18/Ctrl-X), and ACK-based status polling (never fixed-interval fire-and-forget).
- `electron/grbl/errors.ts` — `error:N`/`ALARM:N` → human-readable text, display-only.
- `electron/job/jobRunner.ts` — G-code file line-feeding, pause/resume/cancel, progress tracking. `currentLine` counts lines that received `ok`/`error` (completed), not lines sent. `pause()` doesn't stop an in-flight (awaiting-ok) line; it stops new sends and pulls unsent queued lines back via `scheduler.clearQueue()`.
- `electron/job/loadedJob.ts` — the single owner of the G-code body to run. Jobs are registered (`load-file`) and started (`start`) as separate actions; `start` carries no lines. Outlives the serial connection and job completion, so a client that never loaded the file (a pendant, a second browser) can start/resume it. The lines are never put in `AppState` — only `job.fileName`/`job.loadedLines` are pushed, and the body is fetched on demand via `getJobLines()`. `app.ts` rejects `load-file`/`clear-file` while a job is running (a swap would move the resume point).
- `electron/job/jobQueue.ts` — job queue on top of `jobRunner`/`loadedJob`: several files are queued, each run stops in `awaiting-confirm`, and `queue-confirm` starts the next one. It is a state machine only (which item, which phase): it never writes serial or OSC itself but calls functions injected by `app.ts` (`startJob` = `loadedJob.load` + `jobRunner.start`, `returnToOrigin`, `signalReset` = `oscBridge.sendReset`). A queued job always returns to work origin after completion (`gotoWorkZero`: `G90 G0 Z0` first — Z0 is pen-up on this machine — then `G0 X0 Y0` only after that `ok`), and "finished" means the origin move got `ok` **and** a later status report says `Idle` after the machine moved or once it is at origin (`ok` only means the planner accepted the line, and GRBL can still report `Idle` before the move starts). Errors (`jobRunner`'s `onHalt`), alarms, disconnects, soft reset, manual cancel and an unexpected GRBL restart put it in `stopped`, where it waits for a person; confirm there re-runs the stopped item from the top, or — if it stopped during the origin return (the job itself completed) — re-runs only the return. While the queue is `resetting`/`running`/`returning`, `app.ts` rejects manual load/start/jog. The queued lines live only in the queue; `AppState.queue` carries file names, line counts and the phase.
- `electron/ipc/gateway.ts` — see IPC boundary above.
- `electron/osc/oscBridge.ts` — subscribes to `state.ts` changes, sends WPos over OSC. Dedupes against the last-sent value; fires independently of renderer draw rate, never on a render-synced timer. Also sends the job queue's reset signal (`/gcodeTracer/reset`, no args) to the same target via `sendReset()`; what the receiver does with it is up to the receiver.
- `electron/settings/settingsStore.ts` — reads/writes the persisted settings JSON (currently `jobSettings`). Holds no state itself: `app.ts` loads it into `GrblState` at startup and saves on change. The file path is injected by the entry point (`main.ts`: `userData/settings.json`, `server.ts`: `$XDG_CONFIG_HOME/gcode-tracer/settings.json`). Settings that change Main behavior go here; renderer-only display settings stay in `localStorage` (see below).
- `electron/log/diagnosticLog.ts` — diagnostic log file for root-causing failures. Subscribes to `state.ts` (console lines, connection/job/machine-state transitions), keeps the last ~200 serial tx/rx in a ring buffer (`tapTransport` wraps writes; rx comes in as parser events via `recordRx`), and dumps that context with a machine-state snapshot on errors/alarms, unexpected GRBL restarts (welcome without a soft reset), unexpected port close, and exceptions. Handler exceptions are logged with stacks via `withErrorLogging` in `app.ts`; renderer exceptions arrive as `report-client-error` (accepted regardless of control holder). Directory injected by the entry point (`main.ts`: `app.getPath('logs')`, `server.ts`: `$XDG_STATE_HOME/gcode-tracer/logs`).
- `electron/app.ts` — composition root. Wires all the above together via dependency injection (`createApp({ win, createTransport })`); this indirection exists specifically so tests/main.ts can inject `MockTransport` instead of the real one. `electron/main.ts` only creates the `BrowserWindow` and calls `createApp`.

### Shared contract

`shared/ipcContract.ts` has zero Node/Electron dependency and is imported by all three processes (main/preload/renderer). It defines:
- `rendererToMainMessageSchema` (zod discriminated union) — every user action dispatched from the renderer.
- `appStateSchema` / `AppState` — the single pushed state shape (`connection`, `grbl`, `job`, `osc`, `jobSettings`, `queue`, `console`, `control`, `diagnostics`, `grblSettings`).
- `grblSettingsCatalog.ts` (sibling file, not the contract) — display-only dictionary for GRBL `$N` settings (name, unit, bitmask reading). The renderer looks names up here so the pushed `AppState.grblSettings` stays raw `{ id, value }`; parsing `$N=value` lines still happens only in `parser.ts`.
- `IPC_CHANNELS` — the channel names (`dispatch`, `stateChanged`, `listPorts`, `jobLines`, `diagnosticLog`) used by `preload.ts`/`gateway.ts`. `listPorts`, `jobLines` and `diagnosticLog` are `invoke`-style request/response outside the push channel: the first isn't machine state, the others are too large to broadcast at push rate. Over WS they ride the authenticated socket, so no separate HTTP download endpoint (and no access key in a URL) is needed.

When adding a new renderer→main action, add a variant to `rendererToMainMessageSchema`, a handler in `GatewayHandlers` (`electron/ipc/gateway.ts`), a wiring entry in `electron/app.ts`, and a wrapper method in `src/composables/useIpc.ts` — components should never call `window.api` directly.

## Renderer-side persistent state (display settings)

The rule "renderer never holds its own copy of machine state" applies specifically to **machine state** — anything that originates from GRBL, the serial port, or job execution. That state lives only in `electron/grbl/state.ts` and flows to the renderer as a single pushed snapshot via `IPC_CHANNELS.stateChanged`.

**Display settings** are a distinct category: values that are purely renderer-scoped, have no effect on GRBL or serial communication, and do not need to be known by the Main process. These may be persisted in `localStorage` without violating the architecture.

Criteria for a value to qualify as a display setting (all must hold):
1. It does not affect any Main-process behavior (no GRBL commands, no serial writes, no job logic).
2. It is not part of `AppState` and does not need to flow through IPC.
3. It is used only within the renderer (one or more components/composables).

**Implementation rule**: components must not read `localStorage` directly. Wrap all display settings in a dedicated composable under `src/composables/` (e.g. `useDisplayCalibration.ts`) that owns the `localStorage` key, exposes a typed reactive ref, and persists changes internally. Components import the composable — they never call `localStorage` themselves. This keeps the storage key and serialization logic in one place, and makes future migration (e.g. to an Electron settings file) a one-file change.

Current display settings stored in `localStorage`:

| Composable | Key | Description |
|---|---|---|
| `useDisplayCalibration` | `display.calibrationFactor` | Physical-size correction multiplier for the Visualizer (1.0 = CSS-standard 96 dpi) |
| `useDiagnostics` | `display.diagnosticsSeenAt` | Timestamp of the last diagnostic incident this device has seen (drives the unseen-incident dot on the settings/menu button). The incidents themselves live in `AppState.diagnostics` |

## Testing

- Vitest only runs `electron/**/*.test.ts` (see `vite.config.ts` `test.include`) — there's no renderer test suite yet.
- `parser.ts` and `scheduler.ts` have required unit tests; use `mockTransport.ts` to drive `jobRunner.ts`/`scheduler.ts` tests without real hardware.

## Design tokens

Colors/spacing/typography are CSS variables in `src/styles/tokens.css` — never hardcode raw color/spacing values in component `<style>` blocks. Light/dark mode follows `prefers-color-scheme` (macOS-only app, no manual theme toggle). Base tokens: `--color-white`/`--color-black`/`--color-accent` (`#0fd140`), plus derived `--color-surface`, `--color-text-primary/secondary`, `--color-border`, `--color-danger`, `--color-warning`. GRBL machine states map to colors: `Idle`→secondary text, `Run`→accent, `Hold`→warning, `Alarm`→danger.

## Build note

`vite.config.ts` marks `serialport`/`@serialport/bindings-cpp` as external in the main-process Rolldown build (Vite 8 uses Rolldown, hence `rolldownOptions` not `rollupOptions`) — bundling them breaks the native addon's prebuild-resolution logic and causes ABI mismatches. Don't remove this external list when touching the Electron build config.
