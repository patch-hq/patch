import { z } from 'zod';
import { optStr, quote, request, str, strict, text, WHO } from '../define.js';

const patch = { group: 'patch', ...WHO.patch } as const;
const accounts = { group: 'accounts', ...WHO.accounts } as const;

/** Every change is on the card, so a write of more than a person would read is refused. */
const MAX_SETTING_CHANGES = 12;

export const ACCOUNT_REQUESTS = {
  'setting.change': request({
    ...patch,
    title: 'Change a setting',
    subject: strict({
      changes: z
        .array(strict({ path: str, value: z.string() }))
        .min(1)
        .max(MAX_SETTING_CHANGES),
    }),
    details: (s) => s.changes.flatMap((c) => quote(c.path, c.value)),
  }),
  'memory.change': request({
    ...patch,
    title: 'Change a memory',
    subject: strict({ memory: str, change: str }),
    details: (s) => [...text('Memory', s.memory), ...text('Change', s.change)],
  }),
  'bug.report': request({
    ...patch,
    title: 'Report a bug on GitHub',
    subject: strict({ title: str, report: optStr, also: optStr }),
    details: (s) => [
      ...quote('Title', s.title),
      ...quote('Report', s.report),
      ...quote('Also says', s.also),
      ...text('Seen by', 'Anyone. The page is public'),
    ],
  }),
  'access.change': request({
    ...accounts,
    title: 'Change agent access',
    /** Otherwise one setting would give an agent all the others. */
    every: () => true,
    subject: strict({ setting: str, to: str }),
    /** One row each: a card draws two that are alike once, and several settings can be set to the same. */
    details: (s) => text('Setting', `${s.setting}: ${s.to}`),
  }),
  'ai-account.change': request({
    ...accounts,
    title: 'Change an AI account',
    subject: strict({ backend: optStr, account: optStr, change: str }),
    details: (s) => [
      ...text('Backend', s.backend),
      ...text('Account', s.account),
      ...text('Change', s.change),
    ],
  }),
  'key.change': request({
    ...accounts,
    title: 'Change a key',
    subject: strict({ key: str, change: str }),
    details: (s) => [...text('Provider', s.key), ...text('Change', s.change)],
  }),
  'command.add': request({
    ...accounts,
    title: 'Add a command that runs by itself',
    /** What starts it, the hook or setting it is in, and the command. */
    subject: strict({ runs: str, change: optStr, command: optStr }),
    details: (s) => [
      ...text('Runs', s.runs),
      ...text('Change', s.change),
      ...quote('Command', s.command),
    ],
  }),
  'app.connect': request({
    ...accounts,
    title: 'Connect an app',
    subject: strict({
      app: str,
      updates: optStr,
      speaks: z.boolean(),
      starts: z.boolean(),
      reads: z.boolean().optional(),
    }),
    details: (s) => [
      ...quote('App', s.app),
      ...text(
        'Can',
        [
          ...(s.speaks ? ['send messages as you'] : []),
          ...(s.starts ? ['start chats on your computers'] : []),
          ...(s.reads === true ? ['read its chats over A2A'] : []),
        ]
          .join(', and ')
          .replace(/^./, (c) => c.toUpperCase()),
      ),
      ...text('Sends updates to', s.updates),
    ],
  }),
  'device.add': request({
    ...accounts,
    title: 'Let a device sign in',
    subject: strict({ device: optStr }),
    details: (s) => text('Device', s.device),
  }),
  'device.remove': request({
    ...accounts,
    title: 'Sign a device out',
    subject: strict({ device: str }),
    details: (s) => text('Device', s.device),
  }),
  'server.move': request({
    ...accounts,
    title: 'Move the Patch server',
    subject: strict({ to: optStr, change: optStr }),
    details: (s) => [...text('To', s.to), ...text('Change', s.change)],
  }),
};
