import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { envWithoutGitStub } from './git-presence.js';
import { newTurnTag, TURN_TAG_ENV, killTagged } from './turnTag.js';
import { inWorkSlice } from './workSlice.js';
import { claudeStderrLogPath, noteClaudeProcess, openClaudeStderrLog } from './claudeStderrLog.js';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';

/** What a resumed chat needs from the user's own Claude config dir. */
const USER_CONFIG_ENTRIES = [
  'skills',
  'agents',
  'commands',
  'plugins',
  'settings.json',
  'CLAUDE.md',
  '.credentials.json',
];

/**
 * Each chat runs under its own `CLAUDE_CONFIG_DIR`
 * (`~/.patch/chats/<id>/claude`), holding only its transcript — so none of the
 * user's own skills, agents, commands or settings would load. Link them in
 * from the real config dir, and the credentials file if there is one. A no-op
 * when the config dir is the real one. Throws on a failed link: a chat
 * silently missing its skills is the bug this exists to prevent.
 */
export function linkUserConfigIntoChatDir(
  env: SpawnOptions['env'],
  realDir: string = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude'),
): void {
  const dir = env['CLAUDE_CONFIG_DIR'];
  if (dir === undefined || dir === realDir) return;
  mkdirSync(dir, { recursive: true });
  for (const name of USER_CONFIG_ENTRIES) {
    const src = join(realDir, name);
    const dest = join(dir, name);
    if (!existsSync(src)) continue;
    try {
      lstatSync(dest);
      continue; // already there
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    symlinkSync(src, dest);
  }
}

/**
 * Mark the chat's working folder trusted in its own `.claude.json`. Claude
 * Code ignores a project's `permissions.allow` until the folder is trusted,
 * and the chat's private config dir starts with no trusted folders — so
 * pre-approved permissions would still prompt. Picking the folder for a chat
 * is the trust decision. A no-op when the config dir is the real one (the
 * user's own trust choices stand). Throws on an unreadable config: silently
 * skipping it brings the prompts back with no clue why.
 */
export function trustFolderInChatConfig(
  env: SpawnOptions['env'],
  cwd: string | undefined,
  realDir: string = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude'),
): void {
  const dir = env['CLAUDE_CONFIG_DIR'];
  if (dir === undefined || dir === realDir || cwd === undefined) return;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '.claude.json');
  const cfg: Record<string, unknown> = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
    : {};
  const projects = (cfg['projects'] ?? {}) as Record<string, Record<string, unknown>>;
  if (projects[cwd]?.['hasTrustDialogAccepted'] === true) return;
  projects[cwd] = { ...projects[cwd], hasTrustDialogAccepted: true };
  cfg['projects'] = projects;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  renameSync(tmp, file);
}

/**
 * Spawn the Claude Code process as the leader of its own process group, and
 * reap the whole group when it goes.
 *
 * The SDK's default spawn signals only the `claude` pid. Everything claude
 * started (MCP servers, `npm exec` wrappers, browsers) is a child of it, and
 * outlives a SIGTERM'd or crashed parent as an orphan under init — which is
 * how finished chats kept ~500MB of processes each. In its own group, one
 * `kill(-pgid)` takes the lot, and the group is swept again once claude has
 * exited, for children that were still running when it went.
 */
