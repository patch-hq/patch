// Whether this host has the Claude Code its turns run (spec/02 § Agent
// backends), and getting it there. A host with none installs it with Claude
// Code's own installer when a surface asks or a Claude turn finds it missing,
// and a failed install tries again by itself on a widening delay. A host that
// has it checks the CLI for an update hourly: the CLI only self-updates from an
// interactive session, which a host that exists to run jobs never has. A mock
// SDK backend runs no Claude Code, so it provisions none.

import type { Logger } from 'pino';
import { updateClaudeCli } from './claudeCliUpdate.js';
import { resolveClaudeExecutable } from './claudeExecutable.js';
import { installClaudeCode, installFailure, type ClaudeInstallResult } from './claudeInstall.js';
import type { HostLifecycle } from './hostLifecycle.js';
import { forgetClaudeExecutable, setClaudeEnsure, setClaudeInstallGate } from './sdkBackend.js';

export type ClaudeProvisionState = {
  state: 'present' | 'installing' | 'absent' | 'failed';
  error?: string;
};

/** An outside download, so an hourly cadence. */
export const CLAUDE_CLI_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
const NOT_INSTALLED = "Claude Code couldn't be installed on this computer.";

export interface ClaudeProvisionDeps {
  sdkBackend: string;
  home: string;
  /** Re-announce the host's self-description after the state changed. */
  announce: () => void;
  logger: Logger;
  lifecycle: HostLifecycle;
  /** Replaces the installer; for tests. */
  install?: (home: string) => Promise<ClaudeInstallResult>;
  retryDelaysMs?: number[];
}

export class ClaudeProvision {
  private current: ClaudeProvisionState;
  private attempts = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly retryDelays: number[];

  constructor(private readonly deps: ClaudeProvisionDeps) {
    this.retryDelays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.current =
      deps.sdkBackend === 'mock' || this.resolve() !== undefined
        ? { state: 'present' }
        : { state: 'absent' };
  }

  get state(): ClaudeProvisionState {
    return this.current;
  }

  /**
   * Check for an update now and hourly, install the CLI before a Claude turn
   * that finds none, and stop the timers on shutdown.
   */
  start(): void {
    const { logger, lifecycle } = this.deps;
    setClaudeEnsure(async () => {
      if (this.deps.sdkBackend === 'mock' || this.resolve() !== undefined) return undefined;
      await this.refresh(true);
      if (this.resolve() !== undefined) return undefined;
      return this.current.state === 'failed' && this.current.error
        ? this.current.error
        : NOT_INSTALLED;
    });
    void this.refresh().catch((err: unknown) => {
      logger.warn({ err }, 'claude-cli-update: initial update failed');
    });
    const hourly = setInterval(() => {
      void this.refresh().catch((err: unknown) => {
        logger.warn({ err }, 'claude-cli-update: update failed');
      });
    }, CLAUDE_CLI_CHECK_INTERVAL_MS);
    hourly.unref();
    lifecycle.own('claude cli update timer', 'work', () => clearInterval(hourly));
    lifecycle.own('claude install retry timer', 'work', () => clearTimeout(this.retryTimer));
  }

  /**
   * A surface's request, once the user has picked Claude: a host never installs
   * a provider nobody chose. Without one, an absent CLI stays absent and is
   * reported so.
   */
  async installOnRequest(reinstall = false): Promise<void> {
    if (reinstall && this.deps.sdkBackend !== 'mock') {
      await this.refresh(true, true);
      return;
    }
    if (this.resolve() !== undefined) {
      void this.refresh();
      return;
    }
    await this.refresh(true);
  }

  private resolve(): string | undefined {
    return resolveClaudeExecutable({
      home: this.deps.home,
      pathEnv: process.env['PATH'] ?? '',
      override: process.env['CLAUDE_CODE_PATH'],
    });
  }

  private async refresh(install = false, force = false): Promise<void> {
    const { logger, announce } = this.deps;
    const executable = this.resolve();
    if (executable === undefined || force) {
      if (!install || this.deps.sdkBackend === 'mock' || this.current.state === 'installing')
        return;
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.attempts += 1;
      this.current = { state: 'installing' };
      announce();
      logger.info(
        { attempt: this.attempts },
        'claude-install: this host has no Claude Code; installing it',
      );
      const installing = (this.deps.install ?? ((home) => installClaudeCode({ home })))(
        this.deps.home,
      );
      setClaudeInstallGate(
        installing.then(
          () => undefined,
          () => undefined,
        ),
      );
      const result = await installing.finally(() => setClaudeInstallGate(undefined));
      const installed = result.ok ? this.resolve() : undefined;
      if (installed === undefined) {
        const cause = result.ok ? NOT_INSTALLED : installFailure(result);
        const delay = this.retryDelays[Math.min(this.attempts - 1, this.retryDelays.length - 1)]!;
        this.current = { state: 'failed', error: `${cause} Patch will try again automatically.` };
        // The installer's own words belong here, not on a surface.
        logger.error(
          { exitCode: result.exitCode, output: result.output.slice(-4000), retryInMs: delay },
          'claude-install: failed',
        );
        this.retryTimer = setTimeout(() => {
          void this.refresh(true).catch((err: unknown) => {
            logger.warn({ err }, 'claude-install: retry failed');
          });
        }, delay);
        this.retryTimer.unref();
      } else {
        // The SDK path is resolved once per process; it resolved to nothing.
        forgetClaudeExecutable();
        this.current = { state: 'present' };
        this.attempts = 0;
        logger.info({ executable: installed }, 'claude-install: installed');
      }
      announce();
      return;
    }
    if (this.current.state !== 'present') {
      forgetClaudeExecutable();
      this.current = { state: 'present' };
      announce();
    }
    await updateClaudeCli({ executable, logger });
  }
}
