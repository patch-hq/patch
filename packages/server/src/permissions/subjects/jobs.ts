import type { Use } from '@patch/wire/access';
import { armsHandshake } from '@patch/wire/jobs';
import {
  field,
  isRecord,
  named,
  need,
  textField,
  use,
  without,
  wordsOf,
  type AgentRequest,
  type Lookups,
  type Subject,
} from '../stance.js';

const jobOf = ({ params }: AgentRequest, look: Lookups): string =>
  named(look.job(params['id']!), params['id']!);

const SECRETS = ['secret'];

/**
 * A command is held to what its chat may run (its shell tool, its folder, this computer's keys) by the
 * chat's own host, so an agent writes one there (`permission/jobNeeds.ts`) and never here.
 */
const runsCommand = (body: unknown): boolean =>
  field(field(body, 'action'), 'type') === 'script' || (field(body, 'gate') ?? null) !== null;

/** A job that listens on a webhook reads what it receives, as a subscription does, and one made for it may open to whoever posts first. */
const triggerUses = (body: unknown, look: Lookups): Use[] => {
  const { trigger, name, filter } = (body ?? {}) as Record<string, unknown>;
  const { address, group, addressName, handshake, secret } = (trigger ?? {}) as Record<
    string,
    never
  >;
  const target = address ?? group;
  return [
    ...(target === undefined
      ? []
      : [
          use('webhook.wake', {
            target: named(look.webhook(target) ?? look.webhookGroup(target), target),
            filter: typeof filter === 'string' ? filter : undefined,
            description: typeof name === 'string' ? name : undefined,
          }),
        ]),
    ...(armsHandshake({ handshake, secret })
      ? [use('webhook.change', { webhook: addressName ?? name, change: 'Arm its handshake' })]
      : []),
  ];
};

/** What an agent writes to a job, with the tools a person switched off in its own chat kept off in the chats it starts. */
const keepingToolsOff = async (
  written: unknown,
  { chatId }: AgentRequest,
  look: Lookups,
): Promise<unknown> => {
  const off = (await look.chat(chatId))?.disabledTools ?? [];
  if (off.length === 0 || !isRecord(written)) return written;
  const { disabledTools } = written;
  const own: unknown[] = Array.isArray(disabledTools) ? disabledTools : [];
  return { ...written, disabledTools: [...new Set([...own, ...off])] };
};

/** A job made over REST outlives the chat that asked, unless it is one of that chat's own subscriptions (`ownerChatId`). */
export const createJob: Subject = async (req, look) => {
  const { body } = req;
  if (runsCommand(body)) return 'never';
  // An id in use is answered with the job that has it, which is another request: seeing it.
  const id = field(body, 'id');
  const { name: _name, trigger, ...rest } = (body ?? {}) as Record<string, unknown>;
  return {
    body: await keepingToolsOff(body, req, look),
    uses: [
      use('job.create', {
        name: textField(body, 'name'),
        trigger: wordsOf(without(trigger, SECRETS)),
        folder: textField(field(body, 'action'), 'folder'),
        lasting: true,
        ...(field(field(body, 'action'), 'startHidden') === true ? { hidden: true } : {}),
        does: wordsOf(rest),
      }),
      ...(id === undefined
        ? []
        : [use('jobs.see', { job: named(look.job(String(id)), String(id)), what: 'All of it' })]),
      ...triggerUses(body, look),
    ],
  };
};

export const listJobs: Subject = () => need('jobs.see', { what: 'Every job' });

export const readJob =
  (what: string): Subject =>
  (req, look) =>
    need('jobs.see', { job: jobOf(req, look), what });

export const changeJob =
  (change: string): Subject =>
  (req, look) =>
    need('job.change', {
      job: jobOf(req, look),
      change,
      value: wordsOf(without(req.body, SECRETS)),
    });

export const editJob: Subject = async (req, look) => {
  const { body } = req;
  if (runsCommand(body)) return 'never';
  return {
    uses: [
      use('job.change', {
        job: jobOf(req, look),
        change: 'Change it',
        value: wordsOf(without(body, SECRETS)),
      }),
      ...triggerUses(body, look),
    ],
    body: await keepingToolsOff(body, req, look),
  };
};

export const runJob: Subject = async (req, look) => {
  const { body } = req;
  const draft = field(body, 'draft');
  if (!isRecord(body) || draft === undefined) return changeJob('Run it now')(req, look);
  if (runsCommand(draft)) return 'never';
  return {
    uses: [use('job.run', { job: jobOf(req, look), change: wordsOf(without(body, SECRETS)) })],
    body: { ...body, draft: await keepingToolsOff(draft, req, look) },
  };
};

/** Letting a job use the account's settings gives it all of them, so it is asked every time. Taking that away is one more change to the job. */
export const jobOutsideAccess: Subject = (req, look) =>
  field(req.body, 'full') === true
    ? need('access.change', {
        setting: `What ${jobOf(req, look)} may do when outside content starts it`,
        to: 'Use my settings',
      })
    : need('job.change', {
        job: jobOf(req, look),
        change: 'Ask every time in a run outside content starts',
      });
