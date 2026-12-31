import {
  isReservedSpecialThread,
  isWiderMode,
  PermissionMode,
  type SensitiveUse,
} from '@patch/wire';
import type { Template } from '../../artifact-library.js';
import type { Request, Uses } from '../permit.js';
import {
  field,
  isRecord,
  meaningOf,
  named,
  need,
  textField,
  timeOf,
  use,
  without,
  wordsOf,
  type AgentRequest,
  type Subject,
} from '../stance.js';

const chatOf = ({ params }: AgentRequest): string => (params['id'] ?? params['chatId'])!;

export const readChat =
  (what: 'recent' | 'history' | 'files' | 'diagnostics'): Subject =>
  (req) =>
    need('chat.read', { chat: chatOf(req), what });

/** A list of the whole account's: every page and every search of it is the one thing asked for. */
export const listChats =
  (what: 'chats' | 'activity'): Subject =>
  () =>
    need('chat.list', { what }, { narrows: true });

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
  need('chat.send', { chat: chatOf(req), text: message(req) }, { shows: MESSAGE });

/** The thread starts by being written to, so one the server has no row for yet is still something to reach. */
export const sendToThread: Subject = async (req, look) => {
  const chat = `thread_${req.params['thread']}`;
  const known = await look.chat(chat);
  return need(
    'chat.send',
    { chat, text: message(req) },
    { shows: MESSAGE, ...(known ? {} : { lineage: 'not-enough' }) },
  );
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

/** That a page's data file cannot be read goes to the chat as Patch's own words, so only the host says it. */
export const changeArtifactData: Subject = (req, look) =>
  field(req.body, 'broken') === undefined
    ? changeChat("Change an artifact's data")(req, look)
    : 'never';

/** A call named by its own id may be any chat's, whatever chat is named beside it, so it is never taken as the caller's. */
export const useCall: Subject = (req, look) => {
  // These put the call on the device that sends them, and an agent is none: it rings with `patch_call`.
  if (['start', 'accept', 'move'].includes(String(field(req.body, 'op')))) return 'never';
  if (field(req.body, 'callId') !== undefined) return askInterface(req, look);
  const { op, chatId, ...rest } = (meaningOf(req.body) ?? {}) as Record<string, unknown>;
  const what = typeof op === 'string' ? [op, wordsOf(rest)].filter(Boolean).join(', ') : op;
  return need('chat.voice', { chat: chatId, what }, { shows: 'all' });
};

/**
 * Free where the chat's own tools start one unasked: in its own folder, on its own computer, in its own mode
 * or a stricter one. A folder beneath its own may be a link out of it, which only that computer can tell.
 */
export const startChat: Subject = async ({ body, chatId, hostId }, look) => {
  const { model, usualMode } = look.newChat(textField(body, 'model'));
  const named = field(body, 'permissionMode');
  // A mode the route does not take starts nothing.
  const mode = named === undefined ? usualMode : PermissionMode.safeParse(named).data;
  const start = {
    kind: 'chat',
    name: textField(body, 'name'),
    computer: textField(body, 'hostId'),
    folder: textField(body, 'folder'),
    mode,
    prompt: textField(body, 'prompt'),
    model,
    account: textField(body, 'preferredAccountId'),
  };
  const own = await look.chat(chatId);
  const ownMode = own?.permissionMode;
  const continued = textField(body, 'continuedFrom');
  const uses: SensitiveUse[] = [];
  if (
    own === undefined ||
    own.subagentOf !== undefined ||
    start.computer !== hostId ||
    start.folder !== own.folder ||
    mode === undefined ||
    continued !== undefined
  ) {
    uses.push(use('start.chat', start));
  }
  if (
    mode !== undefined &&
    (ownMode === undefined || isWiderMode({ mode, model }, { mode: ownMode, model: own?.model }))
  ) {
    uses.push(use('start.wider-mode', { ...start, ownMode: ownMode ?? 'Not known' }));
  }
  const hidden = field(body, 'hidden') === true;
  if (hidden) uses.push(use('start.hidden', start));
  if (continued !== undefined) {
    // The Manager keeps its id, so no chat is started: it moves, and the prompt is a message to it.
    const change = isReservedSpecialThread(continued)
      ? 'Move it to this computer and folder, and send it this prompt'
      : 'Carry it on in the new chat';
    uses.push(use('chat.change', { chat: continued, change }));
  }
  const parent = textField(body, 'parentChatId');
  if (parent !== undefined && parent !== chatId) {
    uses.push(use('chat.change', { chat: parent, change: 'Start the new chat as one of its own' }));
  }
  return {
    uses,
    // The mode judged is the mode it starts in, whatever the account's choice is by then.
    ...(isRecord(body) && mode !== undefined ? { body: { ...body, permissionMode: mode } } : {}),
    shows: [
      ...[
        'hostId',
        'folder',
        'permissionMode',
        'prompt',
        'name',
        'model',
        'preferredAccountId',
        'continuedFrom',
        'parentChatId',
      ],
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
        model: draft?.model,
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
  need(
    'account.interface',
    { method, path: url, body: wordsOf(body) },
    { shows: 'all', showsQuery: 'all', ...(method === 'GET' ? {} : { tells: true }) },
  );

/** The person speaking or answering, asked about every time. */
export const asPerson: Subject = ({ method, url, body }) =>
  need(
    'account.as-person',
    { method, path: url, body: wordsOf(without(body, ['pin'])) },
    { shows: 'all', showsQuery: 'all', tells: true },
  );

/** A card answered for the person: whose it is, and what it asks. */
export const answerDecision: Subject = async ({ method, url, params, body }, look) => {
  const chat = await look.chat(params['id']!);
  const card = chat?.decisions.find((d) => d.id === params['decisionId']);
  return need(
    'account.as-person',
    {
      method,
      path: url,
      chat: params['id'],
      answers: card && [card.title, card.context, card.draft?.text].filter(Boolean).join('\n\n'),
      body: wordsOf(body),
    },
    { shows: 'all', showsQuery: 'all', tells: true },
  );
};

/** Connecting an app: one that may act for the person is asked about by name. */
export const connectApp: Subject = (req, look) => {
  const speaks = field(req.body, 'sendsAsUser') === true;
  const starts = field(req.body, 'startsChats') === true;
  if (!speaks && !starts) return askInterface(req, look);
  return need(
    'account.app-with-powers',
    {
      app: textField(req.body, 'name') ?? '',
      updates: textField(req.body, 'updateUrl'),
      speaks,
      starts,
    },
    { shows: ['name', 'updateUrl', 'sendsAsUser', 'startsChats'] },
  );
};

const templateNow = ({ templateId, name, owner, updatedAt }: Template) => ({
  template: named(name, templateId),
  chat: owner,
  saved: timeOf(updatedAt),
});

/**
 * Every chat may make a page from it, so saving a new one tells them something. Replacing one is asked about,
 * unless it is the chat's own: being in the lineage of the chat that saved it is not enough.
 */
export const saveTemplate: Subject = ({ body, chatId }, look) => {
  if (field(body, 'chatId') !== chatId) return 'never';
  const was = look.template(textField(body, 'templateId') ?? '');
  if (!was) return { uses: [], shows: 'all', tells: true };
  const name = field(body, 'name');
  const data = field(body, 'data');
  return need(
    'chat.template',
    {
      ...templateNow(was),
      change: 'Replace it',
      name: name === was.name ? undefined : name,
      page: field(body, 'html'),
      data: data === null ? 'None' : JSON.stringify(data, null, 2),
    },
    {
      shows: ['chatId', 'templateId', 'name', 'html', 'data'],
      ...(was.owner === chatId ? {} : { lineage: 'not-enough' }),
    },
  );
};

export const deleteTemplate: Subject = ({ params }, look) => {
  const was = look.template(params['id']!);
  return was
    ? need('chat.template', { ...templateNow(was), change: 'Delete it' }, { lineage: 'not-enough' })
    : { uses: [] };
};
