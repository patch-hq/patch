// The agent's browser is sent only to web pages (spec/02 § Browser — Addresses): never to this host's files,
// whichever way it is asked. No real browser: what matters is what Chromium is, and is not, told to open.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { BrowserManager } from '../src/browser.js';

let root: string;
let manager: BrowserManager;
let opened: string[];
const display = process.env['DISPLAY'];

beforeEach(() => {
  process.env['DISPLAY'] = ':fake';
  root = mkdtempSync(join(tmpdir(), 'patch-browser-address-'));
  opened = [];
  const newPage = async () => ({
    on: () => undefined,
    route: async () => undefined,
    evaluate: async () => undefined,
    isClosed: () => false,
    url: () => opened.at(-1) ?? 'about:blank',
    title: async () => '',
    goto: async (url: string) => void opened.push(url),
    close: async () => undefined,
    context: () => context,
  });
  const context = {
    addInitScript: async () => undefined,
    route: async () => undefined,
    on: () => undefined,
    newPage,
    close: async () => undefined,
  };
  const chromium = {
    executablePath: () => process.execPath,
    launchPersistentContext: async () => context,
    launch: async () => ({
      on: () => undefined,
      newContext: async () => context,
      close: async () => undefined,
    }),
  };
  manager = new BrowserManager({
    root,
    runDir: join(root, 'run'),
    logger: pino({ level: 'silent' }),
    loadPlaywright: async () => ({ chromium }) as never,
  });
});

afterEach(async () => {
  await manager.dispose();
  rmSync(root, { recursive: true, force: true });
  if (display === undefined) delete process.env['DISPLAY'];
  else process.env['DISPLAY'] = display;
});

const REFUSED = /opens only http and https addresses/;

it.each([
  'file:/srv/notes.txt',
  'file:///srv/notes.txt',
  ' FI\nLE:///srv/notes.txt',
  'view-source:file:///srv/notes.txt',
  'view-source:https://example.com/',
  'filesystem:file:///srv/notes.txt',
  'chrome://settings',
  'about:version',
  'devtools://devtools/bundled/inspector.html',
  'data:text/html,x',
  'blob:https://example.com/x',
  'javascript:alert(1)',
])('never opens %j, in a new tab or an open one', async (url) => {
  await expect(manager.open({ url, profile: 'logged-out' })).rejects.toThrow(REFUSED);
  const { tabId } = await manager.open({ url: 'https://example.com/' });
  await expect(manager.navigate(tabId, 'goto', url)).rejects.toThrow(REFUSED);
  expect(opened).toEqual(['https://example.com/']);
});

it('never opens a file from the live view, a saved tab or a saved sign-in', async () => {
  const { tabId } = await manager.open({ url: 'about:blank' });
  await expect(
    manager.viewInput(tabId, { kind: 'nav', action: 'goto', url: 'file:///srv/notes.txt' }),
  ).rejects.toThrow(REFUSED);
  await expect(
    manager.stateSet(tabId, {
      origins: [{ origin: 'file:///srv/notes.txt?', localStorage: [{ name: 'a', value: 'b' }] }],
    }),
  ).rejects.toThrow(REFUSED);
  writeFileSync(
    join(root, 'tabs.json'),
    JSON.stringify({ saved: { url: 'file:///srv/notes.txt' } }),
  );
  await expect(manager.read('saved')).rejects.toThrow(REFUSED);
  expect(opened).toEqual(['about:blank']);
});

it('still opens a local server by its bare address', async () => {
  await manager.open({ url: 'localhost:3000/app' });
  expect(opened).toEqual(['http://localhost:3000/app']);
});
