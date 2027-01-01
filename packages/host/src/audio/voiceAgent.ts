// The voice agent's side of a call, the same on every provider (spec/07 § The
// voice agent and the chat's agent, § Voice instructions, § Keeping voice and
// text as one conversation, § A call stays on its chat).
//
// The voice agent (Gemini Live, OpenAI Realtime or ElevenLabs Agents) is told
// the user's own voice instructions, then the voice's tone, then the chat's
// start context, and nothing else. Everything it needs to know about a tool is
// in that tool's description below. Its tools:
//
//   - pass_to_agent: answers "received" at once; the request becomes a message
//     in the chat for the chat's agent, and the agent's answer is pushed into
//     the call when it lands (chatVoice.ts).
//   - check_status: where the hand-offs and the chat's agent stand, read from
//     the host's own state; no model.
//   - look_back: the chat's older messages that match a few words; no model.
//   - find_chats / chat_status: find any chat of the account (any host, archived
//     included, labelled) and read where one stands; no model (chatLookup.ts).
//   - send_to_chat: sends a message to another chat (any host, archived included)
//     and answers "sent" or "queued behind the current turn" at once; that chat's reply is pushed into the call
//     when its turn ends, labelled with the chat's name (chatVoice.ts).
//   - switch_chat: moves the call to another chat on this host.
//
// The provider modules turn these into their own tool shapes and answer them
// through a {@link VoiceAgentLink}, which the host implements (chatVoice.ts).

import { speakableText } from '@patch/wire/speakable';
import { unknownArgs, unknownArgsMessage } from '../toolArgs.js';
import type { VoiceRelayInstructions } from '@patch/wire';
import type { VoiceHandoff } from '@patch/wire/audio';
import type { ChatApprovals } from './spokenApproval.js';
import type { VoiceTurnSource } from './session.js';
import { PROMPT_CATALOGUE, spokenNow, spokenTime } from '@patch/wire';
import { prompts, type PromptStore } from '../promptStore.js';
import { accountTimeZone } from '../accountTime.js';

export const PASS_TO_AGENT_TOOL_NAME = 'pass_to_agent';
export const CHECK_STATUS_TOOL_NAME = 'check_status';
export const LOOK_BACK_TOOL_NAME = 'look_back';
export const SWITCH_CHAT_TOOL_NAME = 'switch_chat';
export const END_CALL_TOOL_NAME = 'end_call';
export const FIND_CHATS_TOOL_NAME = 'find_chats';
import { LIST_OPEN_CHATS_TOOL_NAME, type FindScope } from './chatLookup.js';
export { LIST_OPEN_CHATS_TOOL_NAME };
export const CHAT_STATUS_TOOL_NAME = 'chat_status';
export const SEND_TO_CHAT_TOOL_NAME = 'send_to_chat';

/** What pass_to_agent answers, at once. */
export const HANDOFF_RECEIVED = 'received';

/** What send_to_chat answers, at once: the chat took it now, or it waits for the chat's current turn. */
export const SENT_TO_CHAT = 'sent';
export const QUEUED_FOR_CHAT = 'queued behind the current turn';
/** What send_to_chat answers when the chat's computer is offline: held by the server, delivered on reconnect. */
export const queuedForOfflineChat = (name: string): string =>
  `queued: ${name}'s computer is offline; it will get this when it's back`;

export const PASS_TO_AGENT_DESCRIPTION =
  "Pass a request to the chat's agent, which has the user's files, data and tools and can do " +
  'real work. Use it for anything you cannot answer from the chat and your own knowledge, and ' +
  'for every action. It answers "received" at once: say in a few words of your own that you ' +
  'have passed it on, then carry on talking and answer anything else the user says. The agent ' +
  `takes it when it is free. Its answer arrives later as a message: ` +
  'relay it as that message instructs. Until that message ' +
  'arrives the request is not done, so never say it is, and never pass the same request on twice.';

export const CHECK_STATUS_DESCRIPTION =
  'Where the work you passed on stands, read from Patch at once: each request on this call ' +
  '(what was asked; waiting, being worked on or answered; how long ago it was sent) and what ' +
  "the chat's agent is doing now (idle or working, the step it is in and for how long, its last " +
  'message and how old it is). Call it only when the user asks how something is going or you ' +
  'need to know; answers arrive by themselves.';

