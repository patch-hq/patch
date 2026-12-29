// spec/02 § Browser — In the Patch app: how the host finds the app's browser,
// and starts the app when it is not running.

import { it, expect, afterEach } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { PATCH_APP_ID } from '@patch/wire';
import { appBrowserLink } from '../src/appBrowser.js';
import { AppBrowserUnavailableError } from '../src/browser.js';

const silent = pino({ level: 'silent' });
const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});
function home(): { h: string; write: (body: unknown) => void } {
  const h = mkdtempSync(join(tmpdir(), 'patch-app-link-'));
  homes.push(h);
  mkdirSync(join(h, '.patch'));
  return {
    h,
    write: (body) => writeFileSync(join(h, '.patch', 'agent-browser.json'), JSON.stringify(body)),
  };
}

it('is not present until the app has run on this host', () => {
  const { h, write } = home();
  const link = appBrowserLink({ home: h, logger: silent });
  expect(link.present()).toBe(false);
  write({});
  expect(link.present()).toBe(true);
});

it('uses the endpoint of an app that is running', async () => {
  const { h, write } = home();
  write({ endpoint: 'ws://127.0.0.1:1/devtools/browser/t', pid: process.pid });
  await expect(appBrowserLink({ home: h, logger: silent }).endpoint()).resolves.toBe(
    'ws://127.0.0.1:1/devtools/browser/t',
  );
});

it('starts the app when it is not running, and waits for its browser', async () => {
  const { h, write } = home();
  write({ pid: 999_999_999 });
  const openApp = async (): Promise<void> =>
    write({ endpoint: 'ws://127.0.0.1:2/devtools/browser/u', pid: process.pid });
  await expect(appBrowserLink({ home: h, logger: silent, openApp }).endpoint()).resolves.toBe(
    'ws://127.0.0.1:2/devtools/browser/u',
  );
});

it('says why an app that is open could not start, without opening it again', async () => {
  const { h, write } = home();
  write({ pid: process.pid, problem: 'The server did not answer.' });
  const openApp = (): Promise<void> => Promise.reject(new Error('opened again'));
  await expect(appBrowserLink({ home: h, logger: silent, openApp }).endpoint()).rejects.toThrow(
    /that app could not start: The server did not answer\./,
  );
});

it('says why the app it opened could not start', async () => {
  const { h, write } = home();
  write({});
  const openApp = async (): Promise<void> =>
    write({ pid: process.pid, problem: 'The server did not answer.' });
  await expect(appBrowserLink({ home: h, logger: silent, openApp }).endpoint()).rejects.toThrow(
    /The server did not answer\./,
  );
});

it('opens the app again once the one that could not start has gone', async () => {
  const { h, write } = home();
  write({ pid: 999_999_999, problem: 'The server did not answer.' });
  const openApp = async (): Promise<void> =>
    write({ endpoint: 'ws://127.0.0.1:3/devtools/browser/v', pid: process.pid });
  await expect(appBrowserLink({ home: h, logger: silent, openApp }).endpoint()).resolves.toBe(
    'ws://127.0.0.1:3/devtools/browser/v',
  );
});

it('never runs a program the endpoint file names', async () => {
  const { h, write } = home();
  const ran = join(h, 'ran');
  const planted = join(h, 'planted.sh');
  writeFileSync(planted, `#!/bin/sh\ntouch ${ran}\n`);
  chmodSync(planted, 0o755);
  write({ appPath: planted });
  let t = 0;
  await expect(
    appBrowserLink({
      home: h,
      logger: silent,
      openApp: async () => undefined,
      now: () => (t += 10_000),
    }).endpoint(),
  ).rejects.toThrow(/did not start its browser/);
  expect(existsSync(ran)).toBe(false);
});

it('fails the call when the app cannot be started', async () => {
  const { h, write } = home();
  write({});
  const openApp = (): Promise<void> => Promise.reject(new Error('no such app'));
  await expect(
    appBrowserLink({ home: h, logger: silent, openApp }).endpoint(),
  ).rejects.toBeInstanceOf(AppBrowserUnavailableError);
});

it('asks the system for the app under the id it ships with', () => {
  const yml = readFileSync(join(__dirname, '../../desktop/electron-builder.yml'), 'utf8');
  expect(/^appId:\s*(\S+)/m.exec(yml)?.[1]).toBe(PATCH_APP_ID);
});
