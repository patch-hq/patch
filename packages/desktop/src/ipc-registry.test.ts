// Who may call into the main process — spec/05 § Calls from a page into the app.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIpcRegistry, refusal, type Admission } from './ipc-registry';

const APP: Admission = { rule: 'app', home: 'patch://app/app/' };
const SETUP: Admission = { rule: 'setup', home: 'file:///Applications/Patch.app/setup.html' };
const appPage = { url: 'patch://app/app/chats/abc', topFrame: true, window: APP };
const setupPage = { url: `${SETUP.home}#move`, topFrame: true, window: SETUP };

test("the top frame of an app window on the app's own origin may call an app channel", () => {
  assert.equal(refusal('app', appPage), null);
  assert.equal(
    refusal('app', {
      url: 'http://localhost:5173/app/menubar',
      topFrame: true,
      window: { rule: 'app', home: 'http://localhost:5173/app/' },
    }),
    null,
  );
});

test('a frame inside the page is refused', () => {
  assert.match(refusal('app', { ...appPage, topFrame: false })!, /frame inside the page/);
});

test('a top frame on a foreign origin is refused', () => {
  for (const url of [
    'https://example.com/app/',
    'patch://other/app/',
    'data:text/html,<p>x</p>',
    'file:///Applications/Patch.app/setup.html',
    'about:blank',
    '',
  ]) {
    assert.match(refusal('app', { ...appPage, url })!, /not the app window's own/, url);
  }
});

test('a window the app never admitted is refused', () => {
  assert.match(refusal('app', { ...appPage, window: undefined })!, /never admitted/);
});

test('a frame that has gone is refused', () => {
  assert.match(refusal('app', { ...appPage, url: null })!, /gone/);
});

test('the setup window may call setup channels only from the bundled setup page', () => {
  assert.equal(refusal('setup', setupPage), null);
  for (const url of ['file:///tmp/setup.html', 'patch://app/app/', 'https://example.com/']) {
    assert.match(refusal('setup', { ...setupPage, url })!, /not the setup window's own/, url);
  }
});

test('an app window cannot call a setup channel, nor the setup window an app channel', () => {
  assert.match(refusal('setup', appPage)!, /it is the app window/);
  assert.match(refusal('app', setupPage)!, /it is the setup window/);
});

type Fn = (e: unknown, ...args: unknown[]) => unknown;

function harness() {
  const handlers = new Map<string, Fn>();
  const listeners = new Map<string, Fn>();
  const warnings: string[] = [];
  const registry = createIpcRegistry(
    {
      handle: (channel, fn) => void handlers.set(channel, fn as Fn),
      on: (channel, fn) => (listeners.set(channel, fn as Fn), undefined as never),
      removeHandler: (channel) => void handlers.delete(channel),
      removeListener: (channel) => (listeners.delete(channel), undefined as never),
    },
    (m) => warnings.push(m),
  );
  const event = (url: string, admit: boolean) => {
    const mainFrame = { url };
    const sender = { mainFrame };
    if (admit) registry.admit(sender, 'app', APP.home);
    return { sender, senderFrame: mainFrame, returnValue: undefined as unknown };
  };
  return { registry, handlers, listeners, warnings, event };
}

test('a refused invoke rejects naming the channel, and the handler never runs', () => {
  const h = harness();
  let ran = 0;
  h.registry.handle('patch:open-path', 'app', () => ++ran);
  const handler = h.handlers.get('patch:open-path')!;
  assert.equal(handler(h.event('patch://app/app/', true)), 1);
  assert.throws(() => handler(h.event('https://example.com/', true)), /patch:open-path refused/);
  assert.throws(() => handler(h.event('patch://app/app/', false)), /patch:open-path refused/);
  assert.equal(ran, 1);
  assert.equal(h.warnings.length, 2);
  assert.match(h.warnings[0]!, /patch:open-path refused.*sender https:\/\/example\.com\//);
});

test('a refused send is dropped and logged', () => {
  const h = harness();
  let ran = 0;
  h.registry.on('patch:request-raise', 'app', () => void ++ran);
  const listener = h.listeners.get('patch:request-raise')!;
  listener(h.event('patch://app/app/', true));
  listener(h.event('https://example.com/', true));
  assert.equal(ran, 1);
  assert.match(h.warnings[0]!, /patch:request-raise refused.*sender https:\/\/example\.com\//);
});

test('a refused sendSync is answered null rather than left to block the page', () => {
  const h = harness();
  h.registry.sync('patch:shell-version', 'app', () => '1.2.3');
  const listener = h.listeners.get('patch:shell-version')!;
  const own = h.event('patch://app/app/', true);
  listener(own);
  assert.equal(own.returnValue, '1.2.3');
  const foreign = h.event('data:text/html,x', true);
  foreign.returnValue = 'unset';
  listener(foreign);
  assert.equal(foreign.returnValue, null);
  assert.equal(h.warnings.length, 1);
});

test('the remover a registration returns takes the channel away', () => {
  const h = harness();
  h.registry.handle('patch:setup:default-name', 'setup', () => 'x')();
  h.registry.on('patch:setup:move', 'setup', () => undefined)();
  assert.equal(h.handlers.size + h.listeners.size, 0);
});

test('ipcMain is touched nowhere but the registry: main.ts only hands it over', () => {
  const src = join(__dirname);
  const files = (readdirSync(src, { recursive: true }) as string[]).filter(
    (f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f) && f !== 'ipc-registry.ts',
  );
  assert.ok(files.includes('main.ts'));
  for (const file of files) {
    const uses = readFileSync(join(src, file), 'utf8').match(/\bipcMain\b.*/g) ?? [];
    const allowed = file === 'main.ts' ? ['ipcMain,', 'ipcMain);'] : [];
    assert.deepEqual(uses, allowed, `${file} reaches ipcMain directly`);
  }
});
