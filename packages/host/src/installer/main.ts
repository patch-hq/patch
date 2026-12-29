// The installer's process boundary: `PATCH_JOIN_CODE` (a code that names where the server is, and
// reports progress to the surface that showed the command), the terminal, the run log, and
// the exit status. What the installer does is in install.ts.

import { createReadStream, openSync, rmSync, type ReadStream } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdAwakeWhile } from '../sleepGuard.js';
import { loadOrCreateHostIdentity } from '../identity.js';
import { ServerAddressRefused, vetServerAddress } from '../serverAddress.js';
import { EXIT } from './exitCodes.js';
import { runInstallerCore } from './install.js';
import { freePort, makeReporter, parseJoinCode, relayFetch, type JoinRelay } from './join.js';
import { installerLog, openInstallerLog } from './runLog.js';
import type { InstallerContext, InstallerIo, InstallResult } from './types.js';

export type { InstallerContext, InstallerIo, InstallResult } from './types.js';

const JOIN_ENV = 'PATCH_JOIN_CODE';

/**
 * Run the installer. A `PATCH_JOIN_CODE` run first turns its code into an ordinary
 * pairing run: against the server's own address, or, for a server with none,
 * against a loopback address the relay session stands behind. It then reports
 * its stages to the surface that showed the command.
 */
export async function runInstaller(ctx: InstallerContext): Promise<InstallResult> {
  const { [JOIN_ENV]: joinCode, ...env } = ctx.env;
  if (joinCode === undefined) return runInstallerCore(ctx);
  const { io } = ctx;
  let code;
  try {
    code = parseJoinCode(joinCode);
  } catch (err) {
    io.err(`patch install: ${(err as Error).message}`);
    return { code: 64 };
  }
  const named = ctx.argv.indexOf('--server');
  const serverArg = named === -1 ? env['PATCH_SERVER_URL'] : ctx.argv[named + 1];
  const withoutServer = ctx.argv.filter((_, i) => named === -1 || (i !== named && i !== named + 1));

  let fetchImpl = ctx.fetchImpl ?? fetch;
  let serverUrl: string;
  let relay: (JoinRelay & { port: number }) | undefined;
  let closeRelay: (() => void) | undefined;
  const dialled = code.relay?.url ?? code.server ?? serverArg;
  if (dialled !== undefined && dialled.length > 0) {
    try {
      vetServerAddress(dialled, env);
    } catch (err) {
      if (!(err instanceof ServerAddressRefused)) throw err;
      io.err(`patch install: ${err.message}`);
      return { code: EXIT.config };
    }
  }
  if (code.relay) {
    io.out('  Connecting to your Patch through the relay…');
    try {
      const opened = await relayFetch(code.relay, ctx.relayConnect);
      fetchImpl = opened.fetchImpl;
      closeRelay = opened.close;
    } catch (err) {
      io.err(
        `patch install: could not reach your Patch through the relay — ${(err as Error).message}`,
      );
      io.err(
        '  Check that Patch is open on the computer that showed this command, then run it again.',
      );
      return { code: 75 };
    }
    relay = { ...code.relay, port: await freePort() };
    serverUrl = `http://127.0.0.1:${relay.port}`;
  } else {
    const direct = code.server ?? serverArg;
    if (direct === undefined || direct.length === 0) {
      io.err(
        'patch install: PATCH_JOIN_CODE needs --server <url>, or a code that names where the server is.',
      );
      return { code: 64 };
    }
    serverUrl = direct;
  }

  const report = makeReporter(fetchImpl, serverUrl, code.nonce, (l) => io.err(l));
  let lastError = '';
  const loud = {
    ...io,
    err: (line: string) => {
      lastError = line;
      io.err(line);
    },
  };
  try {
    if (!(await report('connected'))) {
      io.err(
        'patch install: the server does not recognise this code. It may have expired — copy a fresh command.',
      );
      return { code: 75 };
    }
    io.out('  Connected.');
    const size = Number(ctx.env['PATCH_JOIN_DOWNLOAD_BYTES']);
    if (Number.isFinite(size) && size > 0) {
      await report('download', { bytes: size, total: size });
    }
    const result = await runInstallerCore({
      ...ctx,
      io: loud,
      fetchImpl,
      argv: [...withoutServer, '--server', serverUrl, '--non-interactive'],
      env: { ...env, PATCH_PAIRING_CODE: code.nonce },
      ...(relay ? { relay } : {}),
      onStage: (stage, extra) => void report(stage, extra),
    });
    if (result.code === 0) {
      const id = loadOrCreateHostIdentity(join(env['HOME'] ?? '', '.patch')).hostId;
      await report('done', { hostId: id });
    } else {
      await report('failed', {
        message: (lastError || `the install stopped (exit ${result.code})`).slice(0, 480),
      });
    }
    return result;
  } finally {
    closeRelay?.();
  }
}

