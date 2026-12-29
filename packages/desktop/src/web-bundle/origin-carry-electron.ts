// Takes the sign-in out of page storage and into the key store (origin-carry.ts).
// A hidden window loads a blank page AS an origin — the request for it is answered
// here, so no port needs to be free and the server needs to be neither up nor
// reachable — and the page's own storage is read.

import { BrowserWindow, net, protocol, session } from 'electron';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { keepSeed, newSeed } from '../device-key';
import { openAs, sealAs, writeWhole, type KeyStore } from '../key-store';
import { APP_ORIGIN, CARRY_PATH } from './app-scheme';
import { holdsDeviceKey, settle, type Stored } from './origin-carry';

const BLANK = '<!doctype html><meta charset="utf-8"><title>patch</title>';

/** Run `body` in a hidden page whose origin is `origin`. */
async function inOrigin<T>(origin: string, body: string): Promise<T> {
  const url = new URL(origin);
  const intercepted = url.protocol === 'http:' || url.protocol === 'https:';
  const scheme = url.protocol.slice(0, -1);
  if (intercepted) {
    protocol.handle(scheme, (req) =>
      new URL(req.url).origin === url.origin
        ? new Response(BLANK, { headers: { 'content-type': 'text/html' } })
        : net.fetch(req, { bypassCustomProtocolHandlers: true }),
    );
  }
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadURL(`${origin}${CARRY_PATH}`);
    return (await win.webContents.executeJavaScript(body)) as T;
  } finally {
    win.destroy();
    if (intercepted) protocol.unhandle(scheme);
  }
}

const readAll = (origin: string): Promise<Stored> =>
  inOrigin<Stored>(origin, 'Object.fromEntries(Object.entries(localStorage))');

/**
 * Make `keyFile` hold this app's device key: the one its page kept, or a new one
 * where there was none. Page storage is left without the key or a credential.
 *
 * A value removed from page storage stays readable in its files; only clearing all
 * of it rewrites them. So the rest is sealed in `heldFile`, everything is cleared,
 * and the rest is put back. A launch cut short anywhere in that is finished by the
 * next one.
 *
 * `candidates` are the server's addresses, which an older window's origin could
 * have been; `portFile` records the loopback port another could have had.
 */
export async function settleSignIn(opts: {
  candidates: string[];
  portFile: string;
  keyFile: string;
  heldFile: string;
  keyStore: KeyStore;
  log: (message: string) => void;
}): Promise<void> {
  const { portFile, keyFile, heldFile, keyStore, log } = opts;
  if (!existsSync(keyFile)) {
    const app = await readAll(APP_ORIGIN);
    const older: Stored[] = [];
    if (!holdsDeviceKey(app)) {
      for (const origin of [...loopbackFrom(portFile), ...opts.candidates]) {
        older.push(await readAll(origin));
      }
    }
    const { seed, keep } = settle(app, older);
    writeWhole(heldFile, sealAs(keyStore, 'page-storage', JSON.stringify(keep)));
    keepSeed(keyFile, seed ?? newSeed(), keyStore);
    log(seed ? 'moved the device key into the key store' : 'made a device key in the key store');
  }
  if (existsSync(heldFile)) {
    const held = JSON.parse(
      openAs(keyStore, 'page-storage', readFileSync(heldFile, 'utf8'), heldFile),
    ) as Stored;
    await session.defaultSession.clearStorageData({ storages: ['localstorage'] });
    await inOrigin(
      APP_ORIGIN,
      `for (const [k, v] of Object.entries(${JSON.stringify(held)})) localStorage.setItem(k, v); true`,
    );
    session.defaultSession.flushStorageData();
    rmSync(heldFile);
  }
  rmSync(portFile, { force: true });
}

function loopbackFrom(portFile: string): string[] {
  if (!existsSync(portFile)) return [];
  const port = Number(JSON.parse(readFileSync(portFile, 'utf8')).port);
  return port > 0 ? [`http://127.0.0.1:${port}`] : [];
}
