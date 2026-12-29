// The five directories the dispatcher used to keep (held, queued, inflight,
// pending, exec-fires) become fires. Every boot imports whatever of them exists,
// since an older build run after the move writes them again, and renames each to
// `<name>.migrated-<ts>` so nothing is lost and the import is not repeated.

import { existsSync, renameSync } from 'node:fs';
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
import { newMark } from './fire-prompt.js';
import { nameOf } from './fire-store.js';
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
          source: {
            // A record older than the mark carries a webhook's text without saying so.
            ...(e.trigger === 'webhook' ? { mark: newMark() } : {}),
            ...((ev.source ?? { kind: 'job', jobId: e.jobId }) as JobSource),
          },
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

/** A file in an old directory that could not become a fire. It stays in the renamed directory. */
export interface Unimportable {
  dir: string;
  name: string;
  jobId: string | null;
  trigger: RunTrigger | undefined;
  error: string;
}

export interface LegacyImport {
  fires: Fire[];
  unimportable: Unimportable[];
  /** Renames the old directories; call once the fires are on disk. */
  retire: () => void;
}

const JOB_ID = /j_[0-9A-Za-z]{26}/;

export function readLegacyFires(dataDir: string, logger: Logger, now: number): LegacyImport {
  const present = DIRS.filter((d) => existsSync(join(dataDir, d)));
  const unimportable: Unimportable[] = [];
  const live = new FireDir<Fire>(join(dataDir, 'fires'), logger, 'fire');
  const read = <T extends { jobId?: string; trigger?: RunTrigger }>(
    dir: (typeof DIRS)[number],
  ): Array<{ name: string; entry: T }> =>
    present.includes(dir)
      ? new FireDir<T>(join(dataDir, dir), logger, `old ${dir} record`, 'warn').list((name) =>
          unimportable.push({
            dir,
            name,
            jobId: JOB_ID.exec(name)?.[0] ?? null,
            trigger: undefined,
            error: 'the file could not be read',
          }),
        )
      : [];
  const fires = new Map<string, Fire>();
  const keep = (
    dir: string,
    name: string,
    entry: { jobId?: string; trigger?: RunTrigger },
    make: () => Fire,
  ): void => {
    try {
      const f = make();
      if (live.read(nameOf(f.id)) === null) fires.set(f.id, f);
    } catch (err) {
      unimportable.push({
        dir,
        name,
        jobId: entry.jobId ?? JOB_ID.exec(name)?.[0] ?? null,
        trigger: entry.trigger,
        error: (err as Error).message,
      });
    }
  };
  const scripts = new Map(
    read<OldScriptFire>('exec-fires').map(({ entry }) => [entry.fireId, entry]),
  );
  for (const { name, entry: s } of read<OldScriptFire>('exec-fires')) {
    keep('exec-fires', name, s, () => ({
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
    }));
  }
  for (const { name, entry: s } of read<OldSlot>('inflight')) {
    keep('inflight', name, s, () =>
      slot(s, scripts.get(s.localId.slice(`job-${s.jobId}-`.length))),
    );
  }
  for (const { name, entry: e } of read<OldPending>('pending'))
    keep('pending', name, e, () => pending(e, 'waiting_host'));
  for (const { name, entry: e } of read<OldPending>('queued'))
    keep('queued', name, e, () => pending(e, 'queued'));
  for (const { name, entry: h } of read<OldHeld>('held')) {
    keep('held', name, h, () => ({
      id: h.fireId,
      jobId: h.jobId,
      trigger: h.trigger,
      createdAt: h.heldAt,
      state: 'held',
      payload: h.payload,
    }));
  }
  return {
    fires: [...fires.values()],
    unimportable,
    retire: () => {
      for (const d of present) {
        try {
          renameSync(join(dataDir, d), join(dataDir, `${d}.migrated-${now}`));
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
 * keeps them from now on, restricted as any delivery is; the directory is renamed `.migrated`.
 */
export function importWebhookOutbox(
  dataDir: string,
  logger: Logger,
  send: (hostId: string, event: WireEvent) => boolean,
): void {
  const dir = join(dataDir, 'subscription-outbox');
  if (!existsSync(dir) || existsSync(`${dir}.migrated`)) return;
  const entries = new FireDir<{ hostId: string | null; event: ChatInputEvent }>(
    dir,
    logger,
    'old webhook delivery',
    'warn',
  ).list();
  for (const { entry } of entries) {
    if (entry.hostId === null || !send(entry.hostId, { ...entry.event, restricted: true })) {
      logger.error(
        { hostId: entry.hostId },
        'webhook: an old held delivery could not be handed on',
      );
    }
  }
  renameSync(dir, `${dir}.migrated`);
}
