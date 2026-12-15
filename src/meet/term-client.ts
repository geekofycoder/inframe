// The Terminal tab's side of the conversation with the helper (see term-protocol.ts): one connection, and the screen and the
// session's state it builds from what the helper sends. `applyMessage` is pure (the offline checks run it against a real helper);
// `TermClient` adds the socket. Erasable TypeScript only: the checks load this file with `node`, and nothing here touches the page
// until `connect` is called.

import { HELPER_VERSION } from './term-protocol.ts';
import type { ClientMessage, Cursor, Modes, Person, Role, Row, ServerMessage } from './term-protocol.ts';

export type TermStatus = 'idle' | 'connecting' | 'live' | 'ended';

export interface TermState {
  status: TermStatus;
  /** Why it is not live (could not connect, the session ended, the host stopped sharing). */
  message: string;
  /** True when it never got as far as showing the screen. */
  failed: boolean;
  you: Person | null;
  /** The version the helper said it is (empty from a helper too old to say). */
  helper: string;
  cols: number;
  rows: number;
  lines: Row[];
  cur: Cursor;
  modes: Modes;
  everyone: boolean;
  sharing: boolean;
  url: string | null;
  local: boolean;
  people: Person[];
  /** The id of whoever is typing just now. */
  typing: number | null;
}

export function newState(): TermState {
  return {
    status: 'idle',
    message: '',
    failed: false,
    you: null,
    helper: '',
    cols: 64,
    rows: 24,
    lines: [],
    cur: { x: 0, y: 0, visible: false },
    modes: { appCursor: false, paste: false },
    everyone: false,
    sharing: false,
    url: null,
    local: false,
    people: [],
    typing: null,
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
      s.you = m.you;
      s.helper = m.v ?? '';
      s.cols = m.cols;
      s.rows = m.rows;
      s.everyone = m.everyone;
      s.sharing = m.sharing;
      s.url = m.url;
      s.local = m.local;
      s.people = m.people;
      s.typing = m.typing;
      s.lines = fit([], m.rows);
      return { rows: 'all', state: true };
    case 'screen':
      s.lines = fit(m.rows, s.rows);
      s.cur = m.cur;
      s.modes = m.modes;
      return { rows: 'all', state: false };
    case 'rows':
      for (const [y, row] of m.rows) if (y >= 0 && y < s.rows) s.lines[y] = row;
      s.cur = m.cur;
      s.modes = m.modes;
      return { rows: m.rows.map(([y]) => y), state: false };
    case 'mode':
      s.everyone = m.everyone;
      return { rows: null, state: true };
    case 'people':
      s.people = m.people;
      return { rows: null, state: true };
    case 'typing':
      s.typing = m.id;
      return { rows: null, state: true };
    case 'share':
      s.sharing = m.sharing;
      s.url = m.url;
      s.local = m.local;
      return { rows: null, state: true };
    case 'end':
      s.status = 'ended';
      s.message = m.reason;
      return { rows: null, state: true };
  }
}

/** Can this person's keys reach the program right now? (The helper decides; this is what the tab shows and sends by.) */
export function mayType(s: TermState): boolean {
  return s.status === 'live' && (s.you?.role === 'admin' || s.everyone);
}

/** The name of whoever is typing, or null. */
export function typistName(s: TermState): string | null {
  if (s.typing === null) return null;
  const p = s.people.find((x) => x.id === s.typing);
  return p ? (p.id === s.you?.id ? 'You' : p.name) : null;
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
  connect(url: string, name: string, failText: string): void {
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
    ws.onopen = () => {
      if (this.ws === ws) this.send({ t: 'join', name });
    };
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
      this.finish(this.state.status === 'live' ? 'The connection was lost.' : failText, this.state.status !== 'live');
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
  /** Keys typed on the tab. They are sent only while the tab believes they count; the helper decides again. */
  key(d: string): void {
    if (mayType(this.state)) this.send({ t: 'key', d });
  }
  paste(d: string): void {
    if (mayType(this.state)) this.send({ t: 'paste', d });
  }
  setEveryone(on: boolean): void {
    this.send({ t: 'mode', everyone: on });
  }
  share(on: boolean): void {
    this.send({ t: 'share', on });
  }
  /** Leaves (or, for the host, closes this tab's link: the helper keeps running). */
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
