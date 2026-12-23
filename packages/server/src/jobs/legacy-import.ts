// First boot after the move to `fires/`: the five directories the dispatcher
// used to keep (held, queued, inflight, pending, exec-fires) become fires, and
// each old directory is renamed `<name>.migrated` so a bad import can be undone.
// Nothing is imported when none of them exists, which is every boot after the first.

import { existsSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type {
  ChatInputEvent,
  ChatSpawnRequestEvent,
  JobExecRequestEvent,
  JobSource,
  WireEvent,
} from '@patch/wire';
import { FireDir } from './fire-dir.js';
import type { Delivery, Fire, LiveFire } from './fire.js';
import type { RunTrigger } from './outcomes.js';
import type { JobAction } from './types.js';

const DIRS = ['held', 'queued', 'inflight', 'pending', 'exec-fires'] as const;

interface OldHeld {
  fireId: string;
  jobId: string;
  payload: unknown;
  trigger: RunTrigger;
  heldAt: number;
}

/** A buffered or queued fire; `queued/` adds `concurrency`. */
interface OldPending {
  jobName?: string;
  lateNotified?: boolean;
  gateOutput?: string;
  jobId: string;
  fireId: string;
  event: ChatSpawnRequestEvent | ChatInputEvent | JobExecRequestEvent;
  createdAt: number;
  chatId: string;
  localId: string;
  trigger: RunTrigger;
  payloadDigest: string;
  actionType: JobAction['type'];
  hostId: string | null;
  folder?: string;
  concurrency?: number;
  timeoutMs?: number;
  scope?: string;
  ensureInput?: ChatInputEvent;
  model?: string;
}

interface OldSlot {
  jobId: string;
  chatId: string;
  localId: string;
  acquiredAt: number;
  concurrency: number;
  timeoutMs?: number;
  scope?: string;
  trigger: RunTrigger;
  actionType: JobAction['type'];
  hostId: string | null;
  folder?: string;
}

interface OldScriptFire {
  fireId: string;
  jobId: string;
  trigger: RunTrigger;
  payloadDigest: string;
  hostId: string | null;
  folder?: string;
  ts: number;
}

const opt = <K extends string, V>(key: K, v: V | undefined): { [P in K]?: V } =>
  (v === undefined ? {} : { [key]: v }) as { [P in K]?: V };

function pending(e: OldPending, state: 'queued' | 'waiting_host'): LiveFire {
  const where = { hostId: e.hostId, ...opt('folder', e.folder) };
  const ev = e.event;
  // `ensureInput` held the message when the event was the spawn, so either carries it.
  const delivery: Delivery =
    ev.type === 'job.exec_request'
      ? { kind: 'exec', ...where, timeoutMs: ev.timeoutMs, command: ev.command, view: ev.payload }
      : {
          kind: 'chat',
          actionType: e.actionType,
          ...where,
          chatId: e.chatId,
          localId: e.localId,
          message: ev.type === 'chat.input' ? ev.message : (ev.prompt ?? ''),
          source: (ev.source ?? { kind: 'job', jobId: e.jobId }) as JobSource,
          ...(ev.type === 'chat.spawn_request'
            ? {
                create: {
                  hidden: ev.hidden,
                  ...opt('model', ev.model),
                  ...opt('permissionMode', ev.permissionMode),
                  ...opt('preferredAccountId', ev.preferredAccountId),
                  ...opt('goals', ev.goals),
                  ...opt('loop', ev.loop),
                },
                ...(e.actionType === 'spawn' ? { mustCreate: true as const } : {}),
              }
            : {}),
          ...opt('model', e.model),
        };
  return {
    id: e.fireId,
    jobId: e.jobId,
    trigger: e.trigger,
    createdAt: e.createdAt,
    state,
    payloadDigest: e.payloadDigest,
    delivery,
    slot: false,
    ...opt('scope', e.scope),
    ...opt('jobName', e.jobName),
    ...opt('limit', e.concurrency),
    ...opt('timeoutMs', e.timeoutMs),
    ...(e.lateNotified === true ? { lateNotified: true as const } : {}),
    ...opt('gateOutput', e.gateOutput),
  };
}

function slot(s: OldSlot, script: OldScriptFire | undefined): LiveFire {
  const prefix = `job-${s.jobId}-`;
  const id = s.localId.startsWith(prefix) ? s.localId.slice(prefix.length) : s.localId;
  const where = { hostId: s.hostId, ...opt('folder', s.folder) };
  return {
    id,
    jobId: s.jobId,
    trigger: s.trigger,
    createdAt: script?.ts ?? s.acquiredAt,
    state: 'running',
    payloadDigest: script?.payloadDigest ?? '',
    delivery: s.chatId.startsWith('exec-')
      ? { kind: 'exec', ...where, timeoutMs: 0, command: '' }
      : {
          kind: 'chat',
          actionType: s.actionType,
          ...where,
          chatId: s.chatId,
          localId: s.localId,
          message: '',
          source: { kind: 'job', jobId: s.jobId },
        },
    limit: s.concurrency,
    slot: true,
    sentAt: s.acquiredAt,
    ...opt('scope', s.scope),
    ...opt('timeoutMs', s.timeoutMs),
  };
}

export interface LegacyImport {
  fires: Fire[];
  /** Renames the old directories; call once the fires are on disk. */
  retire: () => void;
}

export function readLegacyFires(dataDir: string, logger: Logger): LegacyImport {
  const present = DIRS.filter((d) => {
    if (!existsSync(join(dataDir, d))) return false;
    if (!existsSync(join(dataDir, `${d}.migrated`))) return true;
    // An older build run after the move recreates its empty directories; with no
    // records in it there is nothing to ignore, so remove it quietly.
    if (readdirSync(join(dataDir, d)).length === 0) {
      try {
        rmdirSync(join(dataDir, d));
      } catch (err) {
        logger.warn(
          { dir: d, err: (err as Error).message },
          'jobs: could not remove an empty old directory',
        );
      }
      return false;
    }
    logger.error(
      { dir: d },
      'jobs: an old directory is back beside its migrated copy, ignoring it',
    );
    return false;
  });
  const read = <T>(name: string): T[] =>
    present.includes(name as (typeof DIRS)[number])
      ? new FireDir<T>(join(dataDir, name), logger, `old ${name} record`, 'warn')
          .list()
          .map((r) => r.entry)
      : [];
  const fires = new Map<string, Fire>();
  const scripts = new Map(read<OldScriptFire>('exec-fires').map((s) => [s.fireId, s]));
  for (const s of scripts.values()) {
    fires.set(s.fireId, {
      id: s.fireId,
      jobId: s.jobId,
      trigger: s.trigger,
      createdAt: s.ts,
      state: 'unanswered',
      payloadDigest: s.payloadDigest,
      slot: false,
      delivery: {
        kind: 'exec',
        hostId: s.hostId,
        ...opt('folder', s.folder),
        timeoutMs: 0,
        command: '',
      },
    });
  }
  for (const s of read<OldSlot>('inflight')) {
    const f = slot(s, scripts.get(s.localId.slice(`job-${s.jobId}-`.length)));
    fires.set(f.id, f);
  }
  for (const e of read<OldPending>('pending')) fires.set(e.fireId, pending(e, 'waiting_host'));
  for (const e of read<OldPending>('queued')) fires.set(e.fireId, pending(e, 'queued'));
  for (const h of read<OldHeld>('held')) {
    fires.set(h.fireId, {
      id: h.fireId,
      jobId: h.jobId,
      trigger: h.trigger,
      createdAt: h.heldAt,
      state: 'held',
      payload: h.payload,
    });
  }
  return {
    fires: [...fires.values()],
    retire: () => {
      for (const d of present) {
        try {
          renameSync(join(dataDir, d), join(dataDir, `${d}.migrated`));
        } catch (err) {
          logger.error(
            { dir: d, err: (err as Error).message },
            'jobs: could not retire an imported directory',
          );
        }
      }
    },
  };
}

/**
 * Webhook deliveries the old outbox was still holding go to the message queue, which
 * keeps them from now on; the directory is renamed `.migrated`.
 */
export function importWebhookOutbox(
  dataDir: string,
  logger: Logger,
  send: (hostId: string, event: WireEvent) => boolean,
): void {
  const dir = join(dataDir, 'subscription-outbox');
  if (!existsSync(dir) || existsSync(`${dir}.migrated`)) return;
  const entries = new FireDir<{ hostId: string | null; event: WireEvent }>(
    dir,
    logger,
    'old webhook delivery',
    'warn',
  ).list();
  for (const { entry } of entries) {
    if (entry.hostId === null || !send(entry.hostId, entry.event)) {
      logger.error(
        { hostId: entry.hostId },
        'webhook: an old held delivery could not be handed on',
      );
    }
  }
  renameSync(dir, `${dir}.migrated`);
}
