import { z } from 'zod';
import { compactModelLabel } from '../../modelLabel.js';
import type { PermissionMode } from '../../permission-mode.js';
import { PERMISSION_MODE_COPY } from '../../permissionModeCopy.js';
import { providerForModel, providerLabelForModel } from '../../providers.js';
import {
  accountName,
  chatName,
  computerName,
  optStr,
  path,
  quote,
  request,
  str,
  strict,
  text,
  WHO,
} from '../define.js';

const patch = { group: 'patch', ...WHO.patch } as const;

const LISTS = {
  chats: "Every chat's name, folder, status and latest line",
  search: 'Every message in every chat, for any words',
  activity: 'What you wrote in every chat, and when you had each open',
  folders: 'The folders of every chat on this computer',
} as const;
const READS = {
  recent: 'Its recent messages',
  history: 'Its whole history',
  reply: 'Its next reply',
  files: 'Its files',
  diagnostics: 'Its diagnostics',
} as const;

const KINDS = {
  chat: 'A chat',
  subagent: 'A subagent',
  watch: 'A background command',
  job: "A job's command",
} as const;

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

export const CHAT_REQUESTS = {
  'chats.see': request({
    ...patch,
    title: 'See your chats',
    /** Neither the page nor the words searched for: an approval is for all of them. */
    subject: strict({ what: z.enum(['chats', 'search', 'activity', 'folders']) }),
    lasts: true,
    details: (s) => text('Sees', LISTS[s.what]),
  }),
  'chat.read': request({
    ...patch,
    title: 'Read a chat',
    subject: strict({
      chat: str,
      what: z.enum(['recent', 'history', 'reply', 'files', 'diagnostics']),
    }),
    chats: (s) => [s.chat],
    details: (s, n) => [...text('Chat', chatName(n, s.chat)), ...text('Reads', READS[s.what])],
  }),
  'chat.send': request({
    ...patch,
    title: 'Send a message to a chat',
    /** `job`: a job sends it, and the rest of that job, such as when. */
    subject: strict({ chat: str, text: str, job: optStr }),
    chats: (s) => [s.chat],
    details: (s, n) => [
      ...text('Chat', chatName(n, s.chat)),
      ...quote('Message', s.text),
      ...quote('Job', s.job),
    ],
  }),
  'chat.start': request({
    ...patch,
    title: 'Start a chat',
    subject: strict({
      kind: z.enum(['chat', 'subagent', 'watch', 'job']),
      name: optStr,
      computer: optStr,
      folder: optStr,
      mode: optStr,
      /** The mode of the chat that asks, when what it starts has more freedom. */
      ownMode: optStr,
      hidden: z.literal(true).optional(),
      model: optStr,
      /** The signed-in account asked for by id; absent when the request leaves it to the computer. */
      account: optStr,
      prompt: optStr,
      goal: optStr,
      /** The rest of a job that starts it: when, and what else its chats are told. */
      job: optStr,
      timeoutSec: z.number().int().positive().optional(),
      wakeOnMatch: optStr,
      rerunOnReboot: z.boolean().optional(),
    }),
    details: (s, n) => [
      ...text('Starting', KINDS[s.kind]),
      ...text('Name', s.name),
      ...text('Computer', s.computer && computerName(n, s.computer)),
      ...path('Folder', s.folder),
      ...text('Chats', s.hidden ? 'Hidden' : undefined),
      ...text('Mode', s.mode && (s.ownMode ? `${s.mode}. This chat has ${s.ownMode}` : s.mode)),
      // A mode of the same name can allow more on another provider.
      ...text(
        s.model ? `On ${providerLabelForModel(s.model)}` : '',
        s.model && s.mode
          ? PERMISSION_MODE_COPY[s.mode as PermissionMode]?.notes[providerForModel(s.model)]
          : undefined,
      ),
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
    ],
  }),
  'chat.change': request({
    ...patch,
    title: 'Change a chat',
    subject: strict({ chat: str, change: str, value: optStr }),
    chats: (s) => [s.chat],
    details: (s, n) => [
      ...text('Chat', chatName(n, s.chat)),
      ...text('Change', s.change),
      ...quote('To', s.value),
    ],
  }),
  'chat.stop': request({
    ...patch,
    title: 'Stop a chat',
    subject: strict({ chat: str, doing: optStr }),
    chats: (s) => [s.chat],
    details: (s, n) => [...text('Chat', chatName(n, s.chat)), ...text('Working on', s.doing)],
  }),
  'chat.delete': request({
    ...patch,
    title: 'Delete a chat',
    subject: strict({ chat: str }),
    chats: (s) => [s.chat],
    details: (s, n) => text('Chat', chatName(n, s.chat)),
  }),
  'call.move': request({
    ...patch,
    title: 'Move your voice call',
    subject: strict({ fromChat: str, toChat: str, text: optStr }),
    chats: (s) => [s.fromChat, s.toChat],
    details: (s, n) => [
      ...text('From', chatName(n, s.fromChat)),
      ...text('To', chatName(n, s.toChat)),
      ...quote('Message', s.text),
    ],
  }),
  'call.change': request({
    ...patch,
    title: 'Change your voice call',
    subject: strict({ chat: str, change: str }),
    chats: (s) => [s.chat],
    details: (s, n) => [...text('Call', chatName(n, s.chat)), ...text('Change', s.change)],
  }),
  'page.share': request({
    ...patch,
    title: 'Share a page by public link',
    subject: strict({ chat: str, page: str }),
    chats: (s) => [s.chat],
    details: (s) => [...text('Page', s.page), ...text('Opens for', 'Anyone with the link')],
  }),
  'template.change': request({
    ...patch,
    title: 'Change a saved template',
    /** `chat` saved it, when that is known. `saved` is when it was last, so an approval is for that version alone. */
    subject: strict({
      template: str,
      chat: optStr,
      saved: str,
      change: str,
      name: optStr,
      page: optStr,
      data: optStr,
    }),
    chats: (s) => (s.chat === undefined ? [] : [s.chat]),
    details: (s, n) => [
      ...text('Template', s.template),
      ...text('Saved by', s.chat && chatName(n, s.chat)),
      ...text('Last saved', s.saved),
      ...text('Change', s.change),
      ...text('New name', s.name),
      ...quote('New page', s.page),
      ...quote('New example data', s.data),
    ],
  }),
};
