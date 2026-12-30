#!/usr/bin/env node
// Starts the full tests on main's newest commit, about once an hour. Run by
// .github/workflows/start-full-tests.yml after each merge: when it is too soon for another run it
// waits until it is not, so the last commit before a quiet spell is tested too.
// Needs GITHUB_TOKEN (actions: write) and GITHUB_REPOSITORY.
import { isMain } from './lib/is-main.mjs';

export const APART_MINUTES = 50;

/**
 * How many minutes until they should start: 0 is now, null not at all.
 * @param {{head_sha: string, status: string, conclusion: string|null, created_at: string}[]} runs
 *   full-tests.yml's newest runs on main
 * @param {string} sha main's newest commit
 * @param {number} now
 */
export function minutesUntil(runs, sha, now) {
  const counted = runs.filter((r) => r.conclusion !== 'cancelled');
  if (counted.some((r) => r.head_sha === sha)) return null;
  const last = Math.max(0, ...counted.map((r) => Date.parse(r.created_at)));
  const left = Math.ceil(APART_MINUTES - (now - last) / 60_000);
  if (left > 0) return left;
  // One that is still going after all that time is not run beside.
  return counted.some((r) => r.status !== 'completed') ? 5 : 0;
}

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
  const api = async (method, path, body) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return method === 'GET' ? res.json() : null;
  };
  const wait = (minutes) => new Promise((r) => setTimeout(r, minutes * 60_000));
  const workflow = 'actions/workflows/full-tests.yml';
  for (;;) {
    // Read again each time: more may have landed meanwhile.
    const { object } = await api('GET', 'git/ref/heads/main');
    const { workflow_runs: runs } = await api('GET', `${workflow}/runs?branch=main&per_page=30`);
    const minutes = minutesUntil(runs, object.sha, Date.now());
    if (minutes === null) return console.log(`they have run on ${object.sha.slice(0, 9)}`);
    if (minutes === 0) {
      await api('POST', `${workflow}/dispatches`, { ref: 'main' });
      console.log(`started on main, at ${object.sha.slice(0, 9)} or newer`);
      // Until the list has it, the next look would start another.
      await wait(1);
      continue;
    }
    console.log(`${object.sha.slice(0, 9)} is tested in ${minutes} minutes`);
    await wait(minutes);
  }
}

if (isMain(import.meta.url)) await main();
