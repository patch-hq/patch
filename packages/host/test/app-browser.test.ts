// spec/02 § Browser — In the Patch app. The host's agent browser driven
// through the Patch app's own browser (packages/desktop/src/agent-browser.ts),
// end to end: the real bridge in a real Electron, the real BrowserManager and
// live view over it, against a local fixture site.
//
// Needs Electron (the desktop package's) and the desktop build
// (`pnpm --filter @patch/desktop build`), and Xvfb to hide the window; the
// suite is skipped, saying so, without them.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { BrowserManager, UserHandedBackError } from '../src/browser.js';
import { BrowserHandoff } from '../src/browserHandoff.js';
import { TurnControl } from '../src/turnControl.js';
import { appBrowserLink } from '../src/appBrowser.js';
import { webrtcPackets } from './helpers/webrtc.js';

const DESKTOP = resolve(__dirname, '../../desktop');
const ELECTRON = join(DESKTOP, 'node_modules/.bin/electron');
const DIST = join(DESKTOP, 'dist');
// CI has all of it, so there the suite runs or fails.
const runnable =
  process.platform === 'linux' &&
  (process.env['CI'] !== undefined ||
    (spawnSync('which', ['Xvfb']).status === 0 && existsSync(join(DIST, 'agent-browser.js'))));
if (!runnable) {
  console.warn('app-browser.test: skipped — needs Linux with Xvfb, Electron and the desktop build');
}

const silent = pino({ level: 'silent' });

/** Asks for each permission over and over, and tells the site every time what it was allowed. */
const ALLOWED_PAGE = `<script>
const media = (ask) => navigator.mediaDevices.getUserMedia(ask).then(
  (s) => { s.getTracks().forEach((t) => t.stop()); return true; },
  (e) => { if (e.name === 'NotAllowedError') return false; throw e; });
const allowed = async () => ({
  microphone: await media({ audio: true }),
  camera: await media({ video: true }),
  location: await new Promise((r) => navigator.geolocation.getCurrentPosition(
    () => r(true), (e) => r(e.code !== e.PERMISSION_DENIED), { timeout: 500 })),
  clipboardRead: (await navigator.permissions.query({ name: 'clipboard-read' })).state === 'granted',
});
(async () => {
  for (;;) {
    const said = await allowed().catch(String);
    await fetch('/say' + location.search, { method: 'POST', body: JSON.stringify(said) });
    await new Promise((r) => setTimeout(r, 300));
  }
})();
</script>`;
const ALL = { microphone: true, camera: true, location: true, clipboardRead: true };
const NOTHING = { microphone: false, camera: false, location: false, clipboardRead: false };

interface Site {
  server: Server;
  base: string;
  /** What each web tab on `/allowed` last said, by its name. */
  said: Map<string, unknown>;
}

function fixture(): Promise<Site> {
  return new Promise((done) => {
    const said = new Map<string, unknown>();
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://fixture.local');
      if (url.pathname === '/say') {
        let body = '';
        req.on('data', (d) => (body += String(d)));
        req.on('end', () => {
          said.set(url.searchParams.get('tab') ?? '', JSON.parse(body));
          res.end();
        });
        return;
      }
      if (url.pathname === '/file.txt') {
        res.writeHead(200, {
          'content-type': 'text/plain',
          'content-disposition': 'attachment; filename="ticket.txt"',
        });
        res.end('your ticket');
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        ...(url.pathname === '/cookie' ? { 'set-cookie': 'seen=yes; Path=/' } : {}),
      });
      if (url.pathname === '/allowed') {
        res.end(ALLOWED_PAGE);
        return;
      }
      if (url.pathname === '/two') {
        res.end('<html><head><title>Two</title></head><body>second</body></html>');
        return;
      }
      res.end(`<html><head><title>Tickets</title></head><body style="margin:0">
        <input id="who" aria-label="Name" style="position:absolute;left:20px;top:20px;width:300px;height:40px" />
        <button id="go" onclick="document.title='Pressed'" style="position:absolute;left:20px;top:80px;width:120px;height:40px">Go</button>
        <a id="pop" href="/two" target="_blank" style="position:absolute;left:20px;top:140px">Open</a>
        <a id="dl" href="/file.txt" style="position:absolute;left:20px;top:180px">Ticket</a>
      </body></html>`);
    });
    server.listen(0, '127.0.0.1', () =>
      done({ server, said, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    );
  });
}

