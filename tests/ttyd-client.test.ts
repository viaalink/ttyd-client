import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ClientCommand,
  ServerCommand,
  TtydSession,
  decodeServerFrame,
  encodeInitFrame,
  encodeInputFrame,
  encodeKey,
  encodePauseFrame,
  encodeResizeFrame,
  encodeResumeFrame,
  execViaTtyd,
  exexViaTTYD,
  resolveEndpoints,
  stripAnsi,
} from '../src/index.js';

function resolveTtydBin(): string | null {
  const candidates = [
    process.env.TTYD_BIN,
    path.resolve(process.cwd(), '../ttyd/build/ttyd'),
    '/usr/bin/ttyd',
    '/usr/local/bin/ttyd',
  ].filter(Boolean) as string[];

  for (const bin of candidates) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch {
      // continue
    }
  }
  return null;
}

const TTYD_BIN = resolveTtydBin();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('failed to allocate port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitPort(port: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => {
        s.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`ttyd did not listen on port ${port}`);
}

interface TestServer {
  port: number;
  url: string;
  proc: ChildProcess;
  stop: () => Promise<void>;
}

async function startTtyd(extraArgs: string[], command: string[]): Promise<TestServer> {
  if (!TTYD_BIN) throw new Error('TTYD_BIN not available');
  const port = await freePort();
  const proc = spawn(
    TTYD_BIN,
    ['-p', String(port), '-i', '127.0.0.1', ...extraArgs, '--', ...command],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stderr = '';
  proc.stderr?.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  try {
    await waitPort(port);
  } catch (err) {
    proc.kill('SIGKILL');
    throw new Error(`${String(err)}\nstderr: ${stderr}`);
  }
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    proc,
    stop: async () => {
      if (proc.exitCode !== null) return;
      proc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          proc.kill('SIGKILL');
          resolve();
        }, 2000);
        proc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    },
  };
}

describe('protocol unit tests', () => {
  it('encodes real ttyd src/server.h client frames', () => {
    expect(ClientCommand.INPUT).toBe('0');
    expect(ClientCommand.RESIZE_TERMINAL).toBe('1');
    expect(ClientCommand.PAUSE).toBe('2');
    expect(ClientCommand.RESUME).toBe('3');
    expect(ClientCommand.JSON_DATA).toBe('{');

    expect(encodeInitFrame({ AuthToken: 'tok', columns: 100, rows: 30 }).toString('utf8')).toBe(
      '{"AuthToken":"tok","columns":100,"rows":30}'
    );
    expect(encodeInputFrame('ls\r').toString('utf8')).toBe('0ls\r');
    expect(encodeResizeFrame(120, 40).toString('utf8')).toBe('1{"columns":120,"rows":40}');
    expect(encodePauseFrame().toString('utf8')).toBe('2');
    expect(encodeResumeFrame().toString('utf8')).toBe('3');
  });

  it('decodes server OUTPUT, SET_WINDOW_TITLE and SET_PREFERENCES frames', () => {
    const out = decodeServerFrame(Buffer.from(`${ServerCommand.OUTPUT}hello`));
    expect(out.type).toBe('output');
    if (out.type === 'output') expect(out.text).toBe('hello');

    const title = decodeServerFrame(Buffer.from(`${ServerCommand.SET_WINDOW_TITLE}sh (host)`));
    expect(title).toEqual({ type: 'title', title: 'sh (host)' });

    const prefs = decodeServerFrame(Buffer.from(`${ServerCommand.SET_PREFERENCES}{"fontSize":14}`));
    expect(prefs).toEqual({
      type: 'preferences',
      raw: '{"fontSize":14}',
      preferences: { fontSize: 14 },
    });
  });

  it('resolves http/ws and https/wss endpoints and URL-encodes arg values', () => {
    const plain = resolveEndpoints({
      url: 'http://127.0.0.1:7681',
      basePath: '/asde/terminal/',
      args: ['--target=my app', 'a&b=c'],
    });
    expect(plain.tokenUrl.toString()).toBe('http://127.0.0.1:7681/asde/terminal/token');
    expect(plain.wsUrl.toString()).toBe(
      'ws://127.0.0.1:7681/asde/terminal/ws?arg=--target%3Dmy+app&arg=a%26b%3Dc'
    );

    const tls = resolveEndpoints({ server: 'term.example.com', path: 'term' });
    expect(tls.tokenUrl.toString()).toBe('https://term.example.com/term/token');
    expect(tls.wsUrl.toString()).toBe('wss://term.example.com/term/ws');
  });

  it('encodes special keys and strips ANSI sequences', () => {
    expect(encodeKey('Enter')).toBe('\r');
    expect(encodeKey('Ctrl+C')).toBe('\x03');
    expect(encodeKey('ArrowUp')).toBe('\x1b[A');
    expect(encodeKey('Alt+b')).toBe('\x1bb');
    expect(stripAnsi('\x1b[32mOK\x1b[0m\x1b]0;title\x07')).toBe('OK');
  });
});

