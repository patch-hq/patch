import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { Request, Uses } from '../permit.js';
import {
  field,
  meaningOf,
  need,
  textField,
  timeOf,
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
    need(
      'chat.change',
      { chat: chatOf(req), change, value: wordsOf(req.body) },
      { shows: 'all', ...(lineage === undefined ? {} : { lineage }) },
    );

export const stopChat: Subject = (req) => need('chat.stop', { chat: chatOf(req) });

/** `setId` only groups the chats snoozed by one action. */
export const snoozeChat: Subject = (req) => {
  const until = field(req.body, 'snoozedUntil');
  return need(
    'chat.snooze',
    { chat: chatOf(req), until: until === null ? 'Not snoozed' : timeOf(until) },
    { shows: ['snoozedUntil', 'setId'] },
  );
};

const MESSAGE = ['message', 'voicePrefix'];
const message = ({ body }: AgentRequest): string =>
  `${textField(body, 'voicePrefix') ?? ''}${textField(body, 'message') ?? ''}`;

/** The message goes to the chat with no mark of who asked for it. */
export const sendToChat: Subject = (req) =>
  need(
    'chat.send',
    { chat: chatOf(req), text: message(req) },
    { shows: MESSAGE, lineage: 'unless-restricted' },
  );

/** The thread starts by being written to, so one the server has no row for yet is still something to reach. */
export const sendToThread: Subject = async (req, look) => {
  const chat = `thread_${req.params['thread']}`;
  const lineage = (await look.chat(chat)) ? 'unless-restricted' : 'not-enough';
  return need('chat.send', { chat, text: message(req) }, { shows: MESSAGE, lineage });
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
    shows: ['action', 'target'],
    body: { action: field(req.body, 'action'), target: { ids } },
  };
};

/** A call named by its own id may be any chat's, whatever chat is named beside it, so it is never taken as the caller's. */
export const useCall: Subject = (req, look) => {
  if (field(req.body, 'callId') !== undefined) return askInterface(req, look);
  const { op, chatId, ...rest } = (meaningOf(req.body) ?? {}) as Record<string, unknown>;
  const what = typeof op === 'string' ? [op, wordsOf(rest)].filter(Boolean).join(', ') : op;
  return need('chat.voice', { chat: chatId, what }, { shows: 'all' });
};

/** Most confined first, as a host ranks them. */
const MODES_BY_CONFINEMENT = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'];
const isWider = (mode: string, own: string | undefined): boolean =>
  own === undefined || MODES_BY_CONFINEMENT.indexOf(mode) > MODES_BY_CONFINEMENT.indexOf(own);

export const startChat: Subject = async ({ body, chatId }, look) => {
  const mode = textField(body, 'permissionMode');
  const start = {
    kind: 'chat',
    computer: textField(body, 'hostId'),
    folder: textField(body, 'folder'),
    mode,
    prompt: textField(body, 'prompt'),
  };
  const uses: Uses = [
    use('start.chat', {
      ...start,
      mode: mode ?? 'The usual one for new chats',
      name: textField(body, 'name'),
    }),
  ];
  const ownMode = (await look.chat(chatId))?.permissionMode;
  if (mode !== undefined && isWider(mode, ownMode)) {
    uses.push(use('start.wider-mode', { ...start, ownMode: ownMode ?? 'Not known' }));
  }
  const hidden = field(body, 'hidden') === true;
  if (hidden) uses.push(use('start.hidden', start));
  const continued = textField(body, 'continuedFrom');
  if (continued !== undefined) {
    uses.push(use('chat.change', { chat: continued, change: 'Carry it on in the new chat' }));
  }
  const parent = textField(body, 'parentChatId');
  if (parent !== undefined && parent !== chatId) {
    uses.push(use('chat.change', { chat: parent, change: 'Start the new chat as one of its own' }));
  }
  return {
    uses,
    shows: [
      ...['hostId', 'folder', 'permissionMode', 'prompt', 'name', 'continuedFrom', 'parentChatId'],
      ...(hidden ? ['hidden'] : []),
    ],
  };
};

/** Sending a new chat's draft hands its files to the chat the request names. */
export const startDraft: Subject = ({ params, body }, look) => {
  const draft = look.draft(params['draftId']!);
  return {
    shows: ['chatId'],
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
  need('account.interface', { method, path: url, body: wordsOf(body) }, { shows: 'all' });
