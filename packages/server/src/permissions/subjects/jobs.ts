import type { SensitiveUse } from '@patch/wire';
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

/** For a job written with the settings of a webhook of its own. */
const armsItsWebhook = (body: unknown): SensitiveUse[] => {
  const trigger = field(body, 'trigger');
  const settings = {
    handshake: field(trigger, 'handshake'),
    secret: field(trigger, 'secret'),
  } as Parameters<typeof armsHandshake>[0];
  return armsHandshake(settings)
    ? [
        use('webhook.handshake', {
          webhook: textField(trigger, 'addressName') ?? textField(body, 'name'),
        }),
      ]
    : [];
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

/** A job made over REST belongs to no chat, so it outlives the one that asked. */
export const createJob: Subject = async (req, look) => {
  const { body } = req;
  // An id in use is answered with the job that has it, which is another action: reading it.
  if (runsCommand(body) || field(body, 'id') !== undefined) return 'never';
  const { name: _name, trigger, ...rest } = (body ?? {}) as Record<string, unknown>;
  const about = {
    name: textField(body, 'name'),
    trigger: wordsOf(without(trigger, SECRETS)),
    folder: textField(field(body, 'action'), 'folder'),
  };
  return {
    shows: 'all',
    body: await keepingToolsOff(body, req, look),
    uses: [
      use('job.create-lasting', { ...about, does: wordsOf(rest) }),
      ...(field(field(body, 'action'), 'startHidden') === true
        ? [use('job.create-hidden', about)]
        : []),
      ...armsItsWebhook(body),
    ],
  };
};

export const listJobs: Subject = () => need('job.list', {});

export const readJob =
  (what: string): Subject =>
  (req, look) =>
    need('job.read', { job: jobOf(req, look), what });

export const changeJob =
  (change: string): Subject =>
  (req, look) =>
    need(
      'job.change',
      { job: jobOf(req, look), change, value: wordsOf(without(req.body, SECRETS)) },
      { shows: 'all' },
    );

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
      ...armsItsWebhook(body),
    ],
    shows: 'all',
    body: await keepingToolsOff(body, req, look),
  };
};

export const runJob: Subject = async (req, look) => {
  const { body } = req;
  const draft = field(body, 'draft');
  if (!isRecord(body) || draft === undefined) return changeJob('Run it now')(req, look);
  if (runsCommand(draft)) return 'never';
  return {
    uses: [
      use('job.run-draft', { job: jobOf(req, look), change: wordsOf(without(body, SECRETS)) }),
    ],
    shows: 'all',
    body: { ...body, draft: await keepingToolsOff(draft, req, look) },
  };
};

export const jobOutsideAccess: Subject = (req, look) =>
  need(
    'job.outside-access',
    { job: jobOf(req, look), full: field(req.body, 'full') === true },
    { shows: ['full'] },
  );
