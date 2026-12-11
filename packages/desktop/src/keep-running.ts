// "Open Patch at login" (spec/05 § Keep running): whether the operating system
// starts this app when the person logs in. The one place it is set is Account →
// This device; the state is what the OS holds, not a copy of it, so a login item
// removed in System Settings reads as off. It is off until someone turns it on.
//
// Kept free of Electron so it can be tested under plain node: the shell hands
// in the pieces of Electron it drives.

import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface OpenAtLoginState {
  /** False where this app cannot register itself, so a switch would do nothing. */
  available: boolean;
  /** Whether the operating system starts the app at login right now. */
  enabled: boolean;
}

/** The pieces of Electron and the OS this drives. */
export interface OpenAtLoginHost {
  /**
   * Why this app cannot register itself here, or null when it can: a Linux app
   * not started from its AppImage has no file a login entry could start, and a
   * Mac app running from its disk image or a quarantined download is at a path
   * that is gone by the next login (app-location.ts).
   */
  unavailable: string | null;
  /** Whether the operating system starts this app at login. */
  registered(): boolean;
  set(on: boolean): void;
}

export function openAtLoginState(host: OpenAtLoginHost): OpenAtLoginState {
  const available = host.unavailable === null;
  return { available, enabled: available && host.registered() };
}

export function setOpenAtLogin(host: OpenAtLoginHost, on: boolean): OpenAtLoginState {
  if (on && host.unavailable !== null) throw new Error(host.unavailable);
  host.set(on);
  const next = openAtLoginState(host);
  // macOS holds a login item the person has not approved as off: say so rather than leave the switch silently unmoved.
  if (on && !next.enabled) {
    throw new Error('The system did not turn on opening at login. Check its login items settings.');
  }
  return next;
}

/**
 * Opening at login on Linux: an XDG autostart entry for the AppImage, which is
 * what desktops start at login. Electron's own login-item setting does nothing
 * there. The entry passes `--patch-opened-at-login`, so the app knows to start
 * in the tray with no window, as it does on a Mac.
 */
export const OPENED_AT_LOGIN_ARG = '--patch-opened-at-login';

export function autostartEntry(appImage: string): string {
  const exec = `"${appImage.replace(/(["`$\\])/g, '\\$1')}" ${OPENED_AT_LOGIN_ARG}`;
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Patch',
    `Exec=${exec}`,
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

export function setLinuxAutostart(file: string, appImage: string, on: boolean): void {
  if (!on) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, autostartEntry(appImage));
  renameSync(tmp, file);
}
