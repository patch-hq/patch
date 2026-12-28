import {
  field,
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

/** A job made over REST belongs to no chat, so it outlives the one that asked. */
export const createJob: Subject = ({ body, restricted }) => {
  const { name: _name, trigger, ...rest } = (body ?? {}) as Record<string, unknown>;
  const about = {
    name: textField(body, 'name'),
    trigger: wordsOf(without(trigger, SECRETS)),
    folder: textField(field(body, 'action'), 'folder'),
  };
  const command = runsCommand(body);
  return {
    shows: 'all',
    uses: [
      use('job.create-lasting', { ...about, does: wordsOf(rest) }),
      ...(field(field(body, 'action'), 'startHidden') === true
        ? [use('job.create-hidden', about)]
        : []),
      ...(restricted && command ? [use('job.restricted-command', { ...about, ...command })] : []),
    ],
  };
};

export const changeJob =
  (change: string): Subject =>
  (req, look) =>
    need(
      'job.change',
      { job: jobOf(req, look), change, value: wordsOf(without(req.body, SECRETS)) },
      { shows: 'all' },
    );

export const runJob: Subject = (req, look) => {
  const draft = field(req.body, 'draft');
  return draft === undefined
    ? changeJob('Run it now')(req, look)
    : need('job.run-draft', { job: jobOf(req, look), change: wordsOf(req.body) }, { shows: 'all' });
};

export const jobOutsideAccess: Subject = (req, look) =>
  need(
    'job.outside-access',
    { job: jobOf(req, look), full: field(req.body, 'full') === true },
    { shows: ['full'] },
  );
