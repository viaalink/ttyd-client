/**
 * Wire protocol definitions matching ttyd `src/server.h`.
 */
export const ClientCommand = {
  INPUT: '0',
  RESIZE_TERMINAL: '1',
  PAUSE: '2',
  RESUME: '3',
  JSON_DATA: '{',
} as const;

export const ServerCommand = {
  OUTPUT: '0',
  SET_WINDOW_TITLE: '1',
  SET_PREFERENCES: '2',
} as const;

export type ClientCommandCode = (typeof ClientCommand)[keyof typeof ClientCommand];
export type ServerCommandCode = (typeof ServerCommand)[keyof typeof ServerCommand];

export interface TtydInitPayload {
  AuthToken: string;
  columns?: number;
  rows?: number;
}

export type ServerMessage =
  | { type: 'output'; data: Buffer; text: string }
  | { type: 'title'; title: string }
  | { type: 'preferences'; raw: string; preferences: Record<string, unknown> }
  | { type: 'unknown'; code: string; raw: Buffer };

const INPUT_PREFIX = Buffer.from(ClientCommand.INPUT, 'ascii');
const RESIZE_PREFIX = Buffer.from(ClientCommand.RESIZE_TERMINAL, 'ascii');
const PAUSE_FRAME = Buffer.from(ClientCommand.PAUSE, 'ascii');
const RESUME_FRAME = Buffer.from(ClientCommand.RESUME, 'ascii');

export function encodeInitFrame(payload: TtydInitPayload): Buffer {
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

export function encodeInputFrame(input: string | Uint8Array): Buffer {
  const payload = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  return Buffer.concat([INPUT_PREFIX, payload]);
}

export function encodeResizeFrame(columns: number, rows: number): Buffer {
  const json = JSON.stringify({
    columns: Math.max(1, Math.floor(columns)),
    rows: Math.max(1, Math.floor(rows)),
  });
  return Buffer.concat([RESIZE_PREFIX, Buffer.from(json, 'utf8')]);
}

export function encodePauseFrame(): Buffer {
  return PAUSE_FRAME;
}

export function encodeResumeFrame(): Buffer {
  return RESUME_FRAME;
}

export function decodeServerFrame(raw: Buffer | ArrayBuffer | Buffer[]): ServerMessage {
  const buf = Array.isArray(raw)
    ? Buffer.concat(raw)
    : raw instanceof ArrayBuffer
      ? Buffer.from(raw)
      : Buffer.from(raw);

  if (buf.length === 0) {
    return { type: 'unknown', code: '', raw: buf };
  }

  const code = String.fromCharCode(buf[0]);
  const payload = buf.subarray(1);

  switch (code) {
    case ServerCommand.OUTPUT:
      return { type: 'output', data: payload, text: payload.toString('utf8') };
    case ServerCommand.SET_WINDOW_TITLE:
      return { type: 'title', title: payload.toString('utf8') };
    case ServerCommand.SET_PREFERENCES: {
      const rawText = payload.toString('utf8');
      let preferences: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object') {
          preferences = parsed as Record<string, unknown>;
        }
      } catch {
        // Keep empty object if malformed
      }
      return { type: 'preferences', raw: rawText, preferences };
    }
    default:
      return { type: 'unknown', code, raw: payload };
  }
}

const SPECIAL_KEYS: Record<string, string> = {
  enter: '\r',
  return: '\r',
  tab: '\t',
  'shift+tab': '\x1b[Z',
  escape: '\x1b',
  esc: '\x1b',
  backspace: '\x7f',
  delete: '\x1b[3~',
  space: ' ',
  arrowup: '\x1b[A',
  up: '\x1b[A',
  arrowdown: '\x1b[B',
  down: '\x1b[B',
  arrowright: '\x1b[C',
  right: '\x1b[C',
  arrowleft: '\x1b[D',
  left: '\x1b[D',
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  insert: '\x1b[2~',
  f1: '\x1bOP',
  f2: '\x1bOQ',
  f3: '\x1bOR',
  f4: '\x1bOS',
  f5: '\x1b[15~',
  f6: '\x1b[17~',
  f7: '\x1b[18~',
  f8: '\x1b[19~',
  f9: '\x1b[20~',
  f10: '\x1b[21~',
  f11: '\x1b[23~',
  f12: '\x1b[24~',
};

/**
 * Convert a human-readable key name (e.g. "Enter", "Ctrl+C", "ArrowDown", "Alt+x")
 * into its terminal byte sequence.
 */
export function encodeKey(key: string): string {
  const normalized = key.trim().toLowerCase();
  if (normalized in SPECIAL_KEYS) {
    return SPECIAL_KEYS[normalized];
  }

  const ctrlMatch = /^ctrl\+([a-z[\]\\^_])$/i.exec(key.trim());
  if (ctrlMatch) {
    const ch = ctrlMatch[1].toUpperCase();
    const code = ch.charCodeAt(0) - 64;
    if (code >= 0 && code <= 31) {
      return String.fromCharCode(code);
    }
  }

  const altMatch = /^alt\+(.)$/i.exec(key.trim());
  if (altMatch) {
    return `\x1b${altMatch[1]}`;
  }

  return key;
}

// CSI / OSC / single-char ANSI escape stripper for reliable text matching
// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}
