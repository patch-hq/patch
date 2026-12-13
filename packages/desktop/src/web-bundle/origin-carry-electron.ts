// Reads and writes another origin's localStorage from the main process
// (origin-carry.ts). A hidden window loads a blank page AS that origin — the
// request for it is answered here, so no port needs to be free and the server
// needs to be neither up nor reachable — and the page's own storage is read.

import { BrowserWindow, net, protocol } from 'electron';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { APP_ORIGIN, CARRY_PATH } from './app-scheme';
import { CARRIED_KEYS, pickCarry, type Carried } from './origin-carry';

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

const readKeys = (origin: string): Promise<Carried> =>
  inOrigin<Array<[string, string | null]>>(
    origin,
    `${JSON.stringify(CARRIED_KEYS)}.map((k) => [k, localStorage.getItem(k)])`,
  ).then((pairs) => Object.fromEntries(pairs.filter(([, v]) => v !== null)) as Carried);

/**
 * First launch on `patch://app`: when the app origin holds no device key yet,
 * copy the sign-in across from the origin the window last used. `candidates`
 * are the origins it could have been (the old loopback address, the server's
 * address). `portFile` is the old loopback port record; it is deleted once the
 * move is settled, so nothing reads it again.
 */
export async function carrySignIn(opts: {
  candidates: string[];
  portFile: string;
  log: (message: string) => void;
}): Promise<void> {
  const { log } = opts;
  const here = await readKeys(APP_ORIGIN);
  if (here['patch.devicePrivateKey.v1'] === undefined) {
    const found: Array<{ origin: string; values: Carried }> = [];
    let unread = false;
    const old = loopbackFrom(opts.portFile);
    for (const origin of [...(old ? [old] : []), ...opts.candidates]) {
      try {
        found.push({ origin, values: await readKeys(origin) });
      } catch (err) {
        unread = true;
        log(`could not read the sign-in held at ${origin}: ${(err as Error).message}`);
      }
    }
    const pick = pickCarry(found);
    if (pick === null) {
      log('no earlier sign-in to carry to patch://app; the sign-in screen will show');
    } else {
      const set = Object.entries(pick.values).map(
        ([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`,
      );
      await inOrigin(APP_ORIGIN, `${set.join('')}true`);
      log(`carried the sign-in from ${pick.origin} to ${APP_ORIGIN}`);
    }
    // An origin that could not be read keeps the record, so the next launch tries again.
    if (unread) return;
  }
  rmSync(opts.portFile, { force: true });
}

function loopbackFrom(portFile: string): string | null {
  if (!existsSync(portFile)) return null;
  const port = Number(JSON.parse(readFileSync(portFile, 'utf8')).port);
  return port > 0 ? `http://127.0.0.1:${port}` : null;
}
