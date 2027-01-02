import { DEFAULT_BEDTIME_END, addressWords, type SharedSettings } from '@patch/wire';
import { PERSON_ONLY_SETTINGS, type Use } from '@patch/wire/access';
import { describeChange } from '@patch/wire/settings';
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
  const start = textField(body, 'start');
  const end = field(body, 'end');
  const to = end === null ? DEFAULT_BEDTIME_END : end;
  return need('device.show', {
    screen: 'TV',
    shows: start === undefined ? 'Move its bedtime' : `Bedtime from ${start} to ${to}`,
  });
};

export const pairDevice: Subject = () => need('device.add', {});
export const approveSignIn: Subject = ({ params }, look) =>
  need('device.add', { device: look.signIn(params['id']!) ?? params['id'] });
export const reportBug: Subject = ({ body }) => {
  const { title, description, ...also } = isRecord(body) ? body : {};
  return need('bug.report', {
    title,
    report: description,
    also: Object.keys(also).length > 0 ? wordsOf(also) : undefined,
  });
};
export const joinCode: Subject = () => need('computer.add', {});
export const deviceToken: Subject = ({ body }) =>
  need('device.add', {
    device: [textField(body, 'label'), textField(body, 'kind')].filter(Boolean).join(', '),
  });

/** Unnamed, it is the device of that id when there is one, else the computer: as the route reads it. */
export const revoke: Subject = ({ body }, look) => {
  const id = textField(body, 'id');
  const kind = field(body, 'kind');
  const device = id === undefined ? undefined : look.device(id);
  const isDevice = kind === undefined ? device !== undefined : kind === 'surface';
  return isDevice || id === undefined
    ? need('device.remove', { device: id && named(device, id) })
    : need('computer.remove', { computer: id });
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
    return need('ai-account.change', {
      backend: backend ?? params['backendId'] ?? params['agentId'],
      account: id && named(look.account(id), id),
      change: [change, openly(body, look)].filter(Boolean).join(': '),
    });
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
    return need('key.change', {
      key: typeof of === 'string' ? addressWords(of) : of,
      change: [change, says].filter(Boolean).join(': '),
    });
  };

/** An agent's call opens a phone's microphone with nobody pressing anything. */
const answersItself = (s: Pick<SharedSettings, 'agentsCanCall' | 'agentCallAutoAnswer'>): boolean =>
  s.agentsCanCall && s.agentCallAutoAnswer;

const shown = (value: unknown): string =>
  typeof value === 'string' ? orEmpty(value) : JSON.stringify(value, null, 2);

/** Agent access itself, whether the write is to it or ends the device check: each is asked about alone, every time. */
const askedAlone = (path: string, value: unknown, now: SharedSettings): boolean =>
  PERSON_ONLY_SETTINGS.includes(path) ||
  (path === 'experimentalComputerUse' && value === false && now.experimentalComputerUse);

/** In the words of its rows on the settings pages, or as it was sent when they do not show the whole of it. */
const accessChange = (path: string, value: unknown, now: SharedSettings): Use[] => {
  const rows = describeChange(path, value, now);
  return rows.length > 0
    ? rows.map((row) => use('access.change', { setting: row.label, to: row.value }))
    : [use('access.change', { setting: path, to: shown(value) })];
};

/** The person's own to decide, as the table says: who a call's microphone opens for, and where Patch Voice connects. */
export const changeSettings: Subject = ({ body }, look) => {
  // Every value is on the card, so each is read by its name.
  const changes = isRecord(body)
    ? Object.keys(body).map((path): [string, unknown] => [path, field(body, path)])
    : [];
  const now = look.settings();
  const address = field(body, 'voiceAppAddress') ?? '';
  const answers = !answersItself(now) && answersItself({ ...now, ...Object.fromEntries(changes) });
  if (answers || (address !== '' && address !== now.voiceAppAddress)) return 'never';
  const runs = newlyRunEverywhere(field(body, 'claudeSettingsJson'), now.claudeSettingsJson);
  const access = changes.filter(([path, value]) => askedAlone(path, value, now));
  const rest = changes.filter((change) => !access.includes(change));
  const uses: Use[] = [
    ...(rest.length > 0
      ? [
          use('setting.change', {
            changes: rest.map(([path, value]) => ({ path, value: shown(value) })),
          }),
        ]
      : []),
    ...access.flatMap(([path, value]) => accessChange(path, value, now)),
    ...(runs.length > 0
      ? [use('command.add', { runs: runs.join(', '), change: 'Claude Code settings' })]
      : []),
  ];
  return { uses };
};

export const changeHook =
  (change: string): Subject =>
  ({ params, body }, look) => {
    const id = params['id'];
    return need('command.add', {
      runs: `A hook that runs on every message${id === undefined ? '' : `: ${named(look.hook(id), id)}`}`,
      change,
      command: wordsOf(body),
    });
  };

export const changeMemory =
  (change: string): Subject =>
  ({ params, body }, look) => {
    const id = params['id']!;
    return need('memory.change', {
      memory: named(look.memory(id), id),
      change: [change, wordsOf(body)].filter(Boolean).join(': '),
    });
  };

export const changeServer =
  (change: string): Subject =>
  ({ body }) =>
    need('server.move', { change: [change, wordsOf(body)].filter(Boolean).join(': ') });

/** A timer rings on a phone, a speaker or a TV, as set. */
export const setTimer: Subject = ({ body }) =>
  need('device.phone', { does: ['Set a timer', wordsOf(body)].filter(Boolean).join(': ') });
