// Does the app open? CI runs this against a server it has just installed:
//
//   node scripts/open-check.mjs --home DIR --url URL --seed FILE [--timeout MS]
//
// /api/healthz says the server process is up; it says nothing about whether the page it serves
// runs. This signs in as a local credential and loads /app/ in a real headless browser, then waits
// for what only the signed-in app renders: its navigation, its main pane and the chat that
// update-proof.mjs seeded (FILE is its seed file), listed in the sidebar, which also shows the app
// read its data. It fails on an uncaught error, and on the app's own error page, which replaces the
// app when a component throws while rendering, looking again once the chat is listed. The loading
// splash in #root is not the app, so a child of #root proves nothing.
//
// Anything that stops the check from reaching a verdict is a failure too.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    home: { type: 'string' },
    url: { type: 'string' },
    seed: { type: 'string' },
    timeout: { type: 'string', default: '20000' },
  },
});
const timeout = Number(values.timeout);

function fail(why) {
  console.error(`The app did not open: ${why}`);
  process.exit(1);
}

/**
 * The server's local-admin secret. A server updated from a release that kept it in plain still
 * has the file; a fresh install has only the sealed copy, which its own release prints.
 */
function localAdminSecret(home) {
  const plain = join(home, 'data', 'local-admin.token');
  if (existsSync(plain)) return readFileSync(plain, 'utf8').trim();
  return execFileSync(join(home, 'current', 'patch-server'), ['local-secret'], {
    env: { ...process.env, PATCH_SERVER_HOME: home },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

// What the page says when it is decided: a problem, or that the app is showing.
function appState(chatId) {
  const uncaught = window.__uncaught;
  if (uncaught.length) return { problem: `uncaught error: ${uncaught[0]}` };
  const crashed = document.querySelector('main[role="alert"]');
  if (crashed) {
    return {
      problem: `the app is showing its error page: ${crashed.querySelector('h2')?.textContent}`,
    };
  }
  const shown = (selector) =>
    [...document.querySelectorAll(selector)].some((e) => e.getClientRects().length > 0);
  return shown('nav') && shown('main') && shown(`a[href*="${chatId}"]`) ? { opened: true } : false;
}

async function main() {
  const { home, url, seed } = values;
  if (!home || !url || !seed) fail('usage: open-check.mjs --home DIR --url URL --seed FILE');
  const { chatId } = JSON.parse(readFileSync(seed, 'utf8'));

  const token = localAdminSecret(home);
  const signIn = await fetch(`${url}/api/auth/local/credential`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-patch-local-admin': token },
    body: JSON.stringify({ label: 'release-check' }),
  });
  if (!signIn.ok) fail(`signing in locally answered ${signIn.status}`);
  const { credential } = await signIn.json();

  // The release's own browser library, the one whose Chromium the job installed.
  const { chromium } = await import(join(home, 'current/server/node_modules/playwright/index.mjs'));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.addInitScript(
      ([key, jwt]) => {
        localStorage.setItem(key, jwt);
        window.__uncaught = [];
        const note = (e) =>
          window.__uncaught.push(
            String(e.error?.message ?? e.reason?.message ?? e.reason ?? e.message),
          );
        addEventListener('error', note);
        addEventListener('unhandledrejection', note);
      },
      ['patch.credential.v1', credential],
    );
    const page = await context.newPage();
    const res = await page.goto(`${url}/app/`, { waitUntil: 'load', timeout });
    if (!res.ok()) fail(`GET /app/ answered ${res.status()}`);
    try {
      await page.waitForFunction(appState, chatId, { timeout });
    } catch {
      const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 100);
      fail(
        `no navigation, main pane and seeded chat within ${timeout} ms; the page says "${text}"`,
      );
    }
    const state = await page.evaluate(appState, chatId);
    if (!state.opened) fail(state.problem ?? 'the app went away after it showed');
    console.log(`The app opens: ${url}/app/`);
  } finally {
    await browser.close();
  }
}

await main().catch((e) => fail(String(e.message ?? e).split('\n')[0]));
