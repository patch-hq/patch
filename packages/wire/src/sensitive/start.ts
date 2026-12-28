import { z } from 'zod';
import { action, computerName, optStr, path, quote, str, strict, text } from './define.js';

const KINDS = {
  chat: 'A chat',
  subagent: 'A subagent',
  watch: 'A background command',
  job: "A job's command",
} as const;
const kind = z.enum(['chat', 'subagent', 'watch', 'job']);

const start = {
  kind,
  folder: optStr,
  computer: optStr,
  mode: optStr,
  prompt: optStr,
};
const startDetails = (s: {
  kind: keyof typeof KINDS;
  folder?: string | undefined;
  mode?: string | undefined;
  prompt?: string | undefined;
}) => [
  ...text('Starting', KINDS[s.kind]),
  ...path('Folder', s.folder),
  ...text('Mode', s.mode),
  ...quote('Prompt', s.prompt),
];

export const START_ACTIONS = {
  'start.outside-folder': action({
    area: 'starting-work',
    title: "Start work outside this chat's folder",
    subject: strict({ ...start, folder: str }),
    details: (s, n) => [
      ...text('Computer', s.computer === undefined ? undefined : computerName(n, s.computer)),
      ...startDetails(s),
    ],
  }),
  'start.other-computer': action({
    area: 'starting-work',
    title: 'Start work on another computer',
    subject: strict({ ...start, computer: str, folder: str }),
    details: (s, n) => [...text('Computer', computerName(n, s.computer)), ...startDetails(s)],
  }),
  'start.wider-mode': action({
    area: 'starting-work',
    title: 'Start work with more freedom than this chat has',
    subject: strict({ ...start, ownMode: str, mode: str }),
    details: (s) => [...text('This chat', s.ownMode), ...startDetails(s)],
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
    subject: strict({ ...start, name: optStr }),
    details: (s, n) => [
      ...text('Computer', s.computer === undefined ? undefined : computerName(n, s.computer)),
      ...text('Name', s.name),
      ...startDetails(s),
    ],
  }),
} as const;
