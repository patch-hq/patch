// The first install on a host, or a re-run that names a pairing code: everything an update
// never does. It says what the host will be able to do, provisions the sandbox, pairs with the
// account, writes the machine settings, and then activates the build like an update does.
//
// Nothing here is a fallback: each failure stops the install where it is and says which step
// failed and why.

import { join } from 'node:path';
import { SandboxProvisionError } from '@patch/wire/user-namespaces';
import { loadOrCreateHostIdentity } from '../identity.js';
import { readDaemonKey, writeDaemonKey } from '../registration.js';
import { commit, prepare } from './activate.js';
import { stageArtifact, type BuildInfo } from './artifact.js';
import type { Args } from './args.js';
import { USAGE } from './args.js';
import { EXIT } from './exitCodes.js';
import { passThroughEnv, writeMachineSettings, type MachineSettings } from './machineSettings.js';
import { redeemPairingCode } from './pairing.js';
import { runPostTasks } from './post/index.js';
import { provisionSandbox } from './sandbox.js';
import { hostLogTail, type ServiceOps } from './service/index.js';
import type { InstallerContext, InstallerIo, InstallResult } from './types.js';

/**
 * spec/10 § The authority of a turn: "The installer states what the host will
 * be able to do on the host, once, before it registers." Plain language, no
 * jargon, and it names the actual user and the actual host.
 */
export function authorityNotice(user: string, host: string, home: string): string {
  return [
    '',
    '  Patch host — what this installs, and what it will be able to do',
    '',
    `  The host runs on this host (${host}) as ${user}, with ${user}'s whole`,
    '  authority. A chat opened against this host from any of your linked',
    '  surfaces — phone, web, desktop — can do anything you can do from your own',
    '  shell here:',
    '',
    '    * read, change and delete any file you can, anywhere on this host',
    `    * run any installed command, including sudo and docker where ${user} has them`,
    '    * reach services on this host that are not exposed to the network',
    '    * use the credentials, SSH keys and logins already on this host',
    '',
    `  It runs under ${home}, so it reads your own agent configuration and behaves`,
    '  the way your agent behaves in your terminal. It keeps its own state in',
    `  ${join(home, '.patch')} and nowhere else.`,
    '',
    '  Triggers — a message, a webhook, a schedule — start turns',
    '  with that same authority, unattended.',
    '',
  ].join('\n');
}

/** Whether this run can get a pairing code: named, or askable. */
export function canPair(args: Args, io: InstallerIo): boolean {
  return args.code !== undefined || (!args.nonInteractive && io.ask !== undefined);
}

/** The pairing code: the one named, else asked for. `undefined` when neither. */
async function pairingCode(args: Args, io: InstallerIo): Promise<string | undefined> {
  if (args.code !== undefined) return args.code.length > 0 ? args.code : undefined;
  if (args.nonInteractive || !io.ask) return undefined;
  io.out('');
  io.out('  Open Settings → Hosts → Add host on a linked surface and read the code.');
  const code = (await io.ask('  Pairing code: ')).trim();
  return code.length > 0 ? code : undefined;
}

export interface FirstRunInput {
  args: Args;
  build: BuildInfo;
  home: string;
  patchHome: string;
  user: string;
  host: string;
  serverUrl: string;
  stored: MachineSettings;
  ops: ServiceOps;
}

export async function runFirstRun(
  ctx: InstallerContext,
  input: FirstRunInput,
): Promise<InstallResult> {
  const { io } = ctx;
  const { args, build, home, patchHome, user, host, serverUrl, stored, ops } = input;
  const existingKey = readDaemonKey(patchHome);
  if (existingKey === undefined && !canPair(args, io)) {
    io.err(
      'patch install: no pairing code. Open Settings → Hosts → Add host on a linked surface ' +
        'and run the command it shows.',
    );
    io.err(USAGE);
    return { code: EXIT.usage };
  }

  io.out(authorityNotice(user, host, home));
  if (!args.nonInteractive && io.ask) {
    const answer = (await io.ask('  Install the patch host on this host? [y/N] ')).trim();
    if (!/^y(es)?$/i.test(answer)) {
      io.out('  Nothing installed.');
      return { code: EXIT.failed };
    }
  }

  const installDir = stageArtifact(ctx.artifactDir, patchHome, build);

  // Before the service exists: a host whose sandbox does not work parks every unattended job
  // on its first command. An update only reports it; a first install refuses.
  try {
    await (ctx.provisionSandbox ?? provisionSandbox)('agent', ctx);
  } catch (err) {
    if (!(err instanceof SandboxProvisionError)) throw err;
    io.err(`patch install: ${err.message}`);
    for (const line of [...err.remedy, 'then re-run the installer']) io.err(`  ${line}`);
    return { code: EXIT.target };
  }

  const identity = loadOrCreateHostIdentity(patchHome);
  const code = await pairingCode(args, io);
  if (code === undefined) {
    io.err('patch install: no pairing code, so this host cannot join the account.');
    return { code: 70 };
  }
  const result = await redeemPairingCode({
    serverUrl,
    code,
    identity,
    label: host,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  if (result.ok) {
    writeDaemonKey(patchHome, result.daemonKey);
    io.out(`  registered with ${serverUrl} as ${result.hostId}`);
  } else if (result.kind === 'already_registered' && existingKey !== undefined) {
    // spec/10: "Registration is per host and idempotent." The stored credential is the
    // right answer; the code simply went unused.
    io.out(`  already registered as ${identity.hostId} — re-using the stored credential`);
    io.out('  (the pairing code was not needed and has not been consumed)');
  } else {
    io.err(`patch install: the pairing code could not be submitted — ${result.message}`);
    io.err('  Nothing is registered yet. Get a fresh code and run this again.');
    return { code: EXIT.pairing };
  }

  ctx.onStage?.('start');
  const relay = ctx.relay ?? stored.relay;
  const settings = {
    serverUrl,
    hostName: host,
    env: { ...stored.env, ...passThroughEnv(ctx.env) },
    ...(relay ? { relay } : {}),
  };
  writeMachineSettings(patchHome, settings);
  const act = await prepare(ctx, { patchHome, build, installDir, settings, ops });

  const command = `PATCH_PAIRING_CODE=<code> ${join(installDir, 'install')} --server ${serverUrl}`;
  const { logMark } = await commit(ctx, act, patchHome, true);
  // A stored credential can be VALID or merely PRESENT. A host whose key has been revoked
  // still has the file, so look at what the host said within a second of starting, rather
  // than claim. Match the logged close code, not bare digits: a timestamp or pid can contain 4401.
  if (/daemon revoked|"code":4401\b/.test(hostLogTail(home, 40, logMark))) {
    io.err('');
    io.err('patch install: this host is registered but its credential has been REVOKED.');
    io.err('  The server refuses the connection, so it will NOT appear under Settings → Hosts.');
    io.err(`  Pair it again with a fresh code: ${command}`);
    return { code: EXIT.revoked };
  }
  io.out('');
  io.out(`  This host is ${host}. It appears under Settings → Hosts.`);

  await runPostTasks(
    {
      io,
      home,
      patchHome,
      platform: ctx.platform,
      env: ctx.env,
      installDir,
      stableNode: act.stableNode,
      skip: ['sandbox'],
      ...(ctx.provisionSandbox ? { provisionSandbox: ctx.provisionSandbox } : {}),
    },
    io,
  );
  return { code: EXIT.ok };
}