export const LOOK_BACK_DESCRIPTION =
  'Search this chat for earlier messages about something the chat context does not cover. Give ' +
  'a few key words from the question. It returns the matching messages at once; no work is ' +
  'done. Use it before saying you do not know something about earlier in the chat.';

export const SWITCH_CHAT_DESCRIPTION =
  'Move this call to another chat, when the user asks to talk to a different chat. Give the ' +
  'chat as the user named it, or its id. The call carries on there and that chat as it stands ' +
  'arrives as a message; answers still owed from this chat arrive as before, labelled with ' +
  'their chat. If the user wants the new chat told something (for example that a task is done), ' +
  'put it in message, written as the user would say it to that chat. ' +
  'If the name fits no chat or several, the result says so: ask the user which.';

export const FIND_CHATS_DESCRIPTION =
  "Find the user's chats by a few words of a name or folder. Answers at once, grouped under " +
  'headings: active chats first, then snoozed, hidden and archived, each line saying which it is, ' +
  'whether the chat is working and when it was last active. The default scope is active chats ' +
  'only; when none match but snoozed, hidden or archived ones do, the answer counts them. Use scope ' +
  'all only when the user wants a snoozed, hidden or archived chat; a message to an archived chat ' +
  'brings it back. The Manager chat is found by its name. An empty query lists the open chats, active ones first. Never read an id aloud.';

export const LIST_OPEN_CHATS_DESCRIPTION =
  'List the open chats (not archived, not hidden), active ones first, then snoozed ones, each ' +
  'line saying which it is, newest activity first within each, a page at a time, with whether it is working and when it was last ' +
  'active. The call started with the chats that are not hidden; use this for a fresh list, the next page, or the hidden ones (hidden true; most job chats are hidden) and job chats (jobs true).';

export const CHAT_STATUS_DESCRIPTION =
  'Where one chat stands now: its status line, goal, open to-dos and the last few messages. ' +
  "Pass the chat's name or id. Answers at once.";

export const SEND_TO_CHAT_DESCRIPTION =
  'Send a message to another chat, by its name or id, to tell or ask it something. Its agent ' +
  'receives it as if the user had typed it and works on it. It always goes: it answers "sent" at once, or ' +
  '"queued behind the current turn" when that chat is busy and will take it next, in order, or "queued: ..." ' +
  "when the chat's computer is offline and it will get the message when it is back. Say " +
  'in a few words of your own that it has gone, then carry on. When that chat has replied, the ' +
  `reply arrives as a message naming the chat: tell the user the gist in a sentence or two, ` +
  'not the whole text. If the reply is only a receipt (the chat saying it has passed the request ' +
  'on, with no answer in it), say nothing. Until a reply arrives the question is not answered, ' +
  'so never say it is. A message to an archived chat brings it back. If the name fits no chat ' +
  'or several, the result says so: ask the user which.';

export const END_CALL_DESCRIPTION =
  'Hang up. Use it only when the user says goodbye or asks you to hang up, or, on a call an ' +
  'agent made to the user, once they have answered and anything they asked for has been passed ' +
  'on. Never hang up because the user is quiet: silence is not the end of a call, and the user ' +
  'may be busy or listening. Say a short goodbye first; the call ends once it has been heard.';

/**
 * What a push into a call says: the user's instruction for how to relay this
 * kind of content, the few facts the voice needs to place it, then the content
 * with the skip list dropped (spec/07 § What a call skips), so the voice is never
 * handed a link or a table to read. Nothing else is hard-coded (spec/07 § Pushes).
 */
export function relayPush(instruction: string, facts: string[], content: string): string {
  return [instruction.trim(), ...facts, speakableText(content)].join('\n\n');
}

/** A JSON Schema object describing a tool's arguments, as the tool's own server gave it or as built here. */
export type ToolSchema = Record<string, unknown>;

/** One tool as every provider declares it: a name, what it does and its arguments' JSON Schema. */
export interface VoiceToolSpec {
  name: string;
  description: string;
  schema: ToolSchema;
}