export function spawnClaudeInGroup(
  opts: SpawnOptions,
  onRefused?: (message: string) => void,
  onPid?: (pid: number | undefined) => void,
): SpawnedProcess {
  linkUserConfigIntoChatDir(opts.env);
  trustFolderInChatConfig(opts.env, opts.cwd);
  const turnTag = newTurnTag();
  const launch = inWorkSlice(opts.command, opts.args);
  // claude's stderr and its exit are kept: a process that ends mid-turn
  // without a result otherwise leaves nothing to say why.
  const stderrLog = claudeStderrLogPath(opts.env);
  const stderrFd = openClaudeStderrLog(stderrLog);
  let child: ChildProcessByStdio<Writable, Readable, null>;
  try {
    child = spawn(launch.command, launch.args, {
      cwd: opts.cwd,
      env: {
        ...envWithoutGitStub(opts.env, join(homedir(), '.patch', 'no-git-shim')),
        [TURN_TAG_ENV]: turnTag,
      },
      stdio: ['pipe', 'pipe', stderrFd],
      detached: true,
      windowsHide: true,
    }) as ChildProcessByStdio<Writable, Readable, null>;
  } finally {
    closeSync(stderrFd);
  }
  const pgid = child.pid;
  noteClaudeProcess(stderrLog, `spawned claude pid ${pgid ?? '?'}`);
  onPid?.(pgid);
  const killGroup = (signal: NodeJS.Signals): boolean => {
    if (pgid === undefined) return child.kill(signal);
    try {
      process.kill(-pgid, signal);
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') return false;
      if (code === 'EPERM') {
        confirmRefusal(-pgid, signal, REFUSAL_RECHECK_MS, onRefused);
        return true;
      }
      throw e;
    }
  };
  // A stop must end the turn now, like Ctrl-C on a command. SIGTERM lets claude
  // and whatever it runs wind down, but anything that ignores it (a trapped
  // shell, a hung tool) would keep the turn alive; after a short grace the
  // whole group is killed outright.
  let killTimer: NodeJS.Timeout | undefined;
  const onAbort = (): void => {
    killGroup('SIGTERM');
    killTimer ??= setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killGroup('SIGKILL');
    }, ABORT_KILL_GRACE_MS);
  };
  if (opts.signal.aborted) onAbort();
  else opts.signal.addEventListener('abort', onAbort, { once: true });
  // A write to a claude that has died is reported by its exit, not as a host crash.
  child.stdin.on('error', () => undefined);
  child.once('exit', (code, signal) => {
    // Ended so the SDK drops a late write quietly instead of throwing
    // "Cannot write to terminated process" once `exitCode` is set.
    child.stdin.end();
    noteClaudeProcess(
      stderrLog,
      `claude pid ${pgid ?? '?'} exited code=${code ?? 'null'} signal=${signal ?? 'null'}${opts.signal.aborted ? ' (turn aborted)' : ''}`,
    );
    clearTimeout(killTimer);
    opts.signal.removeEventListener('abort', onAbort);
    // Whatever claude left behind is in its group: sweep it.
    killGroup('SIGKILL');
    killTagged(turnTag);
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    get killed() {
      return child.killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    kill: killGroup,
    on: child.on.bind(child) as SpawnedProcess['on'],
    once: child.once.bind(child) as SpawnedProcess['once'],
    off: child.off.bind(child) as SpawnedProcess['off'],
  };
}

/** How long an aborted claude gets to exit on SIGTERM before its group is SIGKILLed. */
export const ABORT_KILL_GRACE_MS = 1500;

const REFUSAL_RECHECK_MS = [50, 250, 1000];

/**
 * macOS answers EPERM, not ESRCH, when every process left in the group is
 * already dying: SIGKILL a group, signal it again before the kernel has
 * reaped it, and the second kill is "refused". That is not a refusal, and
 * throwing it took the whole host down mid-turn on every chat end. So an
 * EPERM is signalled again after a pause: ESRCH then means it was the dying
 * group, and an EPERM that persists is a real refusal, which is reported —
 * the group's processes may still be running — rather than swallowed: to the
 * log always, and to `onRefused` (the chat it belongs to) when one is given.
 */
export function confirmRefusal(
  target: number,
  signal: NodeJS.Signals,
  waits: readonly number[] = REFUSAL_RECHECK_MS,
  onRefused?: (message: string) => void,
): void {
  const [wait, ...rest] = waits;
  setTimeout(() => {
    try {
      process.kill(target, signal);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') return;
      if (code === 'EPERM' && rest.length > 0) {
        return confirmRefusal(target, signal, rest, onRefused);
      }
      const message = `claude process group ${-target}: ${signal} refused (${code}); its processes may still be running`;
      console.error(message);
      onRefused?.(message);
    }
  }, wait).unref();
}
