// The chat's process runner (spec/02 § Turns outlive the host).
//
// A chat's `claude` process used to be a child of the host, talking over pipes
// the host held. When the host went — a self-update, `launchctl kickstart`, a
// systemd restart — those pipes closed and its work died with it, which is why
// an update had to wait for a moment when nothing on the host was mid-turn.
//
// This process sits between the two. The host starts it detached (its own
// session, so neither launchd's process-group kill nor the host's own exit
// reaches it), hands it the spawn spec on stdin, and from then on talks to it
// over a unix socket in the turn's directory. It owns claude's stdio, so
// claude keeps running whether or not a host is connected, and it writes
// everything claude says to `out.jsonl` and everything said to claude to
// `in.jsonl`. A host that restarts reattaches, reads both, and carries on from
// where the last one stopped (`durableTurn.ts`).
//
// It is deliberately small and imports nothing from the host: it is started
// once per agent process and lives as long as that process does.
//
// Files in the turn directory:
//   runner.json   { pid, claudePid, script }    written once claude is spawned
//   out.jsonl     claude's stdout, one JSON line per record, append-only
//   in.jsonl      every line written to claude's stdin, append-only
//   exit.json     { code, signal }               written when claude has exited
//   s             the unix socket
//
// The runner's stdout says one thing, RUNNER_READY, once the socket is up: until then the host that started it
// waits however long a busy machine takes, and a runner that exits first never got there.
//
// out.jsonl is the single record of what claude said, and the host reads it by
// byte offset (`outReader.ts`). The socket carries only what is said TO the
// runner: `in {line}`, `end`, `kill {signal}`. To the host it sends one frame,
// `more`, meaning there is more on disk to read (out.jsonl grew, or exit.json
// now exists).
//
// Any process of this user can open the socket, so the first frame has to be
// `host {key}` with the key the spawn spec brought; without it the connection
// is dropped.

import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { killTagged, newTurnTag, TURN_TAG_ENV } from './turnTag.js';
import { claudeStderrLogPath, noteClaudeProcess } from './claudeStderrLog.js';

export interface RunnerSpawnSpec {
  command: string;
  args: string[];
  cwd?: string | undefined;
  env: Record<string, string | undefined>;
}

/** What the runner is sent on stdin: the agent to start, and what its host will say to be known (`hostKey`). */
export type RunnerStart = RunnerSpawnSpec & { hostKey: string };

export const RUNNER_SOCKET = 's';
export const RUNNER_OUT = 'out.jsonl';
export const RUNNER_IN = 'in.jsonl';
export const RUNNER_EXIT = 'exit.json';
export const CLAUDE_STDERR = 'claude-stderr.log';
export const RUNNER_INFO = 'runner.json';

/**
 * The socket/file protocol this runner speaks, written to `runner.json`. A
 * runner is tiny and rarely changes; when its protocol does, bump this. Protocol
 * 3 keeps claude's stdin open after a result, so one runner serves a chat's
 * process for its whole life; an older runner ends with its first result, which
 * a host sees as an ordinary exit. Runners that predate the field speak protocol 1.
 * Protocol 4 takes frames only from a host that gives its key.
 */
export const RUNNER_PROTOCOL = 4;

/** The one line a runner writes to stdout, once its socket is up. */
export const RUNNER_READY = 'ready';

/** The nudge the runner sends a host: there is more in the turn directory to read. */
export const RUNNER_MORE = { t: 'more' } as const;

export interface RunnerExit {
  code: number | null;
  signal: string | null;
}

