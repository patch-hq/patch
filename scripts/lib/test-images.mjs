// Docker images built for tests. Each has one fixed tag, and exists only while it is in use.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';

/** Run a command on this terminal; throws unless it succeeds. */
export async function run(cmd, args, options = {}) {
  await succeeded(spawn(cmd, args, { stdio: 'inherit', ...options }), cmd, args);
}

async function succeeded(child, cmd, args) {
  const [code, killedBy] = await once(child, 'close');
  if (code === 0) return;
  throw new Error(`${cmd} ${args.slice(0, 2).join(' ')} failed (${killedBy ?? `exit ${code}`})`);
}

/** The commit or stash-style commit holding every git-tracked file as it is on disk now. */
export function trackedTree(root) {
  return execFileSync('git', ['stash', 'create'], { cwd: root, encoding: 'utf8' }).trim() || 'HEAD';
}

/** Build `tag` from the git-tracked files only, replacing the copy a killed run left behind. */
export async function buildTestImage({ root, dockerfile, tag, buildArgs = {}, signal }) {
  await removeTestImage(tag);
  const args = ['build', '-f', dockerfile, '-t', tag];
  for (const [name, value] of Object.entries(buildArgs))
    args.push('--build-arg', `${name}=${value}`);
  const archiveArgs = ['archive', '--format=tar', trackedTree(root)];
  const archive = spawn('git', archiveArgs, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    signal,
  });
  const build = spawn('docker', [...args, '-'], { stdio: ['pipe', 'inherit', 'inherit'], signal });
  await Promise.all([
    succeeded(build, 'docker', args),
    succeeded(archive, 'git', archiveArgs),
    pipeline(archive.stdout, build.stdin),
  ]);
}

export async function removeTestImage(tag) {
  const found = execFileSync('docker', ['image', 'ls', '-q', tag], { encoding: 'utf8' }).trim();
  if (found) await run('docker', ['image', 'rm', tag], { stdio: ['ignore', 'ignore', 'inherit'] });
}

/** Aborts when this process is asked to stop, so what it started is cleaned up first. */
export function stopSignal() {
  const stop = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort());
  return stop.signal;
}
