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

import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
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

/** How this process reaches the server on its own machine, for minting the credential. Pure. */
export function localTarget(env) {
  if (env.PATCH_SOCKET) return { socketPath: env.PATCH_SOCKET };
  const host = !env.HOST || env.HOST === '0.0.0.0' || env.HOST === '::' ? '127.0.0.1' : env.HOST;
  return { host, port: Number(env.PORT) };
}

export const MIGRATION_STALL_MS = 600_000;

/** One GET of /api/healthz on the server's own machine: the parsed body, or null when nothing answers. */
export function readHealth(target) {
  return new Promise((resolve) => {
    const req = request(
      { ...target, path: '/api/healthz', method: 'GET', timeout: 5_000 },
      (res) => {
        let s = '';
        res.on('data', (d) => (s += d));
        res.on('end', () => {
          try {
            resolve(JSON.parse(s));
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

/**
 * Waits while the server is moving its records onto the database (it answers /api/healthz with `migrating` and
 * nothing else), for as long as its progress advances. Resolves once it is serving; rejects if the progress
 * stood still for `stallMs`. `health`, `now` and `sleep` are replaced in tests.
 */
export async function waitUntilServing(
  target,
  {
    stallMs = MIGRATION_STALL_MS,
    health = readHealth,
    now = Date.now,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    log = (m) => console.log(m),
  } = {},
) {
  let last = null;
  let changedAt = now();
  for (;;) {
    const body = await health(target);
    const m = body?.migrating;
    if (!m) return;
    const token = [m.phase, m.chatsDone, m.chatsTotal, m.tick].join(':');
    if (token !== last) {
      if (last === null || last.split(':')[0] !== m.phase)
        log(
          `open check: waiting for the server to migrate records (${m.phase}: ${m.chatsDone} of ${m.chatsTotal})`,
        );
      last = token;
      changedAt = now();
    } else if (now() - changedAt >= stallMs) {
      throw new Error(
        `the server is migrating records but made no progress for ${Math.round(stallMs / 1000)}s (${token})`,
      );
    }
    await sleep(1_000);
  }
}

function mintCredential(target, adminToken) {
  const body = JSON.stringify({ label: CHECK_LABEL });
  return new Promise((resolve, reject) => {
    const req = request(
      {
        ...target,
        path: '/api/auth/local/credential',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-patch-local-admin': adminToken,
        },
        timeout: 10_000,
      },
      (res) => {
        let s = '';
        res.on('data', (d) => (s += d));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return reject(
              new Error(`credential request answered ${res.statusCode}: ${s.slice(0, 200)}`),
            );
          }
          try {
            resolve(JSON.parse(s).credential);
          } catch {
            reject(
              new Error(
                `credential request answered something that is not JSON: ${s.slice(0, 200)}`,
              ),
            );
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('credential request timed out')));
    req.on('error', reject);
    req.end(body);
  });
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

  try {
    await waitUntilServing(localTarget(process.env), {
      stallMs: Number(process.env.PATCH_MIGRATION_STALL_SECONDS ?? 600) * 1000,
    });
  } catch (e) {
    return cannot(e.message);
  }

  const tokenFile = join(home, 'data', 'local-admin.token');
  if (!existsSync(tokenFile)) cannot(`${tokenFile} does not exist`);
  let credential;
  try {
    credential = await mintCredential(
      localTarget(process.env),
      readFileSync(tokenFile, 'utf8').trim(),
    );
  } catch (e) {
    return cannot(`could not sign in locally: ${e.message}`);
  }

  // The server's own dependencies: this file sits beside server/, in the release.
  const here = fileURLToPath(new URL('.', import.meta.url));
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