function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  renameSync(tmp, path);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function runTurnRunner(dir: string): Promise<void> {
  const { hostKey, ...spec } = JSON.parse(await readStdin()) as RunnerStart;
  if (!hostKey) throw new Error('the runner was started without the key its host is known by');
  const ours = Buffer.from(hostKey);
  const log = (msg: string): void => {
    process.stderr.write(`${new Date().toISOString()} turn-runner ${process.pid}: ${msg}\n`);
  };

  const outFd = openSync(join(dir, RUNNER_OUT), 'a');
  const inFd = openSync(join(dir, RUNNER_IN), 'a');

  const clients = new Set<Socket>();
  let exited: RunnerExit | null = null;
  let stdinEnded = false;
  // A fault here must not take the runner, and with it claude, down: the turn's
  // record is the files, and the runner is what keeps writing them.
  // Once claude has gone the runner is only winding down, and a fault there (the turn's folder removed
  // under it) must end it: swallowed, nothing would ever close the server and the runner would hang.
  process.on('uncaughtException', (err) => {
    log(`uncaught: ${err.stack ?? err.message}`);
    if (exited !== null) process.exit(1);
  });

  const send = (sock: Socket, frame: unknown): void => {
    if (!sock.destroyed) sock.write(`${JSON.stringify(frame)}\n`);
  };

  const turnTag = newTurnTag();
  let pgid: number | undefined;
  const killGroup = (signal: NodeJS.Signals): void => {
    if (pgid === undefined) return;
    try {
      process.kill(-pgid, signal);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH')
        log(`kill ${signal}: ${(e as Error).message}`);
    }
  };
  // Ending the runner ends what it started. Set before claude exists: until then the default would end a runner
  // with nothing to take with it.
  process.once('SIGTERM', () => {
    killGroup('SIGKILL');
    killTagged(turnTag);
    process.exit(143);
  });
  // claude's stderr goes straight to a file, never a pipe: a pipe would hold
  // `close` open for as long as anything claude started still had it. Kept so
  // a claude that exits without its result leaves its reason behind.
  const errFd = openSync(join(dir, CLAUDE_STDERR), 'a');
  const stderrLog = claudeStderrLogPath(spec.env);
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: { ...spec.env, [TURN_TAG_ENV]: turnTag },
    stdio: ['pipe', 'pipe', errFd],
    // claude leads its own process group, as it did as the host's child
    // (claudeSpawn.ts): one kill(-pgid) takes everything it started.
    detached: true,
    windowsHide: true,
  });
  closeSync(errFd);
  const { stdin: claudeIn, stdout: claudeOut } = child;
  if (claudeIn === null || claudeOut === null)
    throw new Error('claude spawned without stdio pipes');
  noteClaudeProcess(stderrLog, `spawned claude pid ${child.pid ?? '?'} (durable turn runner)`);
  pgid = child.pid;
  // `script` names the install this runner came from, so an install that
  // prunes old version folders leaves alone one a live turn still uses
  // (installer/main.ts `pruneOldVersions`).
  writeJsonAtomic(join(dir, RUNNER_INFO), {
    pid: process.pid,
    protocol: RUNNER_PROTOCOL,
    claudePid: pgid ?? null,
    script: process.argv[1] ?? null,
  });
  log(`spawned claude pid ${pgid ?? '?'}`);

  const endStdin = (): void => {
    if (stdinEnded) return;
    stdinEnded = true;
    claudeIn.end();
  };
  // A broken pipe means claude has gone; its exit is reported on its own.
  claudeIn.on('error', (err) => log(`claude stdin: ${err.message}`));

  // A frame arriving after claude has gone has nowhere to go: writing it would
  // be an EBADF on the closed pipe, and the record of what was said to claude
  // ends with claude.
  const writeIn = (line: string): void => {
    if (exited !== null) return;
    writeSync(inFd, `${line}\n`);
    if (!stdinEnded) claudeIn.write(`${line}\n`);
  };
  const nudge = (): void => {
    for (const c of clients) send(c, RUNNER_MORE);
  };

  let partial = '';
  const emitLine = (line: string): void => {
    writeSync(outFd, `${line}\n`);
    nudge();
  };
  claudeOut.setEncoding('utf8');
  claudeOut.on('data', (chunk: string) => {
    partial += chunk;
    let nl = partial.indexOf('\n');
    while (nl !== -1) {
      emitLine(partial.slice(0, nl));
      partial = partial.slice(nl + 1);
      nl = partial.indexOf('\n');
    }
  });

  const server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const raw = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
        let frame: { t?: string; key?: string; line?: string; signal?: NodeJS.Signals };
        try {
          frame = JSON.parse(raw) as typeof frame;
        } catch {
          log(`dropping an unreadable frame: ${raw.slice(0, 200)}`);
          continue;
        }
        if (!clients.has(sock)) {
          const key = Buffer.from(String(frame.key));
          const same = key.length === ours.length && timingSafeEqual(key, ours);
          if (frame.t !== 'host' || !same) {
            log('dropping a connection that is not from the host');
            sock.destroy();
            return;
          }
          clients.add(sock);
          // What was written before now it was not told of.
          send(sock, RUNNER_MORE);
        } else if (frame.t === 'in' && typeof frame.line === 'string') {
          writeIn(frame.line);
        } else if (frame.t === 'end') {
          endStdin();
        } else if (frame.t === 'kill') {
          killGroup(frame.signal ?? 'SIGTERM');
          if (frame.signal === 'SIGKILL') killTagged(turnTag);
        }
      }
    });
    const drop = (): void => {
      clients.delete(sock);
    };
    sock.on('close', drop);
    sock.on('error', drop);
  });
  const sockPath = join(dir, RUNNER_SOCKET);
  if (existsSync(sockPath)) unlinkSync(sockPath);
  // The host that started this may have gone since: a broken stdout is only the end of telling it.
  process.stdout.on('error', (err) => log(`stdout: ${err.message}`));
  server.listen(sockPath, () => process.stdout.end(`${RUNNER_READY}\n`));

  child.on('error', (err) => log(`claude spawn error: ${err.message}`));
  // `close` follows both the exit and the end of claude's stdout, so every
  // line it wrote is in out.jsonl before exit.json says it is finished.
  child.on('close', (code, signal) => {
    if (partial.length > 0) emitLine(partial);
    partial = '';
    exited = { code, signal };
    writeJsonAtomic(join(dir, RUNNER_EXIT), exited);
    log(`claude exited code=${code} signal=${signal}`);
    noteClaudeProcess(stderrLog, `claude pid ${pgid ?? '?'} exited code=${code} signal=${signal}`);
    // Whatever claude left behind is in its group: sweep it, as the host did.
    killGroup('SIGKILL');
    // ...and whatever left the group.
    const stragglers = killTagged(turnTag);
    if (stragglers.length > 0)
      log(`killed ${stragglers.length} stray process(es): ${stragglers.join(' ')}`);
    closeSync(inFd);
    nudge();
    server.close();
    if (existsSync(sockPath)) unlinkSync(sockPath);
    // Let the nudge reach a connected host before going.
    const pending = [...clients].map(
      (c) => new Promise<void>((resolve) => (c.destroyed ? resolve() : c.end(resolve))),
    );
    const done = (): void => {
      closeSync(outFd);
      process.exit(0);
    };
    void Promise.all(pending).then(done);
    setTimeout(done, 2000).unref();
  });
}
