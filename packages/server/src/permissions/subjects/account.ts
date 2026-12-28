import { PROTECTED_SETTING_PATHS, RETIRED_SETTING_PATHS } from '@patch/wire';
import {
  field,
  named,
  need,
  textField,
  wordsOf,
  type AgentRequest,
  type Lookups,
  type Subject,
} from '../stance.js';

export const pairDevice: Subject = () => need('account.pair-device', {});
export const approveSignIn: Subject = ({ params }, look) =>
  need('account.pair-device', { device: look.signIn(params['id']!) ?? params['id'] });
export const joinCode: Subject = () => need('account.join-code', {});
export const deviceToken: Subject = ({ body }) =>
  need('account.device-token', { label: textField(body, 'label') });

/** Unnamed, it is the device of that id when there is one, else the computer: as the route reads it. */
export const revoke: Subject = ({ body }, look) => {
  const id = textField(body, 'id');
  const kind = field(body, 'kind');
  const device = id === undefined ? undefined : look.device(id);
  const isDevice = kind === undefined ? device !== undefined : kind === 'surface';
  return isDevice || id === undefined
    ? need('account.remove-device', { device: id && named(device, id) })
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
        ? `${key} ${typeof value === 'string' ? value : JSON.stringify(value)}`
        : `a new ${key}`,
  );
  return parts.length === 0 ? undefined : parts.join(', ');
}

export const changeAccounts =
  (change: string, backend?: string): Subject =>
  ({ params, body }, look) => {
    const id = params['accountId'];
    return need('account.accounts', {
      backend: backend ?? params['backendId'] ?? params['agentId'],
      change: [change, id && named(look.account(id), id), openly(body, look)]
        .filter(Boolean)
        .join(': '),
    });
  };

const keyOf = ({ params, query }: AgentRequest): string | undefined =>
  params['keyId'] ??
  params['endpointId'] ??
  (typeof query['url'] === 'string' ? query['url'] : undefined);

export const changeKey =
  (change: string, key?: string): Subject =>
  (req) =>
    need('account.keys', { key: key ?? keyOf(req) ?? textField(req.body, 'url'), change });

/** An agent never writes the setting that decides what it may do, inside a larger write either. */
export const changeSettings: Subject = ({ body }) => {
  const changes = body !== null && typeof body === 'object' ? Object.entries(body) : [];
  const kept = [...PROTECTED_SETTING_PATHS, ...RETIRED_SETTING_PATHS];
  if (changes.some(([path]) => kept.includes(path))) return 'never';
  return need('account.settings', {
    changes: changes.map(([path, value]) => ({
      path,
      value: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    })),
  });
};

export const changeHook =
  (change: string): Subject =>
  ({ params, body }, look) => {
    const id = params['id'];
    return need('account.hooks', {
      hook: id === undefined ? textField(body, 'name') : named(look.hook(id), id),
      change,
      command: wordsOf(body),
    });
  };

export const changeMemory =
  (change: string): Subject =>
  ({ params, body }, look) => {
    const id = params['id']!;
    return need('account.memory', {
      memory: named(look.memory(id), id),
      change: [change, wordsOf(body)].filter(Boolean).join(': '),
    });
  };

export const changeServer =
  (change: string): Subject =>
  ({ body }) =>
    need('account.server', { change: [change, wordsOf(body)].filter(Boolean).join(': ') });
