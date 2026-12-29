// Provisioning Claude Code on a host that has none (spec/02 § Agent backends).
//
// The host artifact carries the SDK, never the ~300 MB CLI it drives
// (claudeExecutable.ts). This downloads the build pinned for this platform
// (@patch/auth pins.json) and lays it down as Claude Code's own installer does: the binary
// under `~/.local/share/claude/versions`, and `~/.local/bin/claude` pointing at it. That link
// is the first place `resolveClaudeExecutable` looks, and `claude update` (claudeCliUpdate.ts)
// moves it to newer versions.
//
// NO FALLBACK: a download that fails or does not match its pin installs nothing.

import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PINS, ReleaseRefused, downloadPinned, type PinnedDownload } from '@patch/auth';

/** A ~300 MB download on a slow line is not a failure. */
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

export interface ClaudeInstallResult {
  ok: boolean;
  /** What went wrong, for the host log. */
  output: string;
  /** What a person is told, when it failed. */
  problem?: string;
}

export interface ClaudeInstallOptions {
  home: string;
  /** The rest are a test's own. */
  target?: string;
  pins?: { version: string; targets: Record<string, PinnedDownload> };
  fetchImpl?: typeof fetch;
}

const NOT_INSTALLED = "Claude Code couldn't be installed on this computer.";
const NOT_DOWNLOADED = "Couldn't download Claude Code. Check your internet connection.";

export async function installClaudeCode({
  home,
  target = `${process.platform}-${process.arch}`,
  pins = PINS.claude,
  fetchImpl,
}: ClaudeInstallOptions): Promise<ClaudeInstallResult> {
  const versions = join(home, '.local', 'share', 'claude', 'versions');
  const bin = join(home, '.local', 'bin');
  const binary = join(versions, pins.version);
  const link = join(bin, 'claude');
  let problem = NOT_INSTALLED;
  try {
    const pin = pins.targets[target];
    if (!pin) throw new Error(`this build pins no Claude Code for ${target}`);
    mkdirSync(versions, { recursive: true });
    mkdirSync(bin, { recursive: true });

    problem = NOT_DOWNLOADED;
    await downloadPinned(pin, binary, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      ...(fetchImpl ? { fetchImpl } : {}),
    });

    problem = NOT_INSTALLED;
    chmodSync(binary, 0o755);
    rmSync(`${link}.new`, { force: true });
    symlinkSync(binary, `${link}.new`);
    renameSync(`${link}.new`, link);
    return { ok: true, output: '' };
  } catch (err) {
    const { message, cause } = err as Error;
    return {
      ok: false,
      problem: err instanceof ReleaseRefused ? NOT_INSTALLED : problem,
      output: cause ? `${message}: ${String(cause)}` : message,
    };
  }
}
