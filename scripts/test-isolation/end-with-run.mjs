// Ends whatever a test run left behind once the run is over: started detached by
// `isolate()` with a pipe from the run's process on its stdin. The pipe closes when
// that process goes, however it goes (a run that finishes, one cut off by a
// timeout, one SIGKILLed), and then every process still carrying the run's folder
// in its environment is killed: vitest workers, browsers and Xvfb that left the
// run's process group would otherwise outlive it (24 Dec: one cut-off run's
// workers, Chromes and Xvfb ran on for 80 minutes).
//
// Reads /proc, so Linux only; elsewhere the run's own teardown is all there is.
//
// Usage: end-with-run.mjs <env name> <value>

import { readdirSync, readFileSync } from 'node:fs';

const [name, value] = process.argv.slice(2);
if (!name || !value) {
  console.error('end-with-run: usage: end-with-run.mjs <env name> <value>');
  process.exit(64);
}

process.stdin.resume();
process.stdin.on('error', () => undefined);
process.stdin.on('close', () => {
  const needle = `${name}=${value}`;
  let pids = [];
  try {
    pids = readdirSync('/proc').filter((p) => /^\d+$/.test(p));
  } catch {
    process.exit(0);
  }
  for (const pid of pids.map(Number)) {
    if (pid === process.pid) continue;
    try {
      if (!readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(needle)) continue;
      process.kill(pid, 'SIGKILL');
    } catch {
      // Exited while being looked at, or not this user's to read.
    }
  }
  process.exit(0);
});