describe.skipIf(!TTYD_BIN)('integration tests against real ttyd binary', () => {
  it('connects plain, writes/presses keys, executes commands, and closes cleanly', async () => {
    const srv = await startTtyd(['-W'], ['/bin/sh']);
    const session = new TtydSession({ url: srv.url, columns: 90, rows: 30 });
    try {
      await session.connect();
      const out = await session.execute('echo VIAALINK_PLAIN_OK');
      expect(out.trim()).toContain('VIAALINK_PLAIN_OK');

      session.write('printf "KEY_%s_OK\\n" PRESS');
      session.press('Enter');
      const matched = await session.waitForText('KEY_PRESS_OK', 5000);
      expect(matched).toContain('KEY_PRESS_OK');
    } finally {
      await session.close();
      await srv.stop();
    }
  });

  it('authenticates with -c credentials (including special chars) and never logs token', async () => {
    const secretPass = 'p@ss:w!rd#99';
    const srv = await startTtyd(['-W', '-c', `viauser:${secretPass}`], ['/bin/sh']);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const session = new TtydSession({
      url: srv.url,
      auth: { username: 'viauser', password: secretPass },
    });
    try {
      await session.connect();
      const out = await session.execute('echo AUTH_HARDENED_OK');
      expect(out.trim()).toContain('AUTH_HARDENED_OK');

      // Ensure zero console output leaked password or Base64 token
      const b64 = Buffer.from(`viauser:${secretPass}`).toString('base64');
      for (const call of logSpy.mock.calls) {
        const line = call.join(' ');
        expect(line).not.toContain(secretPass);
        expect(line).not.toContain(b64);
      }

      // Wrong credentials must be rejected by hardened WS auth (#1599/#1580)
      const bad = new TtydSession({
        url: srv.url,
        auth: { username: 'viauser', password: 'wrong' },
      });
      await expect(bad.connect()).rejects.toThrow(/HTTP 401/);
    } finally {
      logSpy.mockRestore();
      await session.close();
      await srv.stop();
    }
  });

  it('supports custom --base-path', async () => {
    const srv = await startTtyd(['-W', '-b', '/asde/terminal'], ['/bin/sh']);
    const session = new TtydSession({ url: srv.url, basePath: '/asde/terminal' });
    try {
      await session.connect();
      const out = await session.execute('echo BASE_PATH_OK');
      expect(out.trim()).toContain('BASE_PATH_OK');
    } finally {
      await session.close();
      await srv.stop();
    }
  });

  it('passes URL-encoded --url-arg values cleanly', async () => {
    const srv = await startTtyd(['-a'], ['/bin/sh', '-c', 'printf "ARGS:%s|%s\\n" "$1" "$2"', '_']);
    try {
      const output = await execViaTtyd({
        url: srv.url,
        args: ['hello world', 'a&b=c'],
        executionTimeout: 300,
      });
      expect(stripAnsi(output)).toContain('ARGS:hello world|a&b=c');
    } finally {
      await srv.stop();
    }
  });

  it('resizes the live PTY and reflects new cols/rows via stty size', async () => {
    const srv = await startTtyd(['-W'], ['/bin/sh']);
    const session = new TtydSession({ url: srv.url, columns: 80, rows: 24 });
    try {
      await session.connect();
      const before = await session.execute('stty size');
      expect(before.trim()).toContain('24 80');

      session.resize(132, 42);
      await new Promise((r) => setTimeout(r, 150));
      const after = await session.execute('stty size');
      expect(after.trim()).toContain('42 132');
    } finally {
      await session.close();
      await srv.stop();
    }
  });

  it('handles large output with pause/resume flow control without stalling', async () => {
    const srv = await startTtyd(['-W'], ['/bin/sh']);
    const session = new TtydSession({ url: srv.url, columns: 100, rows: 30 });
    try {
      await session.connect();
      const promise = session.execute('seq 1 5000', { timeoutMs: 15_000 });
      await new Promise((r) => setTimeout(r, 40));
      session.pause();
      await new Promise((r) => setTimeout(r, 30));
      session.resume();
      const out = await promise;
      expect(out).toContain('1\n');
      expect(out).toContain('\n5000');
    } finally {
      await session.close();
      await srv.stop();
    }
  });

  it('preserves legacy exexViaTTYD one-shot callback behavior', async () => {
    const srv = await startTtyd(['-a'], ['/bin/sh', '-c', 'echo "LEGACY:$1"', '_']);
    const chunks: string[] = [];
    let closed = false;
    try {
      await exexViaTTYD({
        url: srv.url,
        command: 'ping_ok',
        executionTimeout: 250,
        onOutput: (chunk) => chunks.push(chunk),
        onClose: () => {
          closed = true;
        },
      });
      expect(stripAnsi(chunks.join(''))).toContain('LEGACY:ping_ok');
      expect(closed).toBe(true);
    } finally {
      await srv.stop();
    }
  });
});
