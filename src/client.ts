import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import WebSocket, { type RawData } from 'ws';
import {
  decodeServerFrame,
  encodeInitFrame,
  encodeInputFrame,
  encodeKey,
  encodePauseFrame,
  encodeResizeFrame,
  encodeResumeFrame,
  stripAnsi,
  type ServerMessage,
} from './protocol.js';

export interface TtydCredentials {
  username: string;
  password: string;
}

export interface TtydSessionOptions {
  /**
   * Full HTTP(S) or WS(S) URL of the ttyd server (e.g. "http://127.0.0.1:7681"
   * or "https://term.example.com/asde/terminal"). Alternatively supply `server`.
   */
  url?: string;
  /**
   * Legacy host[:port] (without scheme) — defaults to https/wss unless
   * `url` specifies `http://` or `ws://`.
   */
  server?: string;
  /** Optional base path (e.g. "/asde/terminal"). Combined cleanly with `url`. */
  basePath?: string;
  /** Alias for `basePath` (legacy compatibility). */
  path?: string;
  /** Basic auth credentials (username + password). */
  auth?: TtydCredentials;
  /** Legacy username shorthand. */
  username?: string;
  /** Legacy password shorthand. */
  password?: string;
  /** Arguments passed via `?arg=...` when server runs with `--url-arg` (`-a`). */
  args?: string[];
  /** Initial terminal columns (default: 80). */
  columns?: number;
  /** Initial terminal rows (default: 24). */
  rows?: number;
  /** Verify TLS certificates (default: true). */
  rejectUnauthorized?: boolean;
  /** Connection/handshake timeout in ms (default: 10000). */
  connectTimeoutMs?: number;
  /** Optional extra headers for HTTP token fetch & WebSocket handshake. */
  headers?: Record<string, string>;
}

export interface ResolvedEndpoints {
  tokenUrl: URL;
  wsUrl: URL;
}

export interface ExecuteOptions {
  timeoutMs?: number;
  stripAnsi?: boolean;
}

export interface WaitForTextOptions {
  timeoutMs?: number;
  stripAnsi?: boolean;
  fromIndex?: number;
}

export function buildBasicAuthHeader(creds?: TtydCredentials): string | undefined {
  if (!creds) return undefined;
  return `Basic ${Buffer.from(`${creds.username}:${creds.password}`, 'utf8').toString('base64')}`;
}

export function resolveEndpoints(opts: {
  url?: string;
  server?: string;
  basePath?: string;
  path?: string;
  args?: string[];
}): ResolvedEndpoints {
  const rawInput = opts.url ?? opts.server;
  if (!rawInput) {
    throw new Error('TtydSessionOptions requires either `url` or `server`.');
  }

  let baseUrl: URL;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawInput)) {
    baseUrl = new URL(rawInput);
  } else {
    baseUrl = new URL(`https://${rawInput}`);
  }

  const isSecure = baseUrl.protocol === 'https:' || baseUrl.protocol === 'wss:';
  const httpProtocol = isSecure ? 'https:' : 'http:';
  const wsProtocol = isSecure ? 'wss:' : 'ws:';

  // Normalize base path: strip trailing slashes and accidental /ws or /token suffix
  let combinedPath = baseUrl.pathname.replace(/\/+$/, '');
  const extraPath = (opts.basePath ?? opts.path ?? '').trim();
  if (extraPath) {
    const cleanExtra = extraPath.replace(/^\/+/, '').replace(/\/+$/, '');
    if (cleanExtra) {
      combinedPath = `${combinedPath}/${cleanExtra}`;
    }
  }
  combinedPath = combinedPath.replace(/\/(ws|token)$/, '');

  const tokenUrl = new URL(`${httpProtocol}//${baseUrl.host}${combinedPath}/token`);
  const wsUrl = new URL(`${wsProtocol}//${baseUrl.host}${combinedPath}/ws`);

  // Preserve any existing query parameters from `url`, then append URL-encoded `arg=`
  baseUrl.searchParams.forEach((value, key) => {
    wsUrl.searchParams.append(key, value);
  });
  if (opts.args && opts.args.length > 0) {
    for (const arg of opts.args) {
      wsUrl.searchParams.append('arg', arg);
    }
  }

  return { tokenUrl, wsUrl };
}