describe.skipIf(!runnable)('the agent browser in the Patch app', () => {
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
  let home: string;
  let app: ChildProcess;
  let xvfb: ChildProcess;
  // A display of this suite's own, stopped with it: none of the other suites use :47.
  const DISPLAY = ':47';
  let site: Site;
  let browser: BrowserManager;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'patch-app-browser-'));
    mkdirSync(join(home, '.patch'));
    const endpointFile = join(home, '.patch', 'agent-browser.json');
    xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], {
      stdio: 'ignore',
    });
    await new Promise((r) => setTimeout(r, 500));
    // Electron is fetched when it is first used, which would count against the start below.
    const fetched = spawnSync(process.execPath, [
      join(DESKTOP, 'node_modules/electron/install.js'),
    ]);
    expect(fetched.status, String(fetched.stderr)).toBe(0);
    site = await fixture();
    app = spawn(ELECTRON, ['--no-sandbox', join(__dirname, 'fixtures/app-browser-main.cjs')], {
      env: {
        ...process.env,
        DISPLAY,
        ENDPOINT_FILE: endpointFile,
        DESKTOP_DIST: DIST,
        SITE: site.base,
      },
      stdio: 'ignore',
    });
    const until = Date.now() + 30_000;
    while (!(existsSync(endpointFile) && JSON.parse(readFileSync(endpointFile, 'utf8')).endpoint)) {
      if (Date.now() > until) throw new Error('the Patch app browser never came up');
      await new Promise((r) => setTimeout(r, 200));
    }
    // Only this user may read the token that drives the signed-in browser.
    expect(statSync(endpointFile).mode & 0o077).toBe(0);
    const link = appBrowserLink({ home, logger: silent });
    expect(link.present()).toBe(true);
    browser = new BrowserManager({
      root: join(home, 'browser'),
      runDir: join(home, 'run'),
      logger: silent,
      appBrowser: link,
    });
  });

  afterAll(async () => {
    await browser?.dispose();
    for (const child of [app, xvfb]) {
      if (!child || child.exitCode !== null) continue;
      const gone = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await gone;
    }
    await new Promise<void>((r) => site?.server.close(() => r()));
    rmSync(home, { recursive: true, force: true });
  });

  /** What the web tab of that name says next. */
  const nextSaid = (tab: string): Promise<unknown> => {
    site.said.delete(tab);
    return vi.waitUntil(() => site.said.get(tab), { timeout: 20_000 });
  };

  // First: no agent has used the browser yet.
  it('allows a web tab nothing sensitive before an agent uses the browser; Electron alone allows it all', async () => {
    expect(await nextSaid('bare')).toEqual(ALL);
    expect(await nextSaid('web')).toEqual(NOTHING);
  });

  it('sends nothing past the proxy of a public-only tab by WebRTC', async () => {
    for (const publicOnly of [true, false]) {
      const { tabId } = await browser.open({ url: site.base, profile: 'logged-out', publicOnly });
      expect((await webrtcPackets(browser, tabId)) > 0).toBe(!publicOnly);
      await browser.close(tabId);
    }
  });

  it('keeps what an agent is granted to the agent’s tab, not a web tab on the same site', async () => {
    const tab = await browser.open({ url: `${site.base}/`, chatId: 'c0' });
    await browser.interact(tab.tabId, { action: 'clipboard_write', text: 'from the agent' });
    expect(await browser.interact(tab.tabId, { action: 'clipboard_read' })).toEqual({
      text: 'from the agent',
    });
    expect(await nextSaid('web')).toEqual(NOTHING);
  });

  it('opens, reads, types and clicks in a tab that lives in the app', async () => {
    const tab = await browser.open({ url: `${site.base}/`, chatId: 'c1' });
    expect(tab.title).toBe('Tickets');
    const read = await browser.read(tab.tabId);
    const name = read.snapshot.find((n) => n.name === 'Name')!;
    await browser.type(tab.tabId, name.ref, 'Tom');
    const go = read.snapshot.find((n) => n.name === 'Go')!;
    await browser.click(tab.tabId, go.ref);
    expect((await browser.read(tab.tabId)).title).toBe('Pressed');
    // The large view in the app shows this very tab.
    await vi.waitFor(() =>
      expect(browser.statusForChat('c1').tabs[0]!.appTarget).toMatch(/^[0-9A-F]{32}$/),
    );
  });

  it('screenshots a tab that no view shows', async () => {
    const tab = await browser.open({ url: `${site.base}/`, chatId: 'c1' });
    const shot = Buffer.from((await browser.screenshot(tab.tabId)).data, 'base64');
    expect(shot.subarray(1, 4).toString()).toBe('PNG');
  });

  it('makes a link that opens a new tab a tab of its own, opener kept', async () => {
    const tab = await browser.open({ url: `${site.base}/`, chatId: 'c2' });
    const pop = (await browser.read(tab.tabId)).snapshot.find((n) => n.name === 'Open')!;
    await browser.click(tab.tabId, pop.ref);
    await vi.waitFor(async () => {
      const tabs = await browser.tabs();
      const opened = tabs.find((t) => t.openerTabId === tab.tabId);
      expect(opened?.url).toBe(`${site.base}/two`);
    });
  });

  it('saves a download to the host and lists it', async () => {
    const tab = await browser.open({ url: `${site.base}/`, chatId: 'c3' });
    const dl = (await browser.read(tab.tabId)).snapshot.find((n) => n.name === 'Ticket')!;
    await browser.click(tab.tabId, dl.ref);
    const files = await browser.downloadsOf(tab.tabId, 10_000);
    expect(files[0]).toMatchObject({ filename: 'ticket.txt', state: 'done' });
    expect(readFileSync(files[0]!.path, 'utf8')).toBe('your ticket');
  });

  it('keeps the signed-in profile’s cookies, and a throwaway profile apart from them', async () => {
    const signedIn = await browser.open({ url: `${site.base}/cookie`, chatId: 'c4' });
    const state = await browser.stateGet(signedIn.tabId);
    expect(state.cookies.some((c) => c['name'] === 'seen')).toBe(true);
    const throwaway = await browser.open({
      url: `${site.base}/`,
      chatId: 'c4',
      profile: 'logged-out',
    });
    const fresh = await browser.stateGet(throwaway.tabId);
    expect(fresh.cookies.some((c) => c['name'] === 'seen')).toBe(false);
  });

  it('streams the live view and takes the user’s input, pausing the agent while they drive', async () => {
    const events: WireEvent[] = [];
    const handoff = new BrowserHandoff({
      blockers: new TurnControl(),
      browser,
      emit: (e) => events.push(e),
      logger: silent,
    });
    try {
      const tab = await browser.open({ url: `${site.base}/`, chatId: 'c5' });
      handoff.watch('c5', tab.tabId, true, { viewerId: 'v1' });
      await vi.waitFor(() =>
        expect(events.some((e) => e.type === 'patch.browser_view.frame')).toBe(true),
      );
      await handoff.viewInput('c5', tab.tabId, { kind: 'pointer', action: 'click', x: 60, y: 40 });
      await handoff.viewInput('c5', tab.tabId, { kind: 'text', text: 'typed by hand' });
      expect(browser.driverOf(tab.tabId)).toBe('user');
      const waiting = browser.read(tab.tabId);
      waiting.catch(() => undefined);
      handoff.drive('c5', tab.tabId, 'agent');
      await expect(waiting).rejects.toBeInstanceOf(UserHandedBackError);
      const read = await browser.read(tab.tabId);
      expect(read.snapshot.find((n) => n.name === 'Name')!.value).toBe('[redacted]');
    } finally {
      handoff.dispose();
    }
  });
});
