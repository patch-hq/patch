// Runs the registered `patch` commands in this process, the way index.ts
// registers them, and reports what a shell would see: exit code, stdout and
// stderr. `env` is the whole environment for the run and is restored after.
// Behaviour owned by index.ts itself (unknown top-level commands, `healthz`,
// the top-level help text) is not here; entry.test.ts runs the built binary
// for those.

import './personsTerminal.js';
import { Command, CommanderError } from 'commander';
import { registerChatsCommands } from '../../src/commands/chats.js';
import { registerActivityCommands } from '../../src/commands/activity.js';
import { registerMemoriesCommands } from '../../src/commands/memories.js';
import { registerJobsCommands } from '../../src/commands/jobs.js';
import { registerHooksCommands } from '../../src/commands/hooks.js';
import { registerAppsCommands } from '../../src/commands/apps.js';
import { registerMessageHooksCommands } from '../../src/commands/message-hooks.js';
import { registerThreadsCommands } from '../../src/commands/threads.js';
import { registerSurfacesCommands } from '../../src/commands/surfaces.js';
import { registerNotifyCommands } from '../../src/commands/notify.js';
import { registerLogsCommands } from '../../src/commands/logs.js';
import { registerAuthCommands } from '../../src/commands/auth.js';
import { registerHostCommands } from '../../src/commands/host.js';
import { registerHostsCommands } from '../../src/commands/hosts.js';
import { registerSettingsCommands } from '../../src/commands/settings.js';
import { registerVoiceCommands } from '../../src/commands/voice.js';
import { registerDoctorCommand } from '../../src/commands/doctor.js';
import { registerManageCommands } from '../../src/commands/manage.js';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function buildProgram(): Command {
  const program = new Command();
  program.enablePositionalOptions();
  program.name('patch').exitOverride();
  // The bare `patch` owns these flags too; they decide where a subcommand's
  // own copy of the flag ends up.
  program
    .option('--folder <folder>')
    .option('--no-status')
    .option('--resume <chatId>')
    .option('--model <model>')
    .option('--dangerously-skip-permissions');
  registerChatsCommands(program);
  registerActivityCommands(program);
  registerMemoriesCommands(program);
  registerJobsCommands(program);
  registerHooksCommands(program);
  registerAppsCommands(program);
  registerMessageHooksCommands(program);
  registerThreadsCommands(program);
  registerSurfacesCommands(program);
  registerNotifyCommands(program);
  registerLogsCommands(program);
  registerAuthCommands(program);
  registerHostCommands(program);
  registerHostsCommands(program);
  registerSettingsCommands(program);
  registerVoiceCommands(program);
  registerDoctorCommand(program);
  registerManageCommands(program);
  return program;
}

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

export async function runCli(args: string[], env: NodeJS.ProcessEnv): Promise<CliResult> {
  let stdout = '';
  let stderr = '';
  const savedEnv = { ...process.env };
  const write = process.stdout.write;
  const errWrite = process.stderr.write;
  const exit = process.exit;
  let exitCode: number | undefined;
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, env);
  process.exitCode = undefined;
  // node:test reports finished tests to the parent as binary chunks on stdout,
  // possibly while a later test is running; only the commands' own text is kept.
  process.stdout.write = ((s: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof s !== 'string')
      return (write as (...a: unknown[]) => boolean).call(process.stdout, s, ...rest);
    stdout += s;
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((s: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof s !== 'string')
      return (errWrite as (...a: unknown[]) => boolean).call(process.stderr, s, ...rest);
    stderr += s;
    return true;
  }) as typeof process.stderr.write;
  process.exit = ((code?: number) => {
    exitCode ??= code ?? 0;
    throw new Exit(exitCode);
  }) as typeof process.exit;
  try {
    await buildProgram().parseAsync(['node', 'patch', ...args]);
  } catch (err) {
    if (err instanceof Exit) exitCode = err.code;
    else if (err instanceof CommanderError) exitCode ??= err.exitCode;
    else throw err;
  } finally {
    process.stdout.write = write;
    process.stderr.write = errWrite;
    process.exit = exit;
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  }
  const code = exitCode ?? process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code: Number(code), stdout, stderr };
}
