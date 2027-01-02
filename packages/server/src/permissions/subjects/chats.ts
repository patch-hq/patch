import { isReservedSpecialThread, isWiderMode, PermissionMode } from '@patch/wire';
import type { Use } from '@patch/wire/access';
import type { Template } from '../../artifact-library.js';
import type { Request } from '../permit.js';
import {
  field,
  isRecord,
  meaningOf,
  named,
  need,
  tells,
  peek,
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

/** A list of the whole account's: every page and every search of it is the one thing asked for. */
export const listChats =
  (what: 'chats' | 'search' | 'activity' | 'folders'): Subject =>
  () =>
    need('chats.see', { what }, { narrows: true });

/** A change to the chat the route names, with everything the request says about it. */
export const changeChat =
  (change: string, lineage?: Request['lineage']): Subject =>
  (req) =>
    need(
      'chat.change',
      { chat: chatOf(req), change, value: wordsOf(req.body) },
      lineage === undefined ? {} : { lineage },
    );

export const stopChat: Subject = (req) => need('chat.stop', { chat: chatOf(req) });

/** `setId` only groups the chats snoozed by one action. */
export const snoozeChat: Subject = (req) => {
  const until = field(req.body, 'snoozedUntil');
  return need('chat.change', {
    chat: chatOf(req),
    change: 'Snooze it',
    value: until === null ? 'Not snoozed' : timeOf(until),
  });
};

const message = ({ body }: AgentRequest): string =>
  `${textField(body, 'voicePrefix') ?? ''}${textField(body, 'message') ?? ''}`;

/** The message goes to the chat with no mark of who asked for it. */
export const sendToChat: Subject = (req) =>
  need('chat.send', { chat: chatOf(req), text: message(req) });

/** The thread starts by being written to, so one the server has no row for yet is still something to reach. */
export const sendToThread: Subject = async (req, look) => {
  const chat = `thread_${req.params['thread']}`;
  const known = await look.chat(chat);
  return need('chat.send', { chat, text: message(req) }, known ? {} : { lineage: 'not-enough' });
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
export const changeChats =
  (fixed?: string): Subject =>
  async (req, look) => {
    const ids = await look.bulkTargets(req.body);
    const change = fixed ?? BULK_CHANGES[textField(req.body, 'action') ?? ''];
    if (ids === undefined || ids.length === 0 || change === undefined) return 'never';
    return {
      uses: ids.map((chat) => use('chat.change', { chat, change })),
      body: { ...(fixed ? {} : { action: field(req.body, 'action') }), target: { ids } },
    };
  };

/** That a page's data file cannot be read goes to the chat as Patch's own words, so only the host says it. */
export const changeArtifactData: Subject = (req, look) =>
  field(req.body, 'broken') === undefined
    ? changeChat("Change an artifact's data")(req, look)
    : 'never';

/** A call named by its own id may be any chat's, whatever chat is named beside it, so it is never taken as the caller's. */
export const useCall: Subject = (req) => {
  // These put the call on the device that sends them, and an agent is none: it rings with `patch_call`.
  if (['start', 'accept', 'move'].includes(String(field(req.body, 'op')))) return 'never';
  const { op, chatId, callId, ...rest } = (meaningOf(req.body) ?? {}) as Record<string, unknown>;
  // The call's chat is unknown, so it is named as what it is and is in nobody's lineage.
  const chat = callId === undefined ? chatId : `call ${String(callId)}`;
  if (typeof chat !== 'string') return 'never';
  const change =
    typeof op === 'string' ? [op, wordsOf(rest)].filter(Boolean).join(', ') : 'Change it';
  return need('call.change', { chat, change });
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
  const own = await look.chat(chatId);
  const ownMode = own?.permissionMode;
  const continued = textField(body, 'continuedFrom');
  const hidden = field(body, 'hidden') === true;
  const wider =
    mode !== undefined &&
    (ownMode === undefined || isWiderMode({ mode, model }, { mode: ownMode, model: own?.model }));
  const start = {
    kind: 'chat' as const,
    name: textField(body, 'name'),
    computer: textField(body, 'hostId'),
    folder: textField(body, 'folder'),
    mode,
    ...(wider ? { ownMode: ownMode ?? 'Not known' } : {}),
    ...(hidden ? { hidden: true as const } : {}),
    prompt: textField(body, 'prompt'),
    model,
    account: textField(body, 'preferredAccountId'),
  };
  const ownWork =
    own !== undefined &&
    own.subagentOf === undefined &&
    start.computer === hostId &&
    start.folder === own.folder &&
    mode !== undefined &&
    continued === undefined &&
    !wider &&
    !hidden;
  const uses: Use[] = [];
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
  // The mode judged is the mode it starts in, whatever the account's choice is by then.
  const given =
    isRecord(body) && mode !== undefined ? { body: { ...body, permissionMode: mode } } : {};
  if (!ownWork) return { uses: [use('chat.start', start), ...uses], ...given };
  return uses.length === 0
    ? { uses: [use('chat.start', start)], freeInOrdinary: true, ...given }
    : { uses, ...given };
};

/** Sending a new chat's draft hands its files to the chat the request names. */
export const startDraft: Subject = ({ params, body }, look) => {
  const draft = look.draft(params['draftId']!);
  return {
    uses: [
      use('chat.start', {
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

/** Connecting an app, and what it may do for the person. */
export const connectApp: Subject = (req) =>
  need('app.connect', {
    app: textField(req.body, 'name') ?? '',
    updates: textField(req.body, 'updateUrl'),
    speaks: field(req.body, 'sendsAsUser') === true,
    starts: field(req.body, 'startsChats') === true,
    ...(field(req.body, 'usesA2a') === true ? { reads: true } : {}),
  });

const templateNow = ({ templateId, name, owner, updatedAt }: Template) => ({
  template: named(name, templateId),
  chat: owner,
  saved: timeOf(updatedAt),
});

/**
 * Every chat may make a page from it, so saving a new one tells them something. Replacing one is asked about,
 * unless it is the chat's own: being in the lineage of the chat that saved it is not enough.
 */
export const saveTemplate: Subject = (req, look) => {
  const { body, chatId } = req;
  if (field(body, 'chatId') !== chatId) return 'never';
  const was = look.template(textField(body, 'templateId') ?? '');
  if (!was) return tells(() => 'open')(req, look);
  const name = peek(body, 'name');
  const data = field(body, 'data');
  return need(
    'template.change',
    {
      ...templateNow(was),
      change: 'Replace it',
      name: name === was.name ? undefined : field(body, 'name'),
      page: field(body, 'html'),
      data: data === null ? 'None' : JSON.stringify(data, null, 2),
    },
    was.owner === chatId ? {} : { lineage: 'not-enough' },
  );
};

export const deleteTemplate: Subject = ({ params }, look) => {
  const was = look.template(params['id']!);
  return was
    ? need(
        'template.change',
        { ...templateNow(was), change: 'Delete it' },
        { lineage: 'not-enough' },
      )
    : { uses: [] };
};