/** The schema of a tool whose arguments are all described strings. */
export function stringParamsSchema(
  params: Record<string, string>,
  required: string[] = Object.keys(params),
): ToolSchema {
  return {
    type: 'object',
    properties: Object.fromEntries(
      Object.entries(params).map(([k, d]) => [k, { type: 'string', description: d }]),
    ),
    required,
  };
}

/** Refuse arguments the tool's schema does not declare, naming the ones it does (src/toolArgs.ts). */
export function refuseUnknownArgs(
  name: string,
  schema: ToolSchema,
  args: Record<string, unknown>,
): void {
  const props = schema['properties'];
  const accepted = typeof props === 'object' && props !== null ? Object.keys(props) : [];
  const unknown = unknownArgs(args, accepted);
  if (unknown.length > 0) throw new Error(unknownArgsMessage(name, unknown, accepted));
}

function stringTool(
  name: string,
  description: string,
  params: Record<string, string>,
  required?: string[],
): VoiceToolSpec {
  return { name, description, schema: stringParamsSchema(params, required) };
}

/** The built-in tools every voice agent call is given, before any group is turned off. */
export function voiceAgentTools(opts: {
  handoff: VoiceHandoff;
  lookBack: boolean;
  switchChat: boolean;
}): VoiceToolSpec[] {
  const tools: VoiceToolSpec[] = [];
  // `never` has no agent behind the voice, so nothing to pass to or ask about.
  if (opts.handoff !== 'never') {
    tools.push(
      stringTool(
        PASS_TO_AGENT_TOOL_NAME,
        PASS_TO_AGENT_DESCRIPTION,
        {
          request:
            'What the user wants, in plain words, with anything the agent needs to know to do it.',
        },
        ['request'],
      ),
      stringTool(CHECK_STATUS_TOOL_NAME, CHECK_STATUS_DESCRIPTION, {}, []),
    );
  }
  if (opts.lookBack) {
    tools.push(
      stringTool(
        LOOK_BACK_TOOL_NAME,
        LOOK_BACK_DESCRIPTION,
        { query: 'A few key words to search the chat for.' },
        ['query'],
      ),
    );
  }
  // Every call can look at other chats, on any host (chatLookup.ts).
  tools.push(
    stringTool(
      FIND_CHATS_TOOL_NAME,
      FIND_CHATS_DESCRIPTION,
      {
        query: 'A few words of the chat name or folder; empty to list the open chats.',
        scope:
          'active (the default, or empty) or all, to include snoozed, hidden and archived chats.',
      },
      [],
    ),
    stringTool(
      LIST_OPEN_CHATS_TOOL_NAME,
      LIST_OPEN_CHATS_DESCRIPTION,
      {
        offset: 'Where the page starts; 0 or empty for the first page.',
        hidden: 'true for only hidden chats; false or empty for only chats that are not hidden.',
        jobs: 'true for only chats a job started, false for only chats a person started; empty for both.',
      },
      [],
    ),
    stringTool(
      CHAT_STATUS_TOOL_NAME,
      CHAT_STATUS_DESCRIPTION,
      { chat: "The chat's name (as the user said it, or from find_chats) or its id." },
      ['chat'],
    ),
    stringTool(SEND_TO_CHAT_TOOL_NAME, SEND_TO_CHAT_DESCRIPTION, {
      chat: "The chat's name (as the user said it, or from find_chats) or its id.",
      message: 'What to tell the chat, written as the user would put it to that chat.',
    }),
    stringTool(END_CALL_TOOL_NAME, END_CALL_DESCRIPTION, {}, []),
  );
  if (opts.switchChat) {
    tools.push(
      stringTool(
        SWITCH_CHAT_TOOL_NAME,
        SWITCH_CHAT_DESCRIPTION,
        {
          chat: 'The chat to move to, as the user named it, or its id.',
          message:
            'Optional: what to tell the new chat as the call arrives, written as the user would say it to that chat; empty for nothing.',
        },
        ['chat'],
      ),
    );
  }
  return tools;
}

/** What the voice must know about its own output, whatever the user's instructions say. */
export const SPOKEN_REPLY_RULE = PROMPT_CATALOGUE.get('voice.spoken-reply-rule').default;

/**
 * The voice agent's instructions: the user's voice instructions, then any
 * other text the user set for this kind of session (a voice device's
 * speaking-aloud prompt, who is speaking), then the tone, then the start
 * context, then the one fixed rule that replies are spoken.
 */
