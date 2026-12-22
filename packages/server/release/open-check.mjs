// After an install: does the app actually open?
//
//   node open-check.mjs --home DIR      (config from server.env, already in the environment)
//
// /api/healthz says the server process is up; it says nothing about whether the
// page it serves mounts. A shell and a server that disagree load the document
// fine and then throw before React renders, and the first to know was whoever
// opened the window. This signs in as a local credential and loads /app/ in a
// real headless browser through every way clients reach the server — the public
// URL (PATCH_PUBLIC_URL) and any further entrance in PATCH_OPEN_CHECK_URLS, a
// comma-separated list (the tailnet one, for example) — and waits for #root to
// hold something.
//
// Exit codes, which the installer acts on:
//   0  every entrance mounted
//   1  an entrance loaded but the app did not mount  → the installer rolls back
//   3  the check could not run (no entrance, no browser, no credential)
//      → NOT a verdict on the release; said loudly, nothing is rolled back
//
// NO FALLBACK: an entrance that cannot be reached is a failure, not a skip.

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MOUNT_TIMEOUT_MS = 20_000;
export const CREDENTIAL_KEY = 'patch.credential.v1';
export const CHECK_LABEL = 'release-check';

/** The entrances to load, from the server's environment. Pure. */
export function entrances(env) {
  const list = [];
  const add = (u) => {
    const url = String(u ?? '')
      .trim()
      .replace(/\/+$/, '');
    if (!url) return;
    if (!/^https?:\/\/[^/\s]+/.test(url)) throw new Error(`not an http(s) URL: ${url}`);
    if (!list.includes(url)) list.push(url);
  };
  add(env.PATCH_PUBLIC_URL);
  for (const u of String(env.PATCH_OPEN_CHECK_URLS ?? '').split(',')) add(u);
  return list;
}

/**
 * Load /app/ at each entrance, signed in, and say whether #root mounted.
 * `launch` returns a Playwright-shaped browser; replaced in tests.
 * Returns [{ url, ok, reason? }].
 */
export async function checkEntrances({ urls, credential, launch, timeoutMs = MOUNT_TIMEOUT_MS }) {
  const browser = await launch();
  const results = [];
  try {
    for (const url of urls) {
      const context = await browser.newContext();
      const errors = [];
      try {
        await context.addInitScript(
          ([key, jwt]) => window.localStorage.setItem(key, jwt),
          [CREDENTIAL_KEY, credential],
        );
        const page = await context.newPage();
        page.on('pageerror', (e) => errors.push(String(e.message ?? e).split('\n')[0]));
        try {
          const res = await page.goto(`${url}/app/`, { waitUntil: 'load', timeout: timeoutMs });
          if (!res || !res.ok()) {
            results.push({
              url,
              ok: false,
              reason: `GET /app/ answered ${res ? res.status() : 'nothing'}`,
            });
            continue;
          }
          await page.waitForFunction(
            () => {
              const r = document.getElementById('root');
              return !!r && r.childElementCount > 0;
            },
            undefined,
            { timeout: timeoutMs },
          );
          results.push({ url, ok: true });
        } catch (e) {
          const why = String(e.message ?? e).split('\n')[0];
          results.push({
            url,
            ok: false,
            reason: `#root never mounted (${why})${errors.length ? `; page errors: ${errors.slice(0, 3).join(' | ')}` : ''}`,
          });
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  return results;
}

async function main() {
  const i = process.argv.indexOf('--home');
  const home = i > 0 ? process.argv[i + 1] : process.env.PATCH_SERVER_HOME;
  const cannot = (msg) => {
    console.error(`OPEN CHECK COULD NOT RUN: ${msg}. The release was NOT checked.`);
    process.exit(3);
  };
  if (!home) cannot('no --home given');
  let urls;
  try {
    urls = entrances(process.env);
  } catch (e) {
    return cannot(e.message);
  }
  if (urls.length === 0)
    cannot(
      'no entrance to load: set PATCH_PUBLIC_URL (and PATCH_OPEN_CHECK_URLS for others) in server.env',
    );

  // The release's own launcher, which opens the server's sealed secrets as the server does.
  const here = fileURLToPath(new URL('.', import.meta.url));
  let credential;
  try {
    credential = execFileSync(join(here, 'patch-server'), ['credential', '--label', CHECK_LABEL], {
      env: { ...process.env, PATCH_SERVER_HOME: home },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return cannot(`could not sign in locally: ${String(e.stderr || e.message).trim()}`);
  }

  // The server's own dependencies: this file sits beside server/, in the release.
  let chromium;
  try {
    ({ chromium } = await import(
      new URL(`file://${join(here, 'server/node_modules/playwright/index.mjs')}`).href
    ));
  } catch (e) {
    return cannot(`playwright is not in this release: ${e.message}`);
  }
  let results;
  try {
    results = await checkEntrances({ urls, credential, launch: () => chromium.launch() });
  } catch (e) {
    return cannot(`no browser: ${String(e.message ?? e).split('\n')[0]}`);
  }
  for (const r of results)
    console.log(`${r.ok ? 'opens' : 'BLANK'}  ${r.url}/app/${r.ok ? '' : `  — ${r.reason}`}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
