import {
  DEFAULT_BEDTIME_END,
  PROTECTED_SETTING_PATHS,
  RETIRED_SETTING_PATHS,
  addressWords,
  type SharedSettings,
} from '@patch/wire';
import { newlyRunEverywhere } from '../runs-everywhere.js';
import {
  field,
  isRecord,
  named,
  need,
  orEmpty,
  textField,
  use,
  wordsOf,
  type AgentRequest,
  type Lookups,
  type Subject,
} from '../stance.js';

/** An `end` of null is the default end. */
export const changeTvBedtime: Subject = ({ body }) => {
  const end = field(body, 'end');
  return need(
    'account.tv-bedtime',
    { start: field(body, 'start'), end: end === null ? DEFAULT_BEDTIME_END : end },
    { shows: ['start', 'end'] },
  );
};

export const pairDevice: Subject = () => need('account.pair-device', {});
export const approveSignIn: Subject = ({ params }, look) =>
  need('account.pair-device', { device: look.signIn(params['id']!) ?? params['id'] });
export const seeSignIns: Subject = () => need('account.waiting-sign-ins', {});
/** Two that wait may share a label. */
export const refuseSignIn: Subject = ({ params }, look) =>
  need('account.refuse-sign-in', { device: named(look.signIn(params['id']!), params['id']!) });
export const switchBugReports: Subject = ({ body }) =>
  need('account.bug-reporting', { on: field(body, 'enabled') }, { shows: ['enabled'] });
export const reportBug: Subject = ({ body }) => {
  const { title, description, ...also } = isRecord(body) ? body : {};
  return need(
    'account.bug-report',
    { title, report: description, also: Object.keys(also).length > 0 ? wordsOf(also) : undefined },
    { shows: 'all' },
  );
};
export const joinCode: Subject = () => need('account.join-code', {});
export const deviceToken: Subject = ({ body }) =>
  need(
    'account.device-token',
    { label: [textField(body, 'label'), textField(body, 'kind')].filter(Boolean).join(', ') },
    { shows: ['label', 'kind'] },
  );

/** Unnamed, it is the device of that id when there is one, else the computer: as the route reads it. */
export const revoke: Subject = ({ body }, look) => {
  const id = textField(body, 'id');
  const kind = field(body, 'kind');
  const device = id === undefined ? undefined : look.device(id);
  const isDevice = kind === undefined ? device !== undefined : kind === 'surface';
  const shows = ['id', 'kind'];
  return isDevice || id === undefined
    ? need('account.remove-device', { device: id && named(device, id) }, { shows })
    : need('computer.remove', { computer: id }, { shows });
};

/** What may be shown of a body that can hold a credential. Anything else it says is named, not shown. */
const SHOWN = new Set([
  'label',
  'auto',
  'strategy',
  'accountId',
  'workspaceId',
  'bedrock',
  'hostId',
  'awsProfile',
  'awsRegion',
  'regionPrefix',
  'monthlyCapUsd',
]);
function openly(body: unknown, look: Lookups): string | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const parts = Object.entries(body).map(([key, value]) =>
    key === 'accountIds' && Array.isArray(value)
      ? value.map((id) => named(look.account(String(id)), String(id))).join(', ')
      : SHOWN.has(key)
        ? `${key} ${typeof value === 'string' ? orEmpty(value) : JSON.stringify(value)}`
        : `a new ${key}`,
  );
  return parts.length === 0 ? undefined : parts.join(', ');
}

export const changeAccounts =
  (change: string, backend?: string): Subject =>
  ({ params, body }, look) => {
    const id = params['accountId'];
    return need(
      'account.accounts',
      {
        backend: backend ?? params['backendId'] ?? params['agentId'],
        change: [change, id && named(look.account(id), id), openly(body, look)]
          .filter(Boolean)
          .join(': '),
      },
      { shows: 'all' },
    );
  };

const keyOf = ({ params, query }: AgentRequest): string | undefined =>
  params['keyId'] ??
  params['endpointId'] ??
  (typeof query['url'] === 'string' ? query['url'] : undefined);

export const changeKey =
  (change: string, key?: string): Subject =>
  (req, look) => {
    const known = key ?? keyOf(req);
    const { url, ...rest } = (req.body ?? {}) as Record<string, unknown>;
    const says = openly(known === undefined ? rest : req.body, look);
    const of = known ?? url;
    return need(
      'account.keys',
      {
        key: typeof of === 'string' ? addressWords(of) : of,
        change: [change, says].filter(Boolean).join(': '),
      },
      { shows: 'all', showsQuery: known === req.query['url'] ? ['url'] : [] },
    );
  };

/** An agent's call opens a phone's microphone with nobody pressing anything. */
const answersItself = (s: Pick<SharedSettings, 'agentsCanCall' | 'agentCallAutoAnswer'>): boolean =>
  s.agentsCanCall && s.agentCallAutoAnswer;

/** An agent never writes the setting that decides what it may do, inside a larger write either. */
export const changeSettings: Subject = ({ body }, look) => {
  const changes = body !== null && typeof body === 'object' ? Object.entries(body) : [];
  const kept = [...PROTECTED_SETTING_PATHS, ...RETIRED_SETTING_PATHS];
  if (changes.some(([path]) => kept.includes(path))) return 'never';
  const now = look.settings();
  const runs = newlyRunEverywhere(field(body, 'claudeSettingsJson'), now.claudeSettingsJson);
  const answers = !answersItself(now) && answersItself({ ...now, ...Object.fromEntries(changes) });
  const address = field(body, 'voiceAppAddress') ?? '';
  return {
    uses: [
      use('account.settings', {
        changes: changes.map(([path, value]) => ({
          path,
          value: typeof value === 'string' ? orEmpty(value) : JSON.stringify(value, null, 2),
        })),
      }),
      ...(runs.length > 0 ? [use('account.commands', { runs })] : []),
      ...(answers ? [use('account.auto-answer', {})] : []),
      ...(address !== '' && address !== now.voiceAppAddress
        ? [use('account.voice-address', {})]
        : []),
    ],
    shows: 'all',
  };
};

/** Only turning a hook off, whichever way it is written. */
const turnsOff = (body: unknown): boolean =>
  isRecord(body) && Object.keys(body).join() === 'enabled' && body['enabled'] === false;

/** `runs`: it may leave a hook running that did not run before, or not like that. */
export const changeHook =
  (change: string, { runs }: { runs: boolean }): Subject =>
  ({ params, body }, look) => {
    const id = params['id'];
    return need(
      'account.hooks',
      {
        hook: id === undefined ? textField(body, 'name') : named(look.hook(id), id),
        change,
        command: wordsOf(body),
        runs: runs && !turnsOff(body),
      },
      { shows: 'all' },
    );
  };

export const changeMemory =
  (change: string): Subject =>
  ({ params, body }, look) => {
    const id = params['id']!;
    return need(
      'account.memory',
      {
        memory: named(look.memory(id), id),
        change: [change, wordsOf(body)].filter(Boolean).join(': '),
      },
      { shows: 'all' },
    );
  };

export const changeServer =
  (change: string): Subject =>
  ({ body }) =>
    need(
      'account.server',
      { change: [change, wordsOf(body)].filter(Boolean).join(': ') },
      { shows: 'all' },
    );
