# Changelog

All notable changes to `@viaalink/ttyd-client` are documented in this file.

## [0.1.0] - 2026-12-02

### Added
- First release under the new name; formerly `asd-ttyd-client` (0.0.2). Rebuilt with dual ESM + CJS output (`tsup`) and full `.d.ts` types as `@viaalink/ttyd-client`.
- Real `ttyd` binary wire protocol helpers matching `src/server.h`:
  - Client → server: `INPUT` (`'0'`), `RESIZE_TERMINAL` (`'1'`), `PAUSE` (`'2'`), `RESUME` (`'3'`), `JSON_DATA` (`'{'`).
  - Server → client: `OUTPUT` (`'0'`), `SET_WINDOW_TITLE` (`'1'`), `SET_PREFERENCES` (`'2'`).
- Persistent `TtydSession` (`TtydClient`) API: `connect()`, `write()`, `press()`, `resize()`, `pause()`, `resume()`, `waitForText()`, `execute()`, `getBuffer()`, `clearBuffer()`, `close()`.
- One-shot `execViaTtyd()` (and backwards-compatible `exexViaTTYD()` alias) with Basic Auth, `--url-arg`, custom `--base-path`, and `rejectUnauthorized` support.

### Fixed (compared with `asd-ttyd-client` 0.0.2)
- Auth tokens and credentials are no longer printed to the console.
- Plain `http`/`ws` servers work; the scheme follows the server URL instead of always using `wss://`.
- `--url-arg` values with spaces or special characters are URL-encoded.
- No stray `ping` message is sent to the terminal after connecting.
