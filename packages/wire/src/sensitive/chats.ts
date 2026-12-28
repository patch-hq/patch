import { z } from 'zod';
import { action, chatName, optStr, quote, str, strict, text } from './define.js';

const READS = {
  recent: 'Its recent messages',
  history: 'Its whole history',
  reply: 'Its next reply',
  files: 'Its files',
  diagnostics: 'Its diagnostics',
} as const;

export const CHAT_ACTIONS = {
  'chat.send': action({
    area: 'other-chats',
    title: 'Send a message to another chat',
    /** `job`: a job sends it, and the rest of that job, such as when. */
    subject: strict({ chat: str, text: str, job: optStr }),
    details: (s, n) => [
      ...text('Chat', chatName(n, s.chat)),
      ...quote('Message', s.text),
      ...quote('Job', s.job),
    ],
    chats: (s) => [s.chat],
  }),
  'chat.stop': action({
    area: 'other-chats',
    title: "Stop another chat's work",
    subject: strict({ chat: str }),
    details: (s, n) => text('Chat', chatName(n, s.chat)),
    chats: (s) => [s.chat],
  }),
  'chat.snooze': action({
    area: 'other-chats',
    title: 'Snooze another chat',
    subject: strict({ chat: str, until: optStr }),
    details: (s, n) => [...text('Chat', chatName(n, s.chat)), ...text('Until', s.until)],
    chats: (s) => [s.chat],
  }),
  'chat.read': action({
    area: 'other-chats',
    title: 'Read another chat',
    subject: strict({
      chat: str,
      what: z.enum(['recent', 'history', 'reply', 'files', 'diagnostics']),
    }),
    details: (s, n) => [...text('Chat', chatName(n, s.chat)), ...text('Reads', READS[s.what])],
    chats: (s) => [s.chat],
  }),
  'chat.change': action({
    area: 'other-chats',
    title: 'Change another chat',
    subject: strict({ chat: str, change: str, value: optStr }),
    details: (s, n) => [
      ...text('Chat', chatName(n, s.chat)),
      ...text('Change', s.change),
      ...quote('To', s.value),
    ],
    chats: (s) => [s.chat],
  }),
  'chat.voice': action({
    area: 'other-chats',
    title: "Use another chat's voice call",
    subject: strict({ chat: str, what: str }),
    details: (s, n) => [...text('Chat', chatName(n, s.chat)), ...text('Does', s.what)],
    chats: (s) => [s.chat],
  }),
  'chat.call': action({
    area: 'other-chats',
    title: 'Move a voice call to another chat',
    subject: strict({ fromChat: str, toChat: str, text: optStr }),
    details: (s, n) => [
      ...text('From', chatName(n, s.fromChat)),
      ...text('To', chatName(n, s.toChat)),
      ...quote('Message', s.text),
    ],
    chats: (s) => [s.fromChat, s.toChat],
  }),
} as const;