/** The controlling terminal, when this process has one. */
function controllingTerminal(): ReadStream | undefined {
  try {
    return createReadStream('', { fd: openSync('/dev/tty', 'r') });
  } catch {
    return undefined;
  }
}

/**
 * A host that starts an update unpacks the build under its own `update-work/` (an older one, `staged/`)
 * and restarts onto it, which ends the host before it could clean up. So the installer
 * removes the folder it was started from, once it is done with it.
 */
function removeOwnSource(artifactDir: string, patchHome: string): void {
  for (const root of ['update-work', 'staged']) {
    const base = join(patchHome, root) + sep;
    if (artifactDir.startsWith(base)) {
      rmSync(join(patchHome, root, artifactDir.slice(base.length).split(sep)[0] as string), {
        recursive: true,
        force: true,
      });
    }
  }
}

/** Entry point for the bundled `install.mjs`. */
export async function installerMain(): Promise<number> {
  const artifactDir = dirname(fileURLToPath(import.meta.url));
  // `curl … | sh` hands the installer the script as its stdin, so the terminal
  // the person is sitting at is only reachable as /dev/tty. Without it there
  // is nobody to ask, and a missing code is said out loud further on.
  const tty = process.stdin.isTTY === true ? undefined : controllingTerminal();
  const input = process.stdin.isTTY === true ? process.stdin : tty;
  const rl = input ? createInterface({ input, output: process.stdout }) : undefined;
  // The installer keeps its own record so a run that is killed partway, or
  // whose output goes nowhere, still leaves a trace (runLog.ts).
  const home = process.env['HOME'];
  const log = home ? openInstallerLog(home, process.argv.slice(2)) : undefined;
  const teeOut = (tag: string, line: string): void => {
    if (log && !log.stdioIsLog) installerLog(`${tag}${line}`);
  };
  const io: InstallerIo = {
    out: (line) => {
      process.stdout.write(`${line}\n`);
      teeOut('', line);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
      teeOut('ERROR: ', line);
    },
    ...(rl ? { ask: (q: string): Promise<string> => rl.question(q) } : {}),
  };
  // The host swap kills the host's own sleep assertion; this one lasts as long
  // as the installer does, which spans the gap until the new host is up.
  holdAwakeWhile(process.pid, {
    logger: { error: (_o: unknown, m?: string) => installerLog(m ?? 'sleep hold failed') },
  });
  // Taken out of this process's environment, so nothing the installer starts inherits it.
  const env = { ...process.env };
  delete process.env[JOIN_ENV];
  delete process.env['PATCH_PAIRING_CODE'];
  try {
    const result = await runInstaller({
      artifactDir,
      env,
      argv: process.argv.slice(2),
      io,
      platform: process.platform,
      arch: process.arch,
      uid: process.getuid?.() ?? 0,
    });
    installerLog(`exit code ${result.code}`);
    return result.code;
  } catch (err) {
    installerLog(`failed: ${(err as Error).stack ?? String(err)}`);
    throw err;
  } finally {
    if (home) removeOwnSource(artifactDir, join(home, '.patch'));
    rl?.close();
    // An open /dev/tty would hold the process open after the install is done.
    tty?.destroy();
  }
}