export async function fetchTtydToken(
  tokenUrl: URL,
  options: {
    authHeader?: string;
    rejectUnauthorized?: boolean;
    timeoutMs?: number;
    headers?: Record<string, string>;
  } = {}
): Promise<string> {
  const { authHeader, rejectUnauthorized = true, timeoutMs = 10_000, headers = {} } = options;
  const reqHeaders: Record<string, string> = { ...headers };
  if (authHeader) {
    reqHeaders.Authorization = authHeader;
  }

  const isHttps = tokenUrl.protocol === 'https:';
  const mod = isHttps ? https : http;

  return new Promise<string>((resolve, reject) => {
    const req = mod.request(
      tokenUrl,
      {
        method: 'GET',
        headers: reqHeaders,
        ...(isHttps ? { rejectUnauthorized } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const body = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            reject(new Error(`Token request failed with HTTP ${status}`));
            return;
          }
          try {
            const parsed = JSON.parse(body) as { token?: unknown };
            resolve(typeof parsed.token === 'string' ? parsed.token : '');
          } catch (err) {
            reject(
              new Error(
                `Failed to parse /token response: ${err instanceof Error ? err.message : String(err)}`
              )
            );
          }
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Token request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Persistent headless WebSocket session against a ttyd server.
 */
export class TtydSession extends EventEmitter {
  private readonly options: TtydSessionOptions;
  private readonly creds?: TtydCredentials;
  private readonly endpoints: ResolvedEndpoints;
  private ws: WebSocket | null = null;
  private buffer = '';
  private title = '';
  private preferences: Record<string, unknown> = {};
  private connected = false;
  private closed = false;

  constructor(options: TtydSessionOptions) {
    super();
    this.options = options;
    this.creds =
      options.auth ??
      (options.username !== undefined && options.password !== undefined
        ? { username: options.username, password: options.password }
        : undefined);
    this.endpoints = resolveEndpoints(options);
  }

  get isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  get windowTitle(): string {
    return this.title;
  }

  get serverPreferences(): Record<string, unknown> {
    return this.preferences;
  }

  getBuffer(opts: { stripAnsi?: boolean } = {}): string {
    return opts.stripAnsi ? stripAnsi(this.buffer) : this.buffer;
  }

  clearBuffer(): void {
    this.buffer = '';
  }

  async connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }

    const authHeader = buildBasicAuthHeader(this.creds);
    const rejectUnauthorized = this.options.rejectUnauthorized ?? true;
    const timeoutMs = this.options.connectTimeoutMs ?? 10_000;

    const token = await fetchTtydToken(this.endpoints.tokenUrl, {
      authHeader,
      rejectUnauthorized,
      timeoutMs,
      headers: this.options.headers,
    });

    const wsHeaders: Record<string, string> = { ...(this.options.headers ?? {}) };
    if (authHeader) {
      wsHeaders.Authorization = authHeader;
    }

    const isWss = this.endpoints.wsUrl.protocol === 'wss:';

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          reject(new Error(`WebSocket connection timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      const ws = new WebSocket(this.endpoints.wsUrl.toString(), ['tty'], {
        headers: wsHeaders,
        ...(isWss ? { rejectUnauthorized } : {}),
      });
      this.ws = ws;
      this.closed = false;

      ws.once('open', () => {
        const initFrame = encodeInitFrame({
          AuthToken: token,
          columns: this.options.columns ?? 80,
          rows: this.options.rows ?? 24,
        });
        ws.send(initFrame, (err) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          if (err) {
            reject(err);
            return;
          }
          this.connected = true;
          this.emit('open');
          resolve();
        });
      });

      ws.on('message', (raw: RawData) => {
        const msg: ServerMessage = decodeServerFrame(rawDataToBuffer(raw));
        switch (msg.type) {
          case 'output':
            this.buffer += msg.text;
            this.emit('output', msg.text, msg.data);
            break;
          case 'title':
            this.title = msg.title;
            this.emit('title', msg.title);
            break;
          case 'preferences':
            this.preferences = msg.preferences;
            this.emit('preferences', msg.preferences);
            break;
          default:
            this.emit('unknown', msg);
            break;
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
          return;
        }
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
      });

      ws.on('close', (code, reasonBuf) => {
        clearTimeout(timer);
        this.connected = false;
        this.closed = true;
        const reason = reasonBuf.toString('utf8');
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed before opening (code=${code}, reason=${reason})`));
          return;
        }
        this.emit('close', code, reason);
      });
    });
  }

  private assertOpen(): WebSocket {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('TtydSession is not connected');
    }
    return this.ws;
  }

  write(input: string | Uint8Array): void {
    const ws = this.assertOpen();
    ws.send(encodeInputFrame(input));
  }

  press(key: string): void {
    this.write(encodeKey(key));
  }

  resize(columns: number, rows: number): void {
    const ws = this.assertOpen();
    ws.send(encodeResizeFrame(columns, rows));
  }

  pause(): void {
    const ws = this.assertOpen();
    ws.send(encodePauseFrame());
  }

  resume(): void {
    const ws = this.assertOpen();
    ws.send(encodeResumeFrame());
  }

  async waitForText(
    pattern: string | RegExp,
    timeoutOrOpts: number | WaitForTextOptions = 10_000
  ): Promise<string> {
    const opts: WaitForTextOptions =
      typeof timeoutOrOpts === 'number' ? { timeoutMs: timeoutOrOpts } : timeoutOrOpts;
    const timeoutMs = opts.timeoutMs ?? 10_000;
    const doStrip = opts.stripAnsi ?? true;
    const fromIndex = opts.fromIndex ?? 0;

    const check = (): string | null => {
      const slice = this.buffer.slice(fromIndex);
      const haystack = doStrip ? stripAnsi(slice) : slice;
      const matched =
        typeof pattern === 'string' ? haystack.includes(pattern) : pattern.test(haystack);
      return matched ? haystack : null;
    };

    const immediate = check();
    if (immediate !== null) return immediate;

    return new Promise<string>((resolve, reject) => {
      const onOutput = () => {
        const hit = check();
        if (hit !== null) {
          cleanup();
          resolve(hit);
        }
      };

      const onClose = (code: number) => {
        const hit = check();
        cleanup();
        if (hit !== null) {
          resolve(hit);
        } else {
          reject(
            new Error(
              `WebSocket closed (code=${code}) before matching ${String(pattern)}. Buffer tail: ${JSON.stringify(stripAnsi(this.buffer.slice(fromIndex)).slice(-200))}`
            )
          );
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for ${String(pattern)}. Buffer tail: ${JSON.stringify(stripAnsi(this.buffer.slice(fromIndex)).slice(-200))}`
          )
        );
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        this.off('output', onOutput);
        this.off('close', onClose);
      };

      this.on('output', onOutput);
      this.once('close', onClose);
    });
  }

  /**
   * Run a shell command on the live PTY using dynamic begin/end markers and
   * return the captured command output cleanly.
   */
  async execute(command: string, opts: ExecuteOptions = {}): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    const doStrip = opts.stripAnsi ?? true;
    const nonce = crypto.randomBytes(6).toString('hex');
    const beginToken = `__VIA_BEGIN_${nonce}__`;
    const endToken = `__VIA_END_${nonce}__`;

    const startOffset = this.buffer.length;
    // Use printf '%s' split across format args so the echoed command line does
    // not prematurely match the begin/end tokens.
    this.write(
      `printf '__VIA_BEGIN_%s__\\n' '${nonce}'; ${command}; printf '\\n__VIA_END_%s__\\n' '${nonce}'\r`
    );

    const captured = await this.waitForText(endToken, {
      timeoutMs,
      stripAnsi: doStrip,
      fromIndex: startOffset,
    });

    const beginIdx = captured.indexOf(beginToken);
    const endIdx = captured.indexOf(endToken, beginIdx === -1 ? 0 : beginIdx + beginToken.length);
    if (beginIdx === -1 || endIdx === -1) {
      return captured;
    }

    return captured
      .slice(beginIdx + beginToken.length, endIdx)
      .replace(/^\r?\n/, '')
      .replace(/\r?\n$/, '')
      .replace(/\r\n/g, '\n');
  }

  async close(): Promise<void> {
    const ws = this.ws;
    if (!ws || this.closed || ws.readyState === WebSocket.CLOSED) {
      this.connected = false;
      this.closed = true;
      return;
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        resolve();
      }, 2000);

      ws.once('close', () => {
        clearTimeout(timer);
        resolve();
      });

      try {
        ws.close(1000);
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });

    this.connected = false;
    this.closed = true;
  }
}

export interface ExecViaTtydOptions {
  /** Full URL (e.g. "http://127.0.0.1:7681") or host[:port]. */
  url?: string;
  server?: string;
  path?: string;
  basePath?: string;
  username?: string;
  password?: string;
  auth?: TtydCredentials;
  /** Passed via `?arg=<encoded>` when ttyd runs with `--url-arg`. */
  command?: string;
  args?: string[];
  columns?: number;
  rows?: number;
  rejectUnauthorized?: boolean;
  /** Idle ms after last output before closing (default: 400). */
  executionTimeout?: number;
  /** Overall hard timeout in ms (default: 30000). */
  maxDurationMs?: number;
  onOutput?: (data: string) => void;
  onError?: (error: Error) => void;
  onClose?: (code: number, reason: string) => void;
}

/**
 * One-shot helper compatible with the legacy `asd-ttyd-client` (`exexViaTTYD`) API,
 * using the real ttyd handshake, URL-encoded args, ws/wss auto-detection, and zero secret logging.
 */
export async function execViaTtyd(options: ExecViaTtydOptions): Promise<string> {
  const args = [...(options.args ?? [])];
  if (options.command !== undefined && options.command !== '') {
    args.push(options.command);
  }

  const session = new TtydSession({
    url: options.url,
    server: options.server,
    basePath: options.basePath ?? options.path,
    auth: options.auth,
    username: options.username,
    password: options.password,
    args,
    columns: options.columns,
    rows: options.rows,
    rejectUnauthorized: options.rejectUnauthorized,
  });

  const idleMs = options.executionTimeout ?? 400;
  const maxDurationMs = options.maxDurationMs ?? 30_000;
  let output = '';

  try {
    await session.connect();

    await new Promise<void>((resolve) => {
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const hardTimer = setTimeout(() => {
        void session.close().finally(resolve);
      }, maxDurationMs);

      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          void session.close().finally(resolve);
        }, idleMs);
      };

      session.on('output', (text: string) => {
        output += text;
        options.onOutput?.(text);
        resetIdle();
      });

      session.on('error', (err: Error) => {
        options.onError?.(err);
      });

      session.once('close', (code: number, reason: string) => {
        if (idleTimer) clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        options.onClose?.(code, reason);
        resolve();
      });

      resetIdle();
    });

    return output;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    options.onError?.(error);
    throw error;
  }
}

/** Legacy typo-preserved alias for `asd-ttyd-client` 0.0.2 callers. */
export const exexViaTTYD = execViaTtyd;
