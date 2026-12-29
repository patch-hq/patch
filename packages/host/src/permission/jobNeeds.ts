// A chat's job, held to what that chat may itself do: start a chat, run a command unasked, message a chat.
// Whatever is beyond that is what the job needs a person to allow.

import type { SensitiveUse } from '@patch/wire';
import { startUnder, type StartRequest } from '../chat/confinement.js';
import type { Daemon } from '../chatRunner.js';
import { armsHandshake, type SpawnAction } from '@patch/wire/jobs';
import type { Job, JobAction, JobCreateBody, JobPatchBody } from '../jobs-interface.js';
import { refuse } from '../control/errors.js';
import { reachesHostKeys } from '../keyGuard.js';
import { patchHomeOf } from '../meta.js';
import { prompts } from '../promptStore.js';
import type { PinnedFolder } from './folder.js';
import { saidWords } from './words.js';

type Body = Omit<JobPatchBody, 'archived'> & Pick<JobCreateBody, 'ownerChatId'>;

export interface HeldJob<B> {
  /** The body with its folders and modes resolved: what is written. */
  body: B;
  needs: SensitiveUse[];
  pins: PinnedFolder[];
}

export const jobLabel = (job: Pick<Job, 'id' | 'name'>): string => `${job.name} (${job.id})`;

/** The first turn an action sends. */
const told = ({ skill, prompt }: { skill?: string; prompt?: string }): string =>
  [skill && `/${skill}`, prompt].filter(Boolean).join('\n');

const goalWords = (set: SpawnAction['goals']): string | undefined =>
  set?.goals
    .map(({ title, instructions, items }) =>
      [title, instructions, ...items.map((item) => `- ${item.text}`)].filter(Boolean).join('\n'),
    )
    .join('\n\n');

/** Said by the card for what the job starts or sends, or set by this host. */
const SAID_OF_JOB = [
  'name',
  'action',
  'ownerChatId',
  'restricted',
  'disabledTools',
  'commandChatId',
];
const SAID_OF_ACTION = [
  ...['type', 'hostId', 'folder', 'chatId', 'prompt', 'skill', 'command', 'goals'],
  ...['model', 'preferredAccountId', 'permissionMode'],
];
const without = (value: object, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));

/** The rest of a job, for that card: when it runs, and what else its chats are told. */
function restOf(body: Body): string | undefined {
  const action = without(body.action ?? {}, SAID_OF_ACTION);
  const rest = {
    ...without(body, SAID_OF_JOB),
    ...(Object.keys(action).length > 0 ? { action } : {}),
  };
  return Object.keys(rest).length > 0 ? saidWords(rest) : undefined;
}

export function heldJob<B extends Body>(
  daemon: Pick<Daemon, 'chatState' | 'hostId' | 'metaStore' | 'permissionMode' | 'newChatModel'>,
  chatId: string,
  body: B,
  /** The job's name when the body does not change it. */
  name: string | undefined = body.name,
  /** The person is already shown all of the body. */
  shownWhole = false,
): HeldJob<B> {
  const parent = daemon.chatState.require(chatId);
  const { action, gate, trigger } = body;
  const needs: SensitiveUse[] = [];
  const pins: PinnedFolder[] = [];
  const job = shownWhole ? undefined : restOf(body);
  const about = (folder: string) => ({
    ...(name !== undefined ? { name } : {}),
    ...(trigger !== undefined ? { trigger: saidWords(trigger) } : {}),
    folder,
  });

  const start = (at: { hostId: string }, request: StartRequest) => {
    const started = startUnder(parent, {
      ...request,
      name,
      job,
      ...(at.hostId !== daemon.hostId ? { computer: at.hostId } : {}),
    });
    needs.push(...started.needs);
    if (started.pinned !== undefined) pins.push(started.pinned);
    return started;
  };
  /** A command run unasked, as a watch is. */
  const command = <C extends { hostId: string; folder: string; command: string }>(
    kind: 'script' | 'gate',
    asked: C,
  ): C => {
    const guard = { patchHome: patchHomeOf(daemon.metaStore), cwd: asked.folder };
    if (reachesHostKeys('patch_job', { command: asked.command }, guard)) {
      throw refuse(403, 'host_keys', prompts.text('denial.host-keys'));
    }
    const { folder } = start(asked, { kind: 'job', folder: asked.folder, prompt: asked.command });
    if (daemon.permissionMode.restrictedNow(chatId)) {
      needs.push({
        action: 'job.restricted-command',
        subject: { ...about(folder), kind, command: asked.command },
      });
    }
    return { ...asked, folder };
  };
  const does = (asked: JobAction): JobAction => {
    if (asked.type === 'script') return command('script', asked);
    if (asked.type === 'message') {
      // Sent for a related chat too: the server decides about those.
      if (asked.chatId !== chatId) {
        needs.push({
          action: 'chat.send',
          subject: { chat: asked.chatId, text: told(asked), ...(job !== undefined ? { job } : {}) },
        });
      }
      return asked;
    }
    const { folder, permissionMode } = start(asked, {
      kind: 'chat',
      folder: asked.folder,
      permissionMode: asked.permissionMode,
      prompt: told(asked),
      goal: goalWords(asked.goals),
      model: daemon.newChatModel(asked.model),
      preferredAccountId: asked.preferredAccountId,
    });
    if (asked.startHidden) {
      needs.push({
        action: 'job.create-hidden',
        subject: { ...about(folder), does: saidWords(asked) },
      });
    }
    if (asked.type === 'continue' && asked.shareKey) {
      needs.push({
        action: 'job.join-chats',
        subject: { ...about(folder), key: asked.key ?? '(none)', does: saidWords(asked) },
      });
    }
    return { ...asked, folder, permissionMode };
  };

  // Listening on an address or group that is already there reads what it receives, as a subscription does.
  if (trigger?.type === 'webhook') {
    const { address, group } = trigger as { address?: string; group?: string };
    const target = address ?? group;
    if (target !== undefined) {
      needs.push({
        action: 'webhook.subscribe',
        subject: {
          target,
          ...(typeof body.filter === 'string' ? { filter: body.filter } : {}),
          ...(name !== undefined ? { description: name } : {}),
        },
      });
    }
    const { addressName, handshake, secret } = trigger as Partial<
      Extract<typeof trigger, { check: unknown }>
    >;
    if (armsHandshake({ handshake, secret })) {
      needs.push({ action: 'webhook.handshake', subject: { webhook: addressName ?? name } });
    }
  }
  const held: B = {
    ...body,
    ...(action ? { action: does(action) } : {}),
    ...(gate ? { gate: command('gate', gate) } : {}),
  };
  return { body: held, needs, pins };
}

/** A chat's new job: its own, whatever chat the body named, or with no owner one that outlives it. */
export function heldNewJob(
  daemon: Parameters<typeof heldJob>[0],
  chatId: string,
  body: JobCreateBody,
): HeldJob<JobCreateBody> {
  const held = heldJob(daemon, chatId, body, body.name, body.ownerChatId === undefined);
  if (body.ownerChatId !== undefined) {
    return { ...held, body: { ...held.body, ownerChatId: chatId } };
  }
  const { name, trigger, ...rest } = held.body;
  return {
    ...held,
    needs: [
      {
        action: 'job.create-lasting',
        subject: { name, trigger: saidWords(trigger), does: saidWords(rest) },
      },
      ...held.needs,
    ],
  };
}
