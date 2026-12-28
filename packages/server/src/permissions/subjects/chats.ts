import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { Request, Uses } from '../permit.js';
import {
  field,
  need,
  textField,
  use,
  wordsOf,
  type AgentRequest,
  type Subject,
} from '../stance.js';

const chatOf = ({ params }: AgentRequest): string => (params['id'] ?? params['chatId'])!;

export const readChat =
  (what: 'recent' | 'history' | 'files' | 'diagnostics'): Subject =>
  (req) =>
    need('chat.read', { chat: chatOf(req), what });

/** `patch_manager` reads the Manager's own row; any other chat's is a read of that chat. */
export const readChatRow: Subject = (req, look) =>
  chatOf(req) === SPECIAL_THREAD_IDS.manager ? 'open' : readChat('recent')(req, look);

/** A change to the chat the route names, with everything the request says about it. */
export const changeChat =
  (change: string, lineage?: Request['lineage']): Subject =>
  (req) =>
    need('chat.change', { chat: chatOf(req), change, value: wordsOf(req.body) }, lineage);

export const stopChat: Subject = (req) => need('chat.stop', { chat: chatOf(req) });

export const snoozeChat: Subject = (req) => {
  const until = field(req.body, 'snoozedUntil');
  return need('chat.snooze', {
    chat: chatOf(req),
    until: typeof until === 'number' ? new Date(until).toISOString() : 'Not snoozed',
  });
};

const message = ({ body }: AgentRequest): string =>
  `${textField(body, 'voicePrefix') ?? ''}${textField(body, 'message') ?? ''}`;

/** The message goes to the chat with no mark of who asked for it. */
export const sendToChat: Subject = (req) =>
  need('chat.send', { chat: chatOf(req), text: message(req) }, 'unless-restricted');

/** The thread starts by being written to, so one the server has no row for yet is still something to reach. */
export const sendToThread: Subject = async (req, look) => {
  const chat = `thread_${req.params['thread']}`;
  const lineage = (await look.chat(chat)) ? 'unless-restricted' : 'not-enough';
  return need('chat.send', { chat, text: message(req) }, lineage);
};

const DELEGATE_CHANGES: Record<string, string> = {
  pause: 'Pause a subagent',
  resume: 'Resume a subagent',
  'spin-off': 'Turn a subagent into a chat',
};
export const changeDelegate: Subject = (req) =>
  need('chat.change', {
    chat: chatOf(req),
    change: DELEGATE_CHANGES[req.params['action']!] ?? `${req.params['action']} a subagent`,
    value: req.params['delegateId'],
  });

const BULK_CHANGES: Record<string, string> = {
  archive: 'Archive it',
  unarchive: 'Bring it back from the archive',
  delete: 'Delete it',
  restore: 'Bring it back',
  hide: 'Hide it',
  show: 'Show it',
};

/** The chats are found once: the ones on the card are the ones acted on. */
export const changeChats: Subject = async (req, look) => {
  const ids = await look.bulkTargets(req.body);
  const change = BULK_CHANGES[textField(req.body, 'action') ?? ''];
  if (ids === undefined || ids.length === 0 || change === undefined) return askInterface(req, look);
  return {
    uses: ids.map((chat) => use('chat.change', { chat, change })) as Uses,
    body: { action: field(req.body, 'action'), target: { ids } },
  };
};

/** A call named by its own id may be any chat's, whatever chat is named beside it, so it is never taken as the caller's. */
export const useCall: Subject = (req, look) =>
  field(req.body, 'callId') === undefined
    ? need('chat.voice', { chat: textField(req.body, 'chatId'), what: textField(req.body, 'op') })
    : askInterface(req, look);

export const startChat: Subject = ({ body }) => {
  const continued = textField(body, 'continuedFrom');
  return {
    uses: [
      use('start.chat', {
        kind: 'chat',
        computer: textField(body, 'hostId'),
        folder: textField(body, 'folder'),
        mode: textField(body, 'permissionMode'),
        name: textField(body, 'name'),
        prompt: textField(body, 'prompt'),
      }),
      ...(continued === undefined
        ? []
        : [use('chat.change', { chat: continued, change: 'Carry it on in the new chat' })]),
    ],
  };
};

/** Sending a new chat's draft hands its files to the chat the request names. */
export const startDraft: Subject = ({ params, body }, look) => {
  const draft = look.draft(params['draftId']!);
  return {
    uses: [
      use('start.chat', {
        kind: 'chat',
        computer: draft?.hostId,
        folder: draft?.folder,
        prompt: draft?.text,
      }),
      use('chat.change', { chat: textField(body, 'chatId'), change: "Give it the draft's files" }),
    ],
  };
};

/** A chat gains nothing by being asked about itself: trusting its folder is more freedom for it too. */
export const trustFolder: Subject = async (req, look) => {
  const chat = await look.chat(chatOf(req));
  return chat
    ? need('start.trust-folder', { folder: chat.folder, computer: chat.hostId })
    : askInterface(req, look);
};

/** A part of Patch made for a person, named by the request itself. */
export const askInterface: Subject = ({ method, url, body }) =>
  need('account.interface', { method, path: url, body: wordsOf(body) });