export function voiceAgentInstructions(
  parts: {
    instructions: string;
    extra?: string[];
    tone?: string;
    startContext?: string;
  },
  store: PromptStore = prompts,
): string {
  return [
    parts.instructions,
    ...(parts.extra ?? []),
    parts.tone ?? '',
    parts.startContext ?? '',
    store.text('voice.spoken-reply-rule'),
  ]
    .map((p) => p.trim())
    .filter((p) => p !== '')
    .join('\n\n');
}

export type SwitchOutcome =
  | { ok: true; chatId: string; name: string; context: string }
  | { ok: false; message: string };

export type SendToChatOutcome =
  | { ok: true; name: string; queued: boolean; reply: Promise<string>; offline?: undefined }
  | { ok: true; name: string; queued: false; offline: true }
  | { ok: false; message: string };

/** What a provider session asks of the host to run the voice agent's tools. */
export interface VoiceAgentLink extends ChatApprovals {
  /**
   * The chat as it stands, for the start of a call. Throws when the chat
   * cannot be read: a voice that knows nothing of its chat is a failure.
   */
  startContext(chatId: string): Promise<string>;
  /** The user's four relay instructions, read afresh for each push. */
  relayInstructions(): VoiceRelayInstructions;
  /**
   * Pass a request to the chat's agent. Returns at once, once the request is
   * written into the chat and queued; throws when it could not be.
   */
  passToAgent(req: {
    sessionId: string;
    chatId: string;
    request: string;
    source: VoiceTurnSource;
  }): void;
  /** `chat`: also say what the chat's agent is doing and last said, for someone who may hear it. */
  checkStatus(sessionId: string, chatId: string, include: { chat: boolean }): string;
  lookBack(chatId: string, query: string): string;
  /**
   * Show a tool the voice is running through an MCP server in the chat, as any
   * tool call is: returns what to call with its outcome. Throws when the chat
   * cannot take it.
   */
  recordToolCall(
    chatId: string,
    req: { server: string; tool: string; args: Record<string, unknown> },
  ): (outcome: { result: string; isError: boolean }) => void;
  /** Find chats of the account by a few words of name or folder (chatLookup.ts). */
  findChats(chatId: string, query: string, scope?: FindScope): Promise<string>;
  /** A page of the open chats, newest activity first; hidden ones only when the filter asks. */
  listOpenChats(
    chatId: string,
    offset: number,
    filter: { hidden?: boolean; jobs?: boolean },
  ): Promise<string>;
  /**
   * Send `message` to another chat for the call on `chatId`, as `patch_send_to`
   * does. Resolves once that chat has it; `reply` settles with its reply when
   * its turn ends. Rejects when the message was not delivered.
   */
  sendToChat(req: {
    sessionId: string;
    chatId: string;
    chat: string;
    message: string;
  }): Promise<SendToChatOutcome>;
  /** Where another chat stands, read for the call on `chatId`. */
  chatStatus(chatId: string, chat: string): Promise<string>;
  /**
   * An answer the call still owed lands after it ended (spec/07 § Answers after
   * hang-up): reach the user with it, in plain words. Never left only in the chat.
   */
  afterHangup(req: { chatId: string; source: VoiceTurnSource; text: string }): void;
  /** Hang the call up as the agent ending it (`ended_by_agent`): a clean end, not a drop. */
  endCall(sessionId: string): void;
  /** Move the call to another chat on this host; the host re-announces it. */
  switchChat(
    sessionId: string,
    fromChatId: string,
    chat: string,
    message?: string,
  ): Promise<SwitchOutcome>;
}

/** The longest any one of the last messages is shown, so one giant report cannot swamp a call. */
export const START_MESSAGE_MAX_CHARS = 8_000;

/** One message as the start context shows it. */
export interface StartMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number;
}

/** The facts a start context is written from, read from the chat on the host. */
export interface StartFacts {
  name: string | null;
  goal: string | null;
  openQuestions: string[];
  /** The chat's last messages (`voiceStartMessages`), oldest first. */
  recent: StartMessage[];
}

