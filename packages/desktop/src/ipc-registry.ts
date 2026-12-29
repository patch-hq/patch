// The one door from a page into the main process (spec/05 § Calls from a page
// into the app). Every channel is registered here with the rule naming who may
// call it, and a call from anyone else is refused and logged. A window is
// unknown until the code that creates it admits it, so a new window, a web tab
// or a frame inside a page can call nothing.
//
// Takes `ipcMain` as an argument, so the whole of it runs under plain node.

import { fileURLToPath } from 'node:url';
import type { IpcMain } from 'electron';
import { originOf } from './web-bundle/app-scheme';

/** How the calling frame's URL must relate to the page its window was opened to show. */
const RULES = {
  /** A window showing the app: any page on the app's own origin. */
  app: (frameUrl: string, home: string) => originOf(frameUrl) === originOf(home),
  /** The first-run window: the bundled setup page itself, a file with no origin to compare. */
  setup: (frameUrl: string, home: string) => fileURLToPath(frameUrl) === fileURLToPath(home),
};

export type SenderRule = keyof typeof RULES;

export interface Admission {
  rule: SenderRule;
  /** The URL the window was opened to show. */
  home: string;
}

export interface Caller {
  /** The calling frame's URL; null when the frame has gone. */
  url: string | null;
  topFrame: boolean;
  /** How the caller's window was admitted; undefined for a window nobody admitted. */
  window: Admission | undefined;
}

/** Why `caller` may not call a channel held to `rule`, or null when it may. */
export function refusal(rule: SenderRule, caller: Caller): string | null {
  if (!caller.window) return 'its window was never admitted';
  if (caller.window.rule !== rule) return `it is the ${caller.window.rule} window`;
  if (caller.url === null) return 'its frame has gone';
  if (!caller.topFrame) return 'it is a frame inside the page';
  let own: boolean;
  try {
    own = RULES[rule](caller.url, caller.window.home);
  } catch {
    own = false;
  }
  return own ? null : `its page is not the ${rule} window's own`;
}

type Handler = Parameters<IpcMain['handle']>[1];
type Listener = Parameters<IpcMain['on']>[1];
type CallEvent = Parameters<Handler>[0] | Parameters<Listener>[0];
type SyncEvent = Parameters<Listener>[0];

export type IpcRegistry = ReturnType<typeof createIpcRegistry>;

export function createIpcRegistry(
  ipcMain: Pick<IpcMain, 'handle' | 'on' | 'removeHandler' | 'removeListener'>,
  warn: (message: string) => void = (m) => console.warn(m),
) {
  const admitted = new WeakMap<object, Admission>();

  const refuse = (channel: string, rule: SenderRule, e: CallEvent): string | null => {
    const frame = e.senderFrame;
    const why = refusal(rule, {
      url: frame ? frame.url : null,
      topFrame: frame !== null && frame === e.sender.mainFrame,
      window: admitted.get(e.sender),
    });
    if (why === null) return null;
    const message = `${channel} refused: ${why} (sender ${frame ? frame.url : 'unknown'})`;
    warn(`[ipc] ${message}`);
    return message;
  };

  return {
    /** Let `contents` call the channels held to `rule`, as the window opened to show `home`. */
    admit(contents: object, rule: SenderRule, home: string): void {
      admitted.set(contents, { rule, home });
    },

    /** An `invoke` channel. A refused call rejects, naming the channel. Returns its remover. */
    handle(channel: string, rule: SenderRule, handler: Handler): () => void {
      ipcMain.handle(channel, (e, ...args) => {
        const refused = refuse(channel, rule, e);
        if (refused !== null) throw new Error(refused);
        return handler(e, ...args) as unknown;
      });
      return () => ipcMain.removeHandler(channel);
    },

    /** A `send` channel. A refused call is dropped. Returns its remover. */
    on(channel: string, rule: SenderRule, listener: Listener): () => void {
      const guarded: Listener = (e, ...args) => {
        if (refuse(channel, rule, e) === null) listener(e, ...args);
      };
      ipcMain.on(channel, guarded);
      return () => ipcMain.removeListener(channel, guarded);
    },

    /**
     * A `sendSync` channel, answered with what `answer` returns. A refused call
     * is answered null: a `sendSync` left unanswered blocks the calling page.
     */
    sync(
      channel: string,
      rule: SenderRule,
      answer: (e: SyncEvent, ...args: unknown[]) => unknown,
    ): void {
      ipcMain.on(channel, (e, ...args: unknown[]) => {
        e.returnValue = refuse(channel, rule, e) === null ? answer(e, ...args) : null;
      });
    },
  };
}
