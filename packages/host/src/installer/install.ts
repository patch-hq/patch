// The installer's one decision: is this a first install (everything), or an update (activate
// the build, then the steps after it)? An update never touches pairing, the authority notice or
// the machine settings it did not need to; it needs only what the host already stored.
//
// spec/02 § Installation, spec/10 § Host registration, spec/11 § Host installation.

import { userInfo } from 'node:os';
import { join } from 'node:path';
import { machineName } from '@patch/wire/machine-name';
import { removeLegacyRuntimes } from '../migrations/legacy.js';
import { readDaemonKey } from '../registration.js';
import { currentVersion, versionDir } from '../update/current.js';
import { commit, prepare } from './activate.js';
import { parseArgs, USAGE, type Args } from './args.js';
import {
  readBuildInfo,
  serviceManagerFor,
  stableRuntimePath,
  stageArtifact,
  targetProblem,
} from './artifact.js';
import { EXIT, InstallerError } from './exitCodes.js';
import { runFirstRun } from './firstRun.js';
import { passThroughEnv, readMachineSettings, writeMachineSettings } from './machineSettings.js';
import { runPostTasks } from './post/index.js';
import { opsFor, ServiceRegistrationError } from './service/index.js';
import type { InstallerContext, InstallResult } from './types.js';

async function dispatch(ctx: InstallerContext): Promise<InstallResult> {
  const { io } = ctx;
  let args: Args;
  try {
    args = parseArgs(ctx.argv, ctx.env);
  } catch (err) {
    io.err(`patch install: ${(err as Error).message}`);
    io.err(USAGE);
    return { code: EXIT.usage };
  }
  if (args.help) {
    io.out(USAGE);
    return { code: EXIT.ok };
  }

  // Before anything is written, copied or registered: an artifact for the wrong platform refuses.
  const build = readBuildInfo(ctx.artifactDir);
  const wrongTarget = targetProblem(build, ctx.platform, ctx.arch);
  if (wrongTarget) {
    io.err(`patch install: ${wrongTarget}`);
    return { code: EXIT.target };
  }
  const home = ctx.env['HOME'];
  if (home === undefined || home.length === 0) {
    io.err('patch install: HOME is not set. The host lives under the invoking user’s home.');
    return { code: EXIT.config };
  }
  const patchHome = join(home, '.patch');
  const stored = readMachineSettings(patchHome);
  const ops = ctx.serviceOps ?? opsFor(serviceManagerFor(ctx.platform));

  if (args.postOnly) {
    const installDir = versionDir(patchHome, currentVersion(patchHome) ?? build.version);
    const failed = await runPostTasks(
      {
        io,
        home,
        patchHome,
        platform: ctx.platform,
        env: ctx.env,
        installDir,
        stableNode: stableRuntimePath(patchHome, ctx.platform),
        previousDir: undefined,
        ...(ctx.provisionSandbox ? { provisionSandbox: ctx.provisionSandbox } : {}),
      },
      io,
    );
    return { code: failed.length === 0 ? EXIT.ok : EXIT.failed };
  }

  const serverUrl = args.serverUrl ?? stored.serverUrl;
  if (serverUrl === undefined || serverUrl.length === 0) {
    io.err('patch install: --server <url> is required (or PATCH_SERVER_URL).');
    io.err(USAGE);
    return { code: EXIT.usage };
  }
  const internalToken = args.internalToken ?? stored.internalToken;
  const host = args.hostName ?? stored.hostName ?? machineName();
  const firstRun =
    args.code !== undefined || !internalToken || readDaemonKey(patchHome) === undefined;
  if (firstRun) {
    return runFirstRun(ctx, {
      args,
      build,
      home,
      patchHome,
      user: userInfo().username,
      host,
      serverUrl,
      stored,
      ops,
    });
  }

  const installDir = stageArtifact(ctx.artifactDir, patchHome, build);
  const settings = {
    serverUrl,
    internalToken,
    hostName: host,
    env: { ...stored.env, ...passThroughEnv(ctx.env) },
    ...((ctx.relay ?? stored.relay) ? { relay: (ctx.relay ?? stored.relay)! } : {}),
  };
  writeMachineSettings(patchHome, settings);
  const act = await prepare(ctx, { patchHome, build, installDir, settings, ops });
  await commit(ctx, act, patchHome);
  await runPostTasks(
    {
      io,
      home,
      patchHome,
      platform: ctx.platform,
      env: ctx.env,
      installDir,
      stableNode: act.stableNode,
      previousDir: act.previous ? versionDir(patchHome, act.previous) : undefined,
      ...(ctx.provisionSandbox ? { provisionSandbox: ctx.provisionSandbox } : {}),
    },
    io,
  );
  removeLegacyRuntimes(patchHome, ctx.platform);
  return { code: EXIT.ok };
}

/** Run the installer for `ctx.argv`. A failure that has a named exit status says so and returns it. */
export async function runInstallerCore(ctx: InstallerContext): Promise<InstallResult> {
  try {
    return await dispatch(ctx);
  } catch (err) {
    if (err instanceof InstallerError) {
      ctx.io.err(`patch install: ${err.message}`);
      return { code: err.exit };
    }
    if (err instanceof ServiceRegistrationError) {
      ctx.io.err(`patch install: ${err.message}`);
      return { code: EXIT.service };
    }
    throw err;
  }
}