/** The instant part of the start context. */
export function startContextText(
  facts: StartFacts,
  now: number,
  store: PromptStore = prompts,
): string {
  const lines = [
    store.render('voice.start-context.head', {
      now: spokenNow(now, accountTimeZone()),
      name: facts.name ?? 'not named yet',
    }),
  ];
  if (facts.goal) lines.push(store.render('voice.start-context.goal', { goal: facts.goal }));
  if (facts.openQuestions.length > 0) {
    lines.push(
      store.text('voice.start-context.open-questions'),
      ...facts.openQuestions.map((q) => `- ${q}`),
    );
  }
  if (facts.recent.length === 0) {
    lines.push(store.text('voice.start-context.no-messages'));
  } else {
    lines.push(store.text('voice.start-context.recent'));
    for (const m of facts.recent) {
      const text =
        m.text.length > START_MESSAGE_MAX_CHARS
          ? `${m.text.slice(0, START_MESSAGE_MAX_CHARS).trimEnd()}${store.text('voice.start-context.cut')}`
          : m.text;
      lines.push(
        `[${spokenTime(m.at, now, accountTimeZone())}] ${m.role === 'user' ? 'User' : 'Agent'}: ${text}`,
      );
    }
  }
  lines.push(store.render('voice.start-context.older', { tool: LOOK_BACK_TOOL_NAME }));
  return lines.join('\n');
}

/**
 * The first push of a call that answers an agent's ring (spec/07 §
 * Agent-initiated voice): the voice opens by telling the user why the agent
 * called, then waits for their answer.
 */
export function callOpening(reason: string, store: PromptStore = prompts): string {
  return store.render('voice.call-opening', { reason: reason.trim() });
}

/** Has the voice agent put a waiting approval to the user (spec/07 § Permission prompts during voice). */
export function permissionAsk(request: string, store: PromptStore = prompts): string {
  return store.render('voice.permission-ask', { request });
}

/** The same, on a call whose engine cannot say when the user's words are finished. */
export function permissionOnCard(request: string, store: PromptStore = prompts): string {
  return store.render('voice.permission-on-card', { request });
}

/** What the voice is told when the call has moved to another chat. */
export function switchedMessage(
  name: string,
  context: string,
  store: PromptStore = prompts,
): string {
  return store.render('voice.switched', { name, context });
}

/**
 * spec/07 § A call can move between devices — what the voice agent is told when
 * the call moves to its device mid-reply: the rest of the reply, from the start
 * of the sentence the old device was saying.
 */
export function continuedMessage(unspoken: string, store: PromptStore = prompts): string {
  return store.render('voice.continued', { unspoken });
}

/** What the voice is told when the host restarted during the call and has come back. */
export function hostBackMessage(store: PromptStore = prompts): string {
  return store.text('voice.host-back');
}

/** How long ago, in words the voice can say. */
export function ageWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** True when a transcript has no letter or digit in it — "...", ".", "<noise>": silence, not speech. */
export function isNoiseTranscript(text: string): boolean {
  return !/[\p{L}\p{N}]/u.test(text.replace(/<noise>/gi, ''));
}

/**
 * spec/07 § Barge-in — how much of a reply the user heard when they cut it
 * off: the reply's text cut in proportion to the audio played, at a word
 * boundary. Playback is taken to run in real time from the reply's first
 * audio chunk, which is when the surface starts playing it.
 */
export function heardPart(text: string, heardMs: number, audioMs: number): string {
  const { heard, rest } = splitHeard(text, heardMs, audioMs);
  return rest === '' ? text : heard === '' ? '' : `${heard}…`;
}

/**
 * The same cut as `heardPart`, with both sides kept: `heard` ends at a word
 * boundary (no mark) and `rest` is everything after it, beginning with the
 * space it was cut at, so `heard + rest` is always `text`.
 */
export function splitHeard(
  text: string,
  heardMs: number,
  audioMs: number,
): { heard: string; rest: string } {
  if (audioMs <= 0 || heardMs >= audioMs) return { heard: text, rest: '' };
  const keep = Math.floor((text.length * Math.max(0, heardMs)) / audioMs);
  if (keep <= 0) return { heard: '', rest: text };
  const cut = text.slice(0, keep);
  const space = cut.lastIndexOf(' ');
  const heard = (space > 0 ? cut.slice(0, space) : cut).trimEnd();
  return { heard, rest: text.slice(heard.length) };
}
