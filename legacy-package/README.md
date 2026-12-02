# Moved to `@viaalink/ttyd-client`

`asd-ttyd-client` is now
[`@viaalink/ttyd-client`](https://www.npmjs.com/package/@viaalink/ttyd-client).
New releases appear only there.

## Switch

```bash
npm uninstall asd-ttyd-client
npm install @viaalink/ttyd-client
```

Your existing call keeps working under the new name:

```js
const { exexViaTTYD } = require('@viaalink/ttyd-client');
```

The new package also adds a session API (`TtydSession`) for typing input, resizing,
waiting for text and running commands in one open terminal. See its
[README](https://github.com/viaalink/ttyd-client#readme).

## Until you switch

This last version (0.0.3) contains no code of its own: it re-exports
`@viaalink/ttyd-client`, so `require('asd-ttyd-client')` still returns the
`exexViaTTYD` function.

Maintained by [Viaalink](https://viaalink.com). MIT licensed.
