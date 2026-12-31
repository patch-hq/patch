import { PROTECTED_SETTING_PATHS } from './setting.js';
import { z } from 'zod';
import { action, chatName, optStr, quote, str, strict, text } from './define.js';
import { interfaceTitle } from './interface.js';

const Change = strict({ path: str, value: z.string() });
/** Every change is on the card, so a write of more than a person would read is refused. */
const MAX_CHANGES = 12;

export const ACCOUNT_ACTIONS = {
  'account.accounts': action({
    area: 'account',
    title: 'Change the signed-in accounts',
    subject: strict({ backend: optStr, change: str }),
    details: (s) => [...text('Backend', s.backend), ...text('Change', s.change)],
  }),
  'account.keys': action({
    area: 'account',
    title: 'Change a provider key or token',
    subject: strict({ key: str, change: str }),
    details: (s) => [...text('Key', s.key), ...text('Change', s.change)],
  }),
  'account.settings': action({
    area: 'account',
    /** What agents may do is the person's to say. Turning Computer use off ends the device check on every approval after it. */
    everyTime: (s) =>
      s.changes.some(
        (c) =>
          PROTECTED_SETTING_PATHS.includes(c.path) ||
          (c.path === 'experimentalComputerUse' && c.value === 'false'),
      ),
    title: "Change Patch's settings",
    subject: strict({ changes: z.array(Change).min(1).max(MAX_CHANGES) }),
    details: (s) => s.changes.flatMap((c) => quote(c.path, c.value)),
  }),
  'account.hooks': action({
    area: 'account',
    title: 'Change hooks that run commands',
    subject: strict({ hook: optStr, change: str, command: optStr }),
    details: (s) => [
      ...text('Hook', s.hook),
      ...text('Change', s.change),
      ...quote('Runs', s.command),
    ],
  }),
  'account.commands': action({
    area: 'account',
    /** Its hooks follow the setting, as `account.hooks` does. */
    everyTime: (s) => s.runs.some((key) => key !== 'hooks' && key !== 'disableAllHooks'),
    title: 'Change what every computer runs with Claude Code',
    subject: strict({ runs: z.array(str).min(1) }),
    details: (s) => text('Runs', s.runs.join(', ')),
  }),
  'account.auto-answer': action({
    area: 'account',
    everyTime: () => true,
    title: "Let a phone answer an agent's call by itself, with its microphone on",
    subject: strict({}),
    details: () => [],
  }),
  'account.voice-address': action({
    area: 'account',
    everyTime: () => true,
    title: 'Change where Patch Voice connects and sends its credential',
    subject: strict({}),
    details: () => [],
  }),
  'account.tv-bedtime': action({
    area: 'account',
    everyTime: () => true,
    title: "Change the TV's bedtime",
    /** One left out stays as it is. */
    subject: strict({ start: optStr, end: optStr }),
    details: (s) => [...text('Starts', s.start), ...text('Ends', s.end)],
  }),
  'account.memory': action({
    area: 'account',
    title: 'Change a saved memory',
    subject: strict({ memory: str, change: str }),
    details: (s) => [...text('Memory', s.memory), ...text('Change', s.change)],
  }),
  'account.server': action({
    area: 'account',
    title: 'Move or update the Patch server',
    subject: strict({ change: str }),
    details: (s) => text('Change', s.change),
  }),
  'account.activity': action({
    area: 'account',
    title: 'Follow everything happening in the account',
    subject: strict({}),
    details: () => [],
  }),
  'account.pair-device': action({
    area: 'account',
    title: 'Pair a device to the account',
    subject: strict({ device: optStr }),
    details: (s) => text('Device', s.device),
  }),
  'account.join-code': action({
    area: 'account',
    title: 'Create a code that adds a computer to the account',
    subject: strict({}),
    details: () => [],
  }),
  'account.device-token': action({
    area: 'account',
    title: 'Create a token for a device',
    subject: strict({ label: optStr }),
    details: (s) => text('Device', s.label),
  }),
  'account.remove-device': action({
    area: 'account',
    title: 'Sign a device out of the account',
    subject: strict({ device: str }),
    details: (s) => text('Device', s.device),
  }),
  'account.waiting-sign-ins': action({
    area: 'account',
    everyTime: () => true,
    title: 'See which devices are waiting to sign in',
    subject: strict({}),
    details: () => [],
  }),
  'account.refuse-sign-in': action({
    area: 'account',
    everyTime: () => true,
    title: 'Turn away a device waiting to sign in',
    subject: strict({ device: str }),
    details: (s) => text('Device', s.device),
  }),
  'account.bug-reporting': action({
    area: 'account',
    everyTime: () => true,
    title: 'Switch automatic bug reports on or off',
    subject: strict({ on: z.boolean() }),
    details: (s) => text('Change', s.on ? 'Switch them on' : 'Switch them off'),
  }),
  'account.bug-report': action({
    area: 'account',
    everyTime: () => true,
    title: 'File a bug report on GitHub',
    subject: strict({ title: str, report: optStr, also: optStr }),
    details: (s) => [
      ...quote('Title', s.title),
      ...quote('Report', s.report),
      ...quote('Also says', s.also),
    ],
  }),
  /** The person speaking or answering, which others take as theirs: they see it first, whatever is always allowed. */
  'account.as-person': action({
    area: 'account',
    everyTime: () => true,
    title: (s) => interfaceTitle(s.method, s.path),
    subject: strict({ method: str, path: str, chat: optStr, answers: optStr, body: optStr }),
    details: (s, names) => [
      ...text('Request', `${s.method} ${s.path}`),
      ...(s.chat === undefined ? [] : quote('Chat', chatName(names, s.chat))),
      ...quote('Answers', s.answers),
      ...quote('Sends', s.body),
    ],
  }),
  /** Its key can speak as the person, or run agents on their computers, from then on with nothing more asked. */
  'account.app-with-powers': action({
    area: 'account',
    everyTime: () => true,
    title: (s) =>
      `Connect an app that can ${[
        ...(s.speaks ? ['send messages as you'] : []),
        ...(s.starts ? ['start chats on your computers'] : []),
      ].join(' and ')}`,
    subject: strict({ app: str, updates: optStr, speaks: z.boolean(), starts: z.boolean() }),
    details: (s) => [...quote('App', s.app), ...text('Sends updates to', s.updates)],
  }),
  'account.interface': action({
    area: 'account',
    title: (s) => interfaceTitle(s.method, s.path),
    subject: strict({ method: str, path: str, body: optStr }),
    details: (s) => [...text('Request', `${s.method} ${s.path}`), ...quote('Sends', s.body)],
  }),
} as const;
