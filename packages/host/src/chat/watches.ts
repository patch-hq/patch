import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { privateDir } from '@patch/wire/private-dir';
import type { RunningItem } from '@patch/wire';
import { CodexRuntime } from '../codexRuntime.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import { DEFAULT_CHECK_IN_MS, type WatchProgress, type WatchRecord } from '../watch.js';
import { reachesHostKeys } from '../keyGuard.js';
import { prompts } from '../promptStore.js';
import { startUnder } from './confinement.js';
import { restrictedPatchHome } from './restriction.js';
import {
  WatchRefusedError,
  claudeSettingsFiles,
  watchLaunch,
  type WatchLaunch,
} from '../watchConfinement.js';
import { chatDirOf, patchHomeOf } from '../meta.js';
import type { ChatPart } from './context.js';
import { MAX_ENDED_ITEMS } from './running.js';

export type ChatWatchesHost = ChatPart<
  'lifecycle' | 'intake' | 'startup' | 'watch' | 'permissionMode',
  'agentsControlChats'
>;

/** A chat's durable background tasks (patch_watch): started, listed and stopped for the chat that owns them. */
export class ChatWatches {
  /** The periodic check-in: how often (its prompt is `agent.watch-check-in`). */
  checkIn = { intervalMs: DEFAULT_CHECK_IN_MS };

  constructor(private readonly host: ChatWatchesHost) {}

  configureCheckIn(cfg: { intervalMs: number }): void {
    if (!(cfg.intervalMs > 0)) {
      throw new Error('configureCheckIn: intervalMs must be positive');
    }
    this.checkIn = cfg;
  }

  /** What a watch in this chat runs as; throws `WatchRefusedError` when it may not run at all. */
  confine(chatId: string, command: string, cwd: string): WatchLaunch {
    const { host } = this;
    // The harness and mode of a chat that is not in memory would read as the defaults.
    if (!host.startup.ensureLoaded(chatId)) throw new WatchRefusedError('the chat is gone.');
    const guard = {
      patchHome: patchHomeOf(host.metaStore),
      cwd,
      only: restrictedPatchHome(host, chatId),
    };
    if (reachesHostKeys('patch_watch', { command }, guard)) {
      throw new WatchRefusedError(prompts.text('denial.host-keys'));
    }
    const harness = host.chatState.harnessOf(chatId);
    const folder = host.chatState.get(chatId)!.folder;
    return watchLaunch(
      {
        sandbox: HARNESS_TRAITS[harness].watchSandbox,
        mode: host.permissionMode.of(chatId),
        folder,
        claudeSettings: () =>
          claudeSettingsFiles(
            folder,
            HARNESS_TRAITS[harness].configDir(chatDirOf(host.metaStore, chatId)),
          ),
        codex: () => {
          const patchHome = patchHomeOf(host.metaStore);
          const runtime = new CodexRuntime(join(patchHome, 'backends/codex'));
          const executable =
            process.env['PATCH_CODEX_EXECUTABLE'] ??
            (runtime.version === null ? undefined : runtime.executable);
          if (executable === undefined) {
            throw new WatchRefusedError('the Codex sandbox is not installed on this host.');
          }
          const home = join(patchHome, 'run', 'codex-sandbox');
          privateDir(patchHome);
          privateDir(join(patchHome, 'run'));
          privateDir(home);
          return { executable, home };
        },
      },
      command,
      cwd,
    );
  }

  /** Runs in the chat's own folder, or in `cwd` where the chat may start work there. */
  start(
    chatId: string,
    opts: {
      command: string;
      description: string;
      timeoutSec: number;
      checkInSec?: number;
      wakeOnMatch?: string;
      rerunOnReboot?: boolean;
      cwd?: string;
    },
  ): WatchRecord {
    const { host } = this;
    const { folder: cwd } = startUnder(
      'patch_watch',
      host.chatState.require(chatId),
      { folder: opts.cwd },
      host.opts.agentsControlChats(),
    );
    const restricted = host.permissionMode.restrictedNow(chatId);
    const rec = host.watch.start({ ...opts, chatId, cwd, restricted });
    host.logger.info({ chatId, taskId: rec.taskId }, 'watch: started');
    return rec;
  }

  /** Every watch this chat has running or recently ended (patch_watch_list). */
  list(chatId: string): (WatchRecord & WatchProgress & { nextCheckInAt?: number })[] {
    const { watch } = this.host;
    return watch.list(chatId).map((rec) => ({
      ...rec,
      ...watch.progressOf(rec),
      ...(rec.status === 'running' ? { nextCheckInAt: watch.nextCheckInAt(rec) } : {}),
    }));
  }

  /** Kill a running task's whole process group (patch_watch_stop). */
  stop(chatId: string, taskId: string): boolean {
    return this.host.watch.stop(chatId, taskId);
  }

  liveCount(chatId: string): number {
    return this.host.watch.count(chatId);
  }

  /** The chats with a watch running. */
  liveChatIds(): string[] {
    return this.host.watch.activeChatIds();
  }

  /** The chat's watches as running-list items: every running one, and the most recently ended. */
  runningItems(chatId: string): RunningItem[] {
    const records = this.host.watch.list(chatId);
    const live = records.filter((r) => r.status === 'running');
    const ended = records
      .filter((r) => r.status !== 'running')
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
      .slice(0, MAX_ENDED_ITEMS);
    return [...live, ...ended].map((rec): RunningItem => {
      const { lastLine, lastOutputAt } = this.host.watch.progressOf(rec);
      const running = rec.status === 'running';
      const failed =
        rec.status === 'failed' ||
        rec.timedOut === true ||
        rec.killed === true ||
        (rec.status === 'exited' && rec.exitCode !== 0);
      return {
        kind: 'watch',
        id: rec.taskId,
        label: rec.description,
        status: running
          ? 'running'
          : rec.status === 'stopped'
            ? 'stopped'
            : failed
              ? 'failed'
              : 'done',
        startedAt: rec.startedAt,
        ...(lastOutputAt !== undefined ? { lastActivityAt: lastOutputAt } : {}),
        ...(lastLine !== undefined ? { detail: lastLine } : {}),
        canStop: running,
        ...(running ? {} : { endedAt: rec.endedAt ?? rec.startedAt }),
        command: rec.command,
        outputFile: rec.outputFile,
        ...(rec.timeoutSec !== undefined ? { timeoutSec: rec.timeoutSec } : {}),
        ...(rec.checkInSec !== undefined ? { checkInSec: rec.checkInSec } : {}),
        ...(running ? { nextCheckInAt: this.host.watch.nextCheckInAt(rec) } : {}),
        ...(rec.exitCode !== undefined ? { exitCode: rec.exitCode } : {}),
        ...(rec.timedOut ? { timedOut: true } : {}),
      };
    });
  }

  /**
   * Deliver a watch's completion into its chat as a new turn. Lazy-hydrates a chat that's on disk but
   * not in memory; drops silently if the chat was deleted.
   */
  async deliver(chatId: string, message: string, restricted?: true): Promise<void> {
    const { host } = this;
    if (!host.startup.ensureLoaded(chatId)) {
      host.logger.warn({ chatId }, 'watch: chat gone, dropping completion');
      return;
    }
    await host.intake.sendInput({
      chatId,
      message,
      localId: randomUUID(),
      origin: 'machine',
      restricted: restricted === true,
    });
  }
}
