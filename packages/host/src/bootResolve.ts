// The child processes the host launches, resolved beside this module (built `.js`, or `.ts` through tsx). A missing file stops the boot.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Logger } from 'pino';
import type { DurableTurnConfig } from './durableTurn.js';

export interface ChildCommand {
  command: string;
  args: string[];
}

/**
 * How to start `bin/<name>`, closed to Node's debugger as the host is (`serviceCommand`): it holds its chat's
 * credentials. The loader is an absolute file: URL since children run with the chat folder as cwd.
 */
export function resolveChild(name: string): ChildCommand {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = resolve(here, 'bin', `${name}.js`);
  if (existsSync(built)) return { command: process.execPath, args: ['--disable-sigusr1', built] };
  const source = resolve(here, 'bin', `${name}.ts`);
  if (existsSync(source)) {
    const tsxLoader = createRequire(import.meta.url).resolve('tsx');
    return {
      command: process.execPath,
      args: ['--disable-sigusr1', '--import', pathToFileURL(tsxLoader).href, source],
    };
  }
  throw new Error(`patch-daemon: ${name} not found at ${built} or ${source}`);
}

/** The per-turn runner. Only the real backend runs claude, so only it has one. */
export function resolveDurableTurns(
  config: { sdkBackend: string; patchHome: string },
  secret: Buffer,
): DurableTurnConfig | undefined {
  if (config.sdkBackend !== 'real') return undefined;
  return { turnsDir: join(config.patchHome, 'turns'), runner: resolveChild('turn-runner'), secret };
}

/** What Codex runs before each tool call, to keep a chat from this host's keys. */
export const resolveKeyGuard = (): ChildCommand => resolveChild('codex-key-guard');

/** Proves the MCP child starts from an arbitrary cwd (`--probe`); a synchronous boot gate. */
export function resolveMcpServer(logger: Logger): ChildCommand {
  const bin = resolveChild('patch-tools-server');
  const cwd = homedir();
  const probe = spawnSync(bin.command, [...bin.args, '--probe'], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (probe.status !== 0) {
    throw new Error(
      `patch-daemon: MCP server child failed to start (${bin.command} ${bin.args.join(' ')} --probe, cwd ${cwd}) — every chat would lose its patch_* tools. exit=${String(probe.status)} signal=${String(probe.signal)} stderr=${(probe.stderr ?? '').trim()}`,
    );
  }
  logger.info({ command: bin.command, args: bin.args }, 'MCP tools child verified');
  return bin;
}
