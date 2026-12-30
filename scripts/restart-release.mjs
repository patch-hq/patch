#!/usr/bin/env node
// Releases run one at a time. A commit that lands just after one has started would wait for all of
// it and then take as long again; so a release still in its first minutes is cancelled, and the one
// waiting, which holds its commits and the new one, starts at once. Nothing is lost: a cancelled
// release has published nothing, and the next tests and builds everything again.
//
// The minutes count from where the row of restarts began, so a stream of merges cannot keep
// releases from finishing. Run by .github/workflows/restart-release.yml on each push to main.
// Needs GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY and GITHUB_SHA.
import { isMain } from './lib/is-main.mjs';

/** Replayed on two days of merges, 6 did best: fewer left more waiting, more threw away more work. */
export const RESTART_MINUTES = 6;
/** This job can itself wait for a runner. A release this far on is left to finish. */
export const TOO_LATE_MINUTES = 9;

/**
 * The release to cancel so that this commit's can start, or null.
 * @param {{id: number, head_sha: string, status: string, conclusion: string|null, event: string,
 *   created_at: string, updated_at: string}[]} runs release.yml's newest runs on main
 * @param {string} sha the commit that just landed
 * @param {number} now
 */
export function toCancel(runs, sha, now) {
  const byAge = [...runs].sort((a, b) => a.id - b.id);
  // `pending` is a run held back by the one before it.
  const mine = byAge.find(
    (r) => r.head_sha === sha && r.event === 'push' && r.status === 'pending',
  );
  if (!mine) return null;
  const running = byAge.find(
    (r) => r.id < mine.id && r.status !== 'completed' && r.status !== 'pending',
  );
  if (!running || running.event !== 'push') return null;

  // The row began when the last release that was not cancelled ended, or with the first push after it.
  const ended = byAge.findLast(
    (r) => r.id < running.id && r.status === 'completed' && r.conclusion !== 'cancelled',
  );
  if (!ended) return null;
  const first = byAge.find((r) => r.id > ended.id);
  const began = Math.max(Date.parse(ended.updated_at), Date.parse(first.created_at));
  const landed = Date.parse(mine.created_at);
  if (landed - began > RESTART_MINUTES * 60_000 || now - began > TOO_LATE_MINUTES * 60_000)
    return null;
  return running;
}

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
  const api = async (method, path) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    });
    // 409: it has finished, or is being cancelled already.
    if (!res.ok && !(method === 'POST' && res.status === 409)) {
      throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    }
    return method === 'GET' ? res.json() : null;
  };
  const wait = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000));

  const { workflow_runs: runs } = await api(
    'GET',
    'workflows/release.yml/runs?branch=main&per_page=50',
  );
  const old = toCancel(runs, sha, Date.now());
  if (!old) return console.log('no release to restart');
  console.log(
    `cancelling the release of ${old.head_sha.slice(0, 9)}, so that ${sha.slice(0, 9)} starts now`,
  );

  // GitHub sometimes loses a cancellation, so it is asked again. A job cancelled
  // just as a machine picks it up can also stay "running" for five minutes with
  // nothing in it, so from the second time of asking the cancel is a forced one.
  for (let look = 0; ; look++) {
    if (look % 4 === 0)
      await api('POST', `runs/${old.id}/${look === 0 ? 'cancel' : 'force-cancel'}`);
    await wait(5);
    if ((await api('GET', `runs/${old.id}`)).status === 'completed') break;
    if (look === 83)
      throw new Error(
        `release run ${old.id} was still running seven minutes after it was cancelled`,
      );
  }
  // The Mac app it started waits for a release that will not come.
  const { workflow_runs: apps } = await api('GET', 'workflows/mac-app.yml/runs?per_page=20');
  for (const app of apps) {
    if (app.status === 'completed' || app.display_title !== `mac app ${old.head_sha}`) continue;
    console.log(`cancelling its Mac app, run ${app.id}`);
    await api('POST', `runs/${app.id}/cancel`);
  }
}

if (isMain(import.meta.url)) await main();
