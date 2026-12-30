#!/usr/bin/env node
// Starts the full tests on main's newest commit, about once an hour. Run by
// .github/workflows/start-full-tests.yml, which asks more often than that.
// Needs GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY and GITHUB_SHA.
import { isMain } from './lib/is-main.mjs';

/** A quarter-hourly question answered yes from here on starts a run about every hour. */
export const APART_MINUTES = 50;

/**
 * Why not to start one now, or null.
 * @param {{head_sha: string, status: string, conclusion: string|null, created_at: string}[]} runs
 *   full-tests.yml's newest runs on main
 * @param {string} sha main's newest commit
 * @param {number} now
 */
export function whyNot(runs, sha, now) {
  const counted = runs.filter((r) => r.conclusion !== 'cancelled');
  if (counted.some((r) => r.status !== 'completed')) return 'they are running';
  if (counted.some((r) => r.head_sha === sha)) return `they have run on ${sha.slice(0, 9)}`;
  const last = Math.max(0, ...counted.map((r) => Date.parse(r.created_at)));
  const ago = Math.floor((now - last) / 60_000);
  return ago < APART_MINUTES ? `they last started ${ago} minutes ago` : null;
}

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
  const api = async (method, path, body) => {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/full-tests.yml/${path}`,
      {
        method,
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
        body: body && JSON.stringify(body),
      },
    );
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return method === 'GET' ? res.json() : null;
  };
  const { workflow_runs: runs } = await api('GET', 'runs?branch=main&per_page=30');
  const why = whyNot(runs, sha, Date.now());
  if (why) return console.log(`not started: ${why}`);
  await api('POST', 'dispatches', { ref: 'main' });
  console.log(`started on main, at ${sha.slice(0, 9)} or newer`);
}

if (isMain(import.meta.url)) await main();
