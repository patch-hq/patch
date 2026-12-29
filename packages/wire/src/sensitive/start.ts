import { z } from 'zod';
import { compactModelLabel } from '../modelLabel.js';
import type { PermissionMode } from '../permission-mode.js';
import { PERMISSION_MODE_COPY } from '../permissionModeCopy.js';
import { providerForModel, providerLabelForModel } from '../providers.js';
import {
  accountName,
  action,
  computerName,
  optStr,
  path,
  quote,
  str,
  strict,
  text,
  type Names,
} from './define.js';

const KINDS = {
  chat: 'A chat',
  subagent: 'A subagent',
  watch: 'A background command',
  job: "A job's command",
} as const;
const kind = z.enum(['chat', 'subagent', 'watch', 'job']);

const start = {
  kind,
  name: optStr,
  folder: optStr,
  computer: optStr,
  mode: optStr,
  prompt: optStr,
  /** What it is held to until it is done. */
  goal: optStr,
  /** The rest of a job that starts it: when, and what else its chats are told. */
  job: optStr,
  /** What a chat runs on; a command has none. */
  model: optStr,
  /** The signed-in account asked for by id; absent when the request leaves it to the computer. */
  account: optStr,
  /** A background command's own terms. */
  timeoutSec: z.number().int().positive().optional(),
  wakeOnMatch: optStr,
  rerunOnReboot: z.boolean().optional(),
};

/** "1 h 30 min": exact, never rounded. */
const lasting = (seconds: number): string =>
  (
    [
      [Math.floor(seconds / 3600), 'h'],
      [Math.floor(seconds / 60) % 60, 'min'],
      [seconds % 60, 's'],
    ] as const
  )
    .filter(([n]) => n !== 0)
    .map(([n, unit]) => `${n} ${unit}`)
    .join(' ');
const startDetails = (
  s: {
    kind: keyof typeof KINDS;
    name?: string | undefined;
    folder?: string | undefined;
    mode?: string | undefined;
    prompt?: string | undefined;
    goal?: string | undefined;
    job?: string | undefined;
    model?: string | undefined;
    account?: string | undefined;
    timeoutSec?: number | undefined;
    wakeOnMatch?: string | undefined;
    rerunOnReboot?: boolean | undefined;
  },
  n: Names,
) => [
  ...text('Starting', KINDS[s.kind]),
  ...text('Name', s.name),
  ...path('Folder', s.folder),
  ...text('Mode', s.mode),
  ...text('Model', s.model && compactModelLabel(s.model)),
  ...text('Account', s.account && accountName(n, s.account)),
  ...text('Time limit', s.timeoutSec === undefined ? undefined : lasting(s.timeoutSec)),
  ...text(
    'After a restart',
    s.rerunOnReboot === undefined
      ? undefined
      : s.rerunOnReboot
        ? 'Runs again'
        : 'Does not run again',
  ),
  ...quote('Wakes the chat on', s.wakeOnMatch),
  ...quote('Prompt', s.prompt),
  ...quote('Goal', s.goal),
  ...quote('Job', s.job),
];

export const START_ACTIONS = {
  'start.outside-folder': action({
    area: 'starting-work',
    title: "Start work outside this chat's folder",
    subject: strict({ ...start, folder: str }),
    details: (s, n) => [
      ...text('Computer', s.computer === undefined ? undefined : computerName(n, s.computer)),
      ...startDetails(s, n),
    ],
  }),
  'start.other-computer': action({
    area: 'starting-work',
    title: 'Start work on another computer',
    subject: strict({ ...start, computer: str, folder: str }),
    details: (s, n) => [...text('Computer', computerName(n, s.computer)), ...startDetails(s, n)],
  }),
  'start.wider-mode': action({
    area: 'starting-work',
    title: 'Start work with more freedom than this chat has',
    subject: strict({ ...start, ownMode: str, mode: str }),
    details: (s, n) => [
      ...text('This chat', s.ownMode),
      ...startDetails(s, n),
      // A mode of the same name can allow more on another provider.
      ...text(
        `On ${providerLabelForModel(s.model)}`,
        PERMISSION_MODE_COPY[s.mode as PermissionMode]?.notes[providerForModel(s.model)],
      ),
    ],
  }),
  'start.hidden': action({
    area: 'starting-work',
    title: 'Start a chat that is hidden',
    subject: strict(start),
    details: startDetails,
  }),
  'start.trust-folder': action({
    area: 'starting-work',
    title: "Trust a folder's own settings and hooks",
    subject: strict({ folder: str, computer: optStr }),
    details: (s, n) => [
      ...text('Computer', s.computer === undefined ? undefined : computerName(n, s.computer)),
      ...path('Folder', s.folder),
    ],
  }),
  'start.chat': action({
    area: 'starting-work',
    title: 'Start a chat',
    subject: strict(start),
    details: (s, n) => [
      ...text('Computer', s.computer === undefined ? undefined : computerName(n, s.computer)),
      ...startDetails(s, n),
    ],
  }),
} as const;
