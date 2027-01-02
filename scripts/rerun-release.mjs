#!/usr/bin/env node
// GitHub sometimes fails a job before its first step: its own servers did not hand over an action,
// or no machine took the job. Nothing of ours ran, so nothing is wrong with the commit, and nothing
// was published. Such a release, or Mac app, is run again, once, from the jobs that failed.
//
// Any other failure is left for someone to read. So is one with a newer run behind it, which
// carries the same commits: run again, the old one would push the newer out of the queue.
//
// Run by .github/workflows/rerun-release.yml as a release ends, or as a Mac app's last job asks.
// Needs GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY and RUN_ID.
import { isMain } from './lib/is-main.mjs';

const ranNothing = (job) =>
  job.steps.every((step) => step.name === 'Set up job' || step.conclusion === 'skipped');

/**
 * Why this run is not run again, or null if it is.
 * @param {{id: number, conclusion: string|null, run_attempt: number}} run
 * @param {{name: string, conclusion: string|null, steps: {name: string, conclusion: string|null}[]}[]} jobs
 * @param {{id: number, conclusion: string|null}[]} runs the same workflow's newest runs on main
 */
export function leftAlone(run, jobs, runs) {
  if (run.conclusion !== 'failure' || run.run_attempt !== 1) return 'not a first failure';
  const failed = jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion));
  if (failed.length === 0) return 'no job of it failed';
  const ours = failed.filter((job) => !ranNothing(job));
  if (ours.length > 0) return `${ours.map((job) => job.name).join(', ')} failed in its own steps`;
  const newer = runs.find((other) => other.id > run.id && other.conclusion !== 'cancelled');
  return newer ? `run ${newer.id} is newer and covers it` : null;
}

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, RUN_ID: id } = process.env;
  const api = async (method, path) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return method === 'GET' ? res.json() : null;
  };
  // A Mac app asks from its own last job, moments before it ends.
  let run = await api('GET', `runs/${id}`);
  for (let look = 0; run.status !== 'completed'; look++) {
    if (look === 36) throw new Error(`run ${id} was still going after three minutes`);
    await new Promise((r) => setTimeout(r, 5000));
    run = await api('GET', `runs/${id}`);
  }
  const { jobs } = await api('GET', `runs/${id}/jobs?per_page=100`);
  const { workflow_runs: runs } = await api(
    'GET',
    `workflows/${run.workflow_id}/runs?branch=main&per_page=30`,
  );
  const why = leftAlone(run, jobs, runs);
  if (why) return console.log(`left alone: ${why}`);
  await api('POST', `runs/${id}/rerun-failed-jobs`);
  console.log(`running ${id} again: GitHub failed it before any step of ours`);
}

if (isMain(import.meta.url)) await main();
