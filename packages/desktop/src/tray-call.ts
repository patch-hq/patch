// A call in the menu bar (spec/07 § A call keeps going in the background). A
// call carries on with its window hidden (Cmd+W only hides it), so the menu
// bar is what says a call is running and offers End without finding the
// window: on macOS the call's state is written beside the icon, and on every
// platform the tray's menu leads with the call, Show call and End call.
//
// Each window reports the call it holds (its own renderer owns the call), so
// the calls are kept per window and the tray shows the one that is live.

import type { MenuItemConstructorOptions } from 'electron';

/** The call as a window reports it: what the line is doing, and the chat it is on. */
export interface TrayCall {
  label: string;
  chat: string;
}

/** Validate what a renderer sent; anything else is a bug in the renderer, said loudly. */
export function parseTrayCall(raw: unknown): TrayCall | null {
  if (raw === null) return null;
  if (
    typeof raw === 'object' &&
    typeof (raw as TrayCall).label === 'string' &&
    (raw as TrayCall).label !== '' &&
    typeof (raw as TrayCall).chat === 'string'
  ) {
    return { label: (raw as TrayCall).label, chat: (raw as TrayCall).chat };
  }
  throw new Error('patch:call expects { label, chat } or null');
}

/** The calls the app's windows hold, by the window's webContents id. */
export class TrayCalls {
  private readonly byWindow = new Map<number, TrayCall>();

  /** Window `id` holds `call` now (null: none). True when what the tray shows changed. */
  set(id: number, call: TrayCall | null): boolean {
    const before = JSON.stringify(this.current());
    if (call === null) this.byWindow.delete(id);
    else this.byWindow.set(id, call);
    return JSON.stringify(this.current()) !== before;
  }

  /** The call the tray shows, and the window holding it; null when no window holds one. */
  current(): { windowId: number; call: TrayCall } | null {
    for (const [windowId, call] of this.byWindow) return { windowId, call };
    return null;
  }
}

/** Written beside the icon on macOS: the call's state, or nothing. */
export function trayTitle(call: TrayCall | null): string {
  return call === null ? '' : ` ${call.label}`;
}

export function trayToolTip(call: TrayCall | null): string {
  return call === null ? 'Patch' : `Patch — ${call.label} · ${call.chat}`;
}

/** The menu's first items while a call is live: what it is, then Show call and End call. */
export function trayCallMenuItems(
  call: TrayCall | null,
  actions: { show: () => void; end: () => void },
): MenuItemConstructorOptions[] {
  if (call === null) return [];
  return [
    { label: `${call.label} · ${call.chat}`, enabled: false },
    { label: 'Show call', click: actions.show },
    { label: 'End call', click: actions.end },
    { type: 'separator' },
  ];
}
