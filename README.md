# @viaalink/ttyd-client

Headless Node.js TypeScript client for [`ttyd`](https://github.com/tsl0922/ttyd) (and [`viaalink/ttyd-builds`](https://github.com/viaalink/ttyd-builds)) using the real `ttyd` WebSocket binary protocol.

> Replaces the deprecated `asd-ttyd-client` package.

## Install

```bash
npm install @viaalink/ttyd-client
```

## Quick Start

### Interactive Session API

```ts
import { TtydSession } from '@viaalink/ttyd-client';

const session = new TtydSession({
  url: 'http://127.0.0.1:7681',
  basePath: '/asde/terminal',
  auth: { username: 'via', password: 'secret' },
  columns: 120,
  rows: 40,
});

await session.connect();
const uname = await session.execute('uname -a');
console.log(uname);

session.resize(132, 42);
session.write('echo hello');
session.press('Enter');
await session.waitForText('hello');

await session.close();
```

### One-Shot Execution (`--url-arg`)

```ts
import { execViaTtyd } from '@viaalink/ttyd-client';

const output = await execViaTtyd({
  url: 'http://127.0.0.1:7681',
  args: ['--target=web'],
  executionTimeout: 400,
});
```

## Protocol Codes (`ttyd` `src/server.h`)

- **Client → Server:** `INPUT '0'`, `RESIZE_TERMINAL '1'`, `PAUSE '2'`, `RESUME '3'`, `JSON_DATA '{'`
- **Server → Client:** `OUTPUT '0'`, `SET_WINDOW_TITLE '1'`, `SET_PREFERENCES '2'`
- **Handshake:** `GET <base>/token` → WebSocket `<base>/ws` with subprotocol `tty` → send `{"AuthToken": token, "columns": cols, "rows": rows}`.

## License

MIT © Viaalink
