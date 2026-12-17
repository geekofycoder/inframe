// The Terminal tab's side of the conversation with the helper (see term-protocol.ts): one connection, and the screen and the
// session's state it builds from what the helper sends. `applyMessage` is pure (the offline checks run it against a real helper);
// `TermClient` adds the socket. Erasable TypeScript only: the checks load this file with `node`, and nothing here touches the page
// until `connect` is called.

import { DEFAULT_COLS, DEFAULT_ROWS, HELPER_VERSION } from './term-protocol.ts';
import type { ClientMessage, Cursor, Modes, Row, ServerMessage } from './term-protocol.ts';

export type TermStatus = 'idle' | 'connecting' | 'live' | 'ended';

export interface TermState {
  status: TermStatus;
  /** Why it is not live (could not connect, the session ended). */
  message: string;
  /** True when it never got as far as showing the screen. */
  failed: boolean;
  /** The version the helper said it is (empty from a helper too old to say). */
  helper: string;
  cols: number;
  rows: number;
  lines: Row[];
  cur: Cursor;
  modes: Modes;
  /** The helper has sent the whole screen at least once: there is something to show. */
  seen: boolean;
}

export function newState(): TermState {
  return {
    status: 'idle',
    message: '',
    failed: false,
    helper: '',
    cols: DEFAULT_COLS,
    rows: DEFAULT_ROWS,
    lines: [],
    cur: { x: 0, y: 0, visible: false },
    modes: { appCursor: false, paste: false },
    seen: false,
  };
}

/** What a message changed: which screen lines to draw again ('all', a list, or none) and whether the controls need drawing again. */
export interface Change {
  rows: number[] | 'all' | null;
  state: boolean;
}

/** True when the helper is a different version from the one this page was built for (and has said hello). */
export const helperStale = (s: TermState): boolean => s.status === 'live' && s.helper !== HELPER_VERSION;

const fit = (rows: Row[], n: number): Row[] => Array.from({ length: n }, (_, y) => rows[y] ?? []);

export function applyMessage(s: TermState, m: ServerMessage): Change {
  switch (m.t) {
    case 'hi':
      s.status = 'live';
      s.message = '';
      s.helper = m.v ?? '';
      s.cols = m.cols;
      s.rows = m.rows;
      s.lines = fit([], m.rows);
      s.seen = false;
      return { rows: 'all', state: true };
    case 'screen':
      s.lines = fit(m.rows, s.rows);
      s.cur = m.cur;
      s.modes = m.modes;
      s.seen = true;
      return { rows: 'all', state: true };
    case 'rows':
      for (const [y, row] of m.rows) if (y >= 0 && y < s.rows) s.lines[y] = row;
      s.cur = m.cur;
      s.modes = m.modes;
      return { rows: m.rows.map(([y]) => y), state: false };
    case 'end':
      s.status = 'ended';
      s.message = m.reason;
      return { rows: null, state: true };
    default:
      return { rows: null, state: false }; // a message from another version of the helper (it may say more than this page knows)
  }
}

export class TermClient {
  state: TermState = newState();
  private ws: WebSocket | null = null;
  private timer = 0;
  private onChange: (c: Change) => void;

  constructor(onChange: (c: Change) => void) {
    this.onChange = onChange;
  }

  /** Opens the connection. `failText` is what to say when it cannot be opened. */
  connect(url: string, failText: string): void {
    this.close();
    this.state = newState();
    this.state.status = 'connecting';
    this.onChange({ rows: 'all', state: true });
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.finish(failText, true);
      return;
    }
    this.ws = ws;
    this.timer = window.setTimeout(() => {
      if (this.ws === ws && this.state.status === 'connecting') this.finish(failText, true);
    }, 7000);
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      let m: ServerMessage;
      try {
        m = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      if (!m || typeof m.t !== 'string') return;
      if (m.t === 'hi') window.clearTimeout(this.timer);
      this.onChange(applyMessage(this.state, m));
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.state.status === 'ended') return this.onChange({ rows: null, state: true }); // the helper said why
      this.finish(this.state.status === 'live' ? 'The connection to the helper was lost.' : failText, this.state.status !== 'live');
    };
  }

  private finish(message: string, failed: boolean): void {
    window.clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // already closed
    }
    this.state.status = 'ended';
    this.state.message = message;
    this.state.failed = failed;
    this.onChange({ rows: null, state: true });
  }

  private send(m: ClientMessage): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }
  /** Keys typed on the tab. */
  key(d: string): void {
    if (this.state.status === 'live') this.send({ t: 'key', d });
  }
  paste(d: string): void {
    if (this.state.status === 'live') this.send({ t: 'paste', d });
  }
  /** Closes this tab's connection (the helper keeps running). */
  close(): void {
    window.clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // already closed
    }
    this.state = newState();
  }
}
