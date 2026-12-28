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

const runsCommand = (body: unknown): { kind: 'script' | 'gate'; command: string } | undefined => {
  const action = field(body, 'action');
  const [kind, from] =
    field(action, 'type') === 'script'
      ? (['script', action] as const)
      : (['gate', field(body, 'gate')] as const);
  return from === undefined || from === null
    ? undefined
    : { kind, command: textField(from, 'command') ?? '' };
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
  const { body, restricted } = req;
  const { name: _name, trigger, ...rest } = (body ?? {}) as Record<string, unknown>;
  const about = {
    name: textField(body, 'name'),
    trigger: wordsOf(without(trigger, SECRETS)),
    folder: textField(field(body, 'action'), 'folder'),
  };
  const command = runsCommand(body);
  return {
    shows: 'all',
    body: await keepingToolsOff(body, req, look),
    uses: [
      use('job.create-lasting', { ...about, does: wordsOf(rest) }),
      ...(field(field(body, 'action'), 'startHidden') === true
        ? [use('job.create-hidden', about)]
        : []),
      ...(restricted && command ? [use('job.restricted-command', { ...about, ...command })] : []),
    ],
  };
};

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

export const editJob: Subject = async (req, look) => ({
  uses: [
    use('job.change', {
      job: jobOf(req, look),
      change: 'Change it',
      value: wordsOf(without(req.body, SECRETS)),
    }),
  ],
  shows: 'all',
  body: await keepingToolsOff(req.body, req, look),
});

export const runJob: Subject = async (req, look) => {
  const { body } = req;
  const draft = field(body, 'draft');
  if (!isRecord(body) || draft === undefined) return changeJob('Run it now')(req, look);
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
