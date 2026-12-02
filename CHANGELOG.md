# Changelog

All notable changes to `@viaalink/ttyd-client` are documented in this file.

## [0.1.0] - 2026-12-02

### Added
- Rebuilt package in TypeScript with dual ESM + CJS output (`tsup`) and full `.d.ts` types as `@viaalink/ttyd-client`.
- Real `ttyd` binary wire protocol helpers matching `src/server.h`:
  - Client → server: `INPUT` (`'0'`), `RESIZE_TERMINAL` (`'1'`), `PAUSE` (`'2'`), `RESUME` (`'3'`), `JSON_DATA` (`'{'`).
  - Server → client: `OUTPUT` (`'0'`), `SET_WINDOW_TITLE` (`'1'`), `SET_PREFERENCES` (`'2'`).
- Persistent `TtydSession` (`TtydClient`) API: `connect()`, `write()`, `press()`, `resize()`, `pause()`, `resume()`, `waitForText()`, `execute()`, `getBuffer()`, `clearBuffer()`, `close()`.
- One-shot `execViaTtyd()` (and backwards-compatible `exexViaTTYD()` alias) with Basic Auth, `--url-arg`, custom `--base-path`, and `rejectUnauthorized` support.
- Integration test suite verified against static `viaalink/ttyd-builds` `ttyd` binaries.
- Legacy re-export shim in `legacy-package/` for `asd-ttyd-client@0.0.3`.

### Fixed
- Stopped logging auth tokens and credentials to `console.log`.
- Auto-detect `http`/`ws` vs `https`/`wss` from server URL instead of hardcoding `wss://`.
- Properly URL-encode `--url-arg` (`arg=`) query values.
- Removed stray `'ping'` WebSocket frame sent after init JSON.
