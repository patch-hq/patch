// What a `patch_watch` command runs as (spec/02 § Watches): the same permission
// decision and the same sandbox as a shell command in its chat, or nothing.
//
// The permission decision is made on the tool call (Claude: canUseTool, as a Bash
// command). This module is the host's half: it refuses the modes that cannot run
// a command unasked, and puts a sandboxed chat's command inside that sandbox.
// It is asked again when a reboot re-runs a watch.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PermissionMode } from '@patch/wire';
import type { HarnessTraits } from './harnesses.js';

export class WatchRefusedError extends Error {
  constructor(reason: string) {
    super(`patch_watch refused: ${reason}`);
    this.name = 'WatchRefusedError';
  }
}

export interface WatchLaunch {
  argv: [string, ...string[]];
  cwd: string;
}

export interface WatchChat {
  sandbox: HarnessTraits['watchSandbox'];
  mode: PermissionMode;
  /** The chat's folder: the only place a sandboxed command may write. */
  folder: string;
  /** Claude Code's settings files for this chat, highest precedence first. */
  claudeSettings: () => string[];
  /** The pinned Codex and an empty CODEX_HOME, so no user config widens the sandbox. */
  codex: () => { executable: string; home: string };
}

export function claudeSettingsFiles(
  folder: string,
  configDir: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const managed =
    platform === 'darwin'
      ? '/Library/Application Support/ClaudeCode/managed-settings.json'
      : '/etc/claude-code/managed-settings.json';
  return [
    managed,
    join(folder, '.claude', 'settings.local.json'),
    join(folder, '.claude', 'settings.json'),
    join(
      configDir ?? process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude'),
      'settings.json',
    ),
  ];
}

/** The settings file that turns Claude Code's Bash sandbox on, or undefined when it is off. */
function claudeSandboxSource(files: string[]): string | undefined {
  for (const file of files) {
    if (!existsSync(file)) continue;
    let enabled: unknown;
    try {
      enabled = (JSON.parse(readFileSync(file, 'utf8')) as { sandbox?: { enabled?: unknown } })
        .sandbox?.enabled;
    } catch (err) {
      throw new WatchRefusedError(
        `cannot tell whether Claude's sandbox is on, because ${file} is unreadable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (enabled !== undefined) return enabled === false ? undefined : file;
  }
  return undefined;
}

export function watchLaunch(chat: WatchChat, command: string, cwd: string): WatchLaunch {
  const plain: WatchLaunch = { argv: ['sh', '-c', command], cwd };
  if (chat.mode === 'plan') {
    throw new WatchRefusedError('this chat is in plan mode, which is read-only.');
  }
  if (chat.sandbox === 'refused-when-on') {
    const sandboxed = claudeSandboxSource(chat.claudeSettings());
    if (sandboxed !== undefined) {
      throw new WatchRefusedError(
        `Claude's sandbox is on for this chat (${sandboxed}) and a watch cannot run inside it. Run the command with Bash instead.`,
      );
    }
    return plain;
  }
  if (chat.mode === 'bypassPermissions') return plain;
  if (chat.sandbox === 'codex' && (chat.mode === 'default' || chat.mode === 'acceptEdits')) {
    const { executable, home } = chat.codex();
    return {
      argv: [
        'env',
        `CODEX_HOME=${home}`,
        executable,
        'sandbox',
        '-P',
        ':workspace',
        '-C',
        chat.folder,
        '--',
        'sh',
        '-c',
        'unset CODEX_HOME; cd "$0" && exec sh -c "$1"',
        cwd,
        command,
      ],
      cwd,
    };
  }
  throw new WatchRefusedError(
    `this agent has no sandbox a watch can run in under the '${chat.mode}' permission mode. A watch needs bypass permissions here.`,
  );
}
