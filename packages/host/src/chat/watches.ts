import { randomUUID } from 'node:crypto';
import { join, relative } from 'node:path';
import { privateDir } from '@patch/wire/private-dir';
import type { PermissionMode, RunningItem } from '@patch/wire';
import { CodexRuntime } from '../codexRuntime.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import {
  DEFAULT_CHECK_IN_MS,
  WATCH_PREFIX,
  type WatchProgress,
  type WatchRecord,
} from '../watch.js';
import { reaches } from '../keyGuard.js';
import { escapesFolder } from '../pathEscape.js';
import { pinFolder, unmoved } from '../permission/folder.js';
import type { Work } from '../permission/work.js';
import { prompts } from '../promptStore.js';
import { assertShellOn, startUnder } from './confinement.js';
import { restrictedPatchHome, restriction } from './restriction.js';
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
  'lifecycle' | 'intake' | 'startup' | 'watch' | 'permissionMode'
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

  /** What a watch in this chat runs as, and where; throws when it may not run at all. */
  confine(
    chatId: string,
    command: string,
    within: string,
    restricted: boolean,
    approvedMode?: PermissionMode,
  ): WatchLaunch {
    const { host } = this;
    const chat = host.chatState.require(chatId);
    assertShellOn(chat);
    const { folder } = chat;
    const cwd = pinFolder(within).path;
    if (cwd !== within && escapesFolder(relative(pinFolder(folder).path, cwd))) {
      throw new WatchRefusedError(`${within} now leads to ${cwd}, outside the chat's folder.`);
    }
    const harness = host.chatState.harnessOf(chatId);
    const configDir = HARNESS_TRAITS[harness].configDir(chatDirOf(host.metaStore, chatId));
    const guard = {
      patchHome: patchHomeOf(host.metaStore),
      cwd,
      only: restrictedPatchHome(host, chatId, restricted),
      own: configDir,
    };
    if (reaches({ commands: [command] }, guard)) {
      throw new WatchRefusedError(prompts.text('denial.host-keys'));
    }
    const own = host.permissionMode.of(chatId);
    return watchLaunch(
      {
        sandbox: HARNESS_TRAITS[harness].watchSandbox,
        mode: approvedMode ?? (restricted ? restriction(own).permissionMode : own),
        folder,
        claudeSettings: () => claudeSettingsFiles(folder, configDir),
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

  /** A watch worked out in full: what it needs, and what starts it. It runs in the chat's own folder, or in `cwd`. */
  prepare(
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
  ): Work<WatchRecord> {
    const { host } = this;
    const parent = host.chatState.require(chatId);
    const { needs, pinned, permissionMode } = startUnder(parent, {
      kind: 'watch',
      folder: opts.cwd,
      prompt: opts.command,
      watch: {
        timeoutSec: opts.timeoutSec,
        ...(opts.wakeOnMatch !== undefined ? { wakeOnMatch: opts.wakeOnMatch } : {}),
        rerunOnReboot: opts.rerunOnReboot ?? true,
      },
    });
    const folder = pinned!;
    // Absent, the watch follows the chat's own mode, on a reboot's run too.
    const approvedMode = permissionMode !== parent.permissionMode ? permissionMode : undefined;
    const watch = {
      ...opts,
      chatId,
      cwd: folder.path,
      ...(approvedMode !== undefined ? { approvedMode } : {}),
    };
    // One that cannot run is refused before the person is asked about it.
    const restricted = host.permissionMode.restrictedNow(chatId);
    this.confine(chatId, opts.command, folder.path, restricted, approvedMode);
    return {
      uses: needs,
      value: { watch, folder },
      run: () => {
        const rec = host.watch.start({ ...watch, cwd: unmoved(folder), restricted });
        host.logger.info({ chatId, taskId: rec.taskId }, 'watch: started');
        return rec;
      },
    };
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
  async deliver(chatId: string, text: string, restricted?: true): Promise<void> {
    const { host } = this;
    if (!host.startup.ensureLoaded(chatId)) {
      host.logger.warn({ chatId }, 'watch: chat gone, dropping completion');
      return;
    }
    await host.intake.sendInput({
      chatId,
      message: `${WATCH_PREFIX} ${text}`,
      localId: randomUUID(),
      origin: 'machine',
      started: { type: 'trigger', source: 'watch', detail: text },
      restricted: restricted === true,
    });
  }
}
