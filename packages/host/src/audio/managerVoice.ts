// The Manager call (spec/07 § A call to the Manager).
//
// On any other chat a hosted voice (Gemini Live, OpenAI Realtime, ElevenLabs
// Agents) is the light layer in front of the chat's own agent: whatever needs
// real work goes to that agent through `dispatch_to_patch`. The Manager's work
// is talking to other chats, so routing a call through it put two heavy hops
// between the user and the chat they meant (voice → Manager agent →
// patch_send_to → the other chat's agent). On a Manager call the voice IS the
// manager: it is given tools to find chats, read where one stands and send it a
// message (the same delivery patch_send_to makes), and the Manager's agent is
// not in the loop. A chat's reply comes back into the call the same way an
// agent's hand-off result does, and both the message and the reply are written
// into the Manager chat.
//
// This module is the shared half: the prompt text (exported constants, so they
// can be overridden later), the tool definitions the three engines declare, and
// `createManagerVoiceTools`, the host-side implementation the engines call.

import type { Logger } from 'pino';
import {
  DEFAULT_MANAGER_VOICE_PROMPT,
  zonedWallToEpoch,
  type ScreenRequest,
  type TimerRequest,
} from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import {
  CHAT_STATUS_TOOL_NAME,
  FIND_CHATS_TOOL_NAME,
  LIST_OPEN_CHATS_TOOL_NAME,
  SEND_TO_CHAT_TOOL_NAME,
  refuseUnknownArgs,
  stringParamsSchema,
  type VoiceToolSpec,
} from './voiceAgent.js';
import {
  ChatLookupError,
  displayName,
  LIST_LIMIT,
  MANAGER_CHAT_ID,
  words,
  type ChatLookup,
} from './chatLookup.js';

const READ_LIMIT = 25;

/**
 * Tools the voice runs itself on the host, answered at once: the common
 * actions a user asks of a Manager that need no agent (a task, the diary).
 * `ask_agent` is the hand-off for real work: it passes the request to the
 * Manager chat's own agent and returns straight away.
 */
export type ManagerQuickTool = VoiceToolSpec;

export const ADD_TASK_TOOL_NAME = 'add_task';
export const COMPLETE_TASK_TOOL_NAME = 'complete_task';
export const REMOVE_TASK_TOOL_NAME = 'remove_task';
export const READ_PROJECT_TOOL_NAME = 'read_project';
export const CALENDAR_AGENDA_TOOL_NAME = 'calendar_agenda';
export const ADD_EVENT_TOOL_NAME = 'add_event';
export const ASK_AGENT_TOOL_NAME = 'ask_agent';
export const SET_TIMER_TOOL_NAME = 'set_timer';
export const CANCEL_TIMER_TOOL_NAME = 'cancel_timer';
export const UPDATE_TIMER_TOOL_NAME = 'update_timer';
export const LIST_TIMERS_TOOL_NAME = 'list_timers';
export const LIST_SCREENS_TOOL_NAME = 'list_screens';
export const SHOW_ON_SCREEN_TOOL_NAME = 'show_on_screen';
export const UPDATE_SCREEN_TOOL_NAME = 'update_screen';
export const REMOVE_FROM_SCREEN_TOOL_NAME = 'remove_from_screen';
export const SHOW_CARD_TOOL_NAME = 'show_card';
export const LIST_CARDS_TOOL_NAME = 'list_cards';
export const DISMISS_CARD_TOOL_NAME = 'dismiss_card';
export const ARCHIVE_CHAT_TOOL_NAME = 'archive_chat';
export const TV_STATUS_TOOL_NAME = 'tv_status';
export const TV_OPEN_TOOL_NAME = 'tv_open';
export const TV_CONTROL_TOOL_NAME = 'tv_control';
export const TV_SHOW_TOOL_NAME = 'tv_show';
export const TV_LIMITS_TOOL_NAME = 'tv_limits';

export const MANAGER_QUICK_TOOLS: readonly ManagerQuickTool[] = [
  {
    name: ADD_TASK_TOOL_NAME,
    description:
      "Add a task to the user's to-do list (Todoist). Answers at once. Use it for anything like " +
      '"log a task", "remind me to", "add to my list".',
    schema: stringParamsSchema(
      {
        content: 'The task, as a short phrase.',
        due: 'When it is due, in plain words ("tomorrow", "friday", "2026-12-01"); empty for none.',
        project: 'The list it belongs on ("Groceries"), as the user said it; empty for the Inbox.',
      },
      ['content'],
    ),
  },
  {
    name: COMPLETE_TASK_TOOL_NAME,
    description:
      "Tick off a task in the user's to-do list (Todoist) by a few words of its text. Answers at " +
      'once. If several tasks match it says so: ask the user which.',
    schema: stringParamsSchema(
      {
        task: 'A few words of the task text.',
        project: 'The list it is on, as the user said it; empty to look in every list.',
      },
      ['task'],
    ),
  },
  {
    name: REMOVE_TASK_TOOL_NAME,
    description:
      "Delete a task from the user's to-do list (Todoist) by a few words of its text, when the " +
      'user asks to remove it. A finished task is complete_task instead. Answers at once.',
    schema: stringParamsSchema(
      {
        task: 'A few words of the task text.',
        project: 'The list it is on, as the user said it; empty to look in every list.',
      },
      ['task'],
    ),
  },
  {
    name: READ_PROJECT_TOOL_NAME,
    description:
      "Read out the open tasks on one of the user's to-do lists (Todoist), such as Groceries. " +
      'Answers at once.',
    schema: stringParamsSchema({ project: 'The list name, as the user said it.' }, ['project']),
  },
  {
    name: CALENDAR_AGENDA_TOOL_NAME,
    description:
      "Read the user's calendar for a day or a range. Answers at once with each event's title and " +
      'time. Dates are YYYY-MM-DD; with no dates it is today.',
    schema: stringParamsSchema(
      {
        from: 'First day, YYYY-MM-DD; empty for today.',
        to: 'Last day, YYYY-MM-DD; empty for the same day as from.',
        query: 'A few words to search event titles for; empty for all.',
      },
      [],
    ),
  },
  {
    name: ADD_EVENT_TOOL_NAME,
    description:
      "Put an event in the user's calendar. Answers at once. Times are in the account time zone, ISO " +
      '(2026-12-01T14:00:00); for an all-day event pass a plain date as start and set all_day.',
    schema: stringParamsSchema(
      {
        title: 'The event title.',
        start: 'Start, ISO datetime or a date for all-day.',
        end: 'End, ISO datetime; required unless the event is all day.',
        all_day: 'The word "true" for an all-day event, otherwise empty.',
      },
      ['title', 'start'],
    ),
  },
  {
    name: SET_TIMER_TOOL_NAME,
    description:
      'Start a timer ("ten minutes") or set an alarm ("for 7am"). Patch keeps it and rings it ' +
      'when it is done, even after this conversation ends. Give seconds for a timer, or at for ' +
      'an alarm. Never use it to ask how a timer is going: that is list_timers.',
    schema: stringParamsSchema(
      {
        seconds: 'How long, in whole seconds (ten minutes is 600); empty for an alarm.',
        at: 'For an alarm: the time, in the account time zone, ISO (2026-12-01T07:00:00); empty for a timer.',
        label: 'What it is for ("pasta"); empty if the user did not say.',
      },
      [],
    ),
  },
  {
    name: LIST_TIMERS_TOOL_NAME,
    description:
      'Read the timers and alarms that are set and how long each has left. Answers at once. ' +
      'Use it for "how are my timers", "how long is left", "what timers do I have". It sets nothing.',
    schema: stringParamsSchema({}, []),
  },
  {
    name: CANCEL_TIMER_TOOL_NAME,
    description:
      'Cancel a timer or alarm, or stop one that is ringing. Say which by its label or id; ' +
      'empty when there is only one.',
    schema: stringParamsSchema(
      { timer: "The timer's label or id; empty when there is only one." },
      [],
    ),
  },
  {
    name: UPDATE_TIMER_TOOL_NAME,
    description:
      'Change a timer: pause it, resume it, add or take off time, set a new time left, or ' +
      'rename it. Give what to change; more than one at once is fine.',
    schema: stringParamsSchema(
      {
        timer: "The timer's label or id; empty when there is only one.",
        add_seconds: 'Seconds to add; negative to take off ("two more minutes" is 120).',
        set_seconds: 'Make it this many seconds from now, replacing the time left.',
        state: 'The word "pause" to hold it, or "resume" to start it again; otherwise empty.',
        rename: 'A new name for it; otherwise empty.',
      },
      [],
    ),
  },
  {
    name: LIST_SCREENS_TOOL_NAME,
    description:
      'Read the screens set up in the house: each one, whether it is online and what it shows. ' +
      'Answers at once. It changes nothing.',
    schema: stringParamsSchema({}, []),
  },
  {
    name: SHOW_ON_SCREEN_TOOL_NAME,
    description:
      'Put a page on a screen: a recipe, a list, a chart, anything you can write as HTML. ' +
      'Answers at once with the page id. One page fills the screen; more become tabs. Timers ' +
      'and the clock are drawn by Patch, so never put them in the page.',
    schema: stringParamsSchema(
      {
        screen: "The screen's name; empty when there is only one.",
        title: "The name on the page's tab, a word or two.",
        html: 'The page, as complete HTML.',
        fullscreen: 'The word "true" to fill the screen with no frame, otherwise empty.',
      },
      ['title', 'html'],
    ),
  },
  {
    name: UPDATE_SCREEN_TOOL_NAME,
    description:
      'Change a page that is on a screen: new HTML, a new tab name, or full screen on or off. ' +
      'Say which page by its title or id; empty when only one is showing.',
    schema: stringParamsSchema(
      {
        screen: "The screen's name; empty when there is only one.",
        page: "The page's title or id; empty when only one is showing.",
        title: 'A new tab name; otherwise empty.',
        html: 'The new page, as complete HTML; otherwise empty.',
        fullscreen: 'The word "true" or "false" to change full screen; otherwise empty.',
      },
      [],
    ),
  },
  {
    name: REMOVE_FROM_SCREEN_TOOL_NAME,
    description:
      'Take a page off a screen; with nothing left it goes back to the clock. Say which page ' +
      'by its title or id; empty when only one is showing.',
    schema: stringParamsSchema(
      {
        screen: "The screen's name; empty when there is only one.",
        page: "The page's title or id; empty when only one is showing.",
      },
      [],
    ),
  },
  {
    name: SHOW_CARD_TOOL_NAME,
    description:
      'Leave a small note on the idle screens, like "Bins out tonight". Answers at once with the ' +
      'card id. The user taps it to dismiss it.',
    schema: stringParamsSchema(
      {
        text: 'The note, a few words.',
        detail: 'A short line under it; otherwise empty.',
        until:
          'When it goes by itself, in the account time zone, ISO (2026-12-04T22:00:00); otherwise empty.',
        screens: 'The screens it is for, names separated by commas; empty for every screen.',
      },
      ['text'],
    ),
  },
  {
    name: LIST_CARDS_TOOL_NAME,
    description: 'Read the notes showing on the screens. Answers at once. It changes nothing.',
    schema: stringParamsSchema({}, []),
  },
  {
    name: DISMISS_CARD_TOOL_NAME,
    description:
      'Take a note down from every screen. Say which by its text or id; empty when only one is showing.',
    schema: stringParamsSchema({ card: "The card's text or id; empty when only one." }, []),
  },
  {
    name: TV_STATUS_TOOL_NAME,
    description:
      'Say what is on the TV: which app, playing or paused, and the title when it is known. ' +
      'Answers at once. It changes nothing.',
    schema: stringParamsSchema({ tv: "The TV's name; empty when there is only one." }, []),
  },
  {
    name: TV_OPEN_TOOL_NAME,
    description:
      'Open an app on the TV by its name, or a link (a YouTube link opens straight to the video). ' +
      'At bedtime it is refused until the PIN has been entered on the TV: say the reason it gives.',
    schema: stringParamsSchema(
      {
        tv: "The TV's name; empty when there is only one.",
        target: 'The app name, or a link.',
      },
      ['target'],
    ),
  },
  {
    name: TV_CONTROL_TOOL_NAME,
    description:
      'Control the TV: play, pause, seek, volume, standby or wake. At bedtime play and wake are ' +
      'refused until the PIN has been entered on the TV: say the reason it gives.',
    schema: stringParamsSchema(
      {
        tv: "The TV's name; empty when there is only one.",
        command: 'One of play, pause, seek, volume, standby, wake.',
        value:
          'For seek, the number of seconds from the start; for volume, 0 to 100; otherwise empty.',
      },
      ['command'],
    ),
  },
  {
    name: TV_SHOW_TOOL_NAME,
    description:
      'Put a note on the TV screen, drawn large. Answers at once. Use the screen tools for a full page.',
    schema: stringParamsSchema(
      {
        tv: "The TV's name; empty when there is only one.",
        note: 'The words to show.',
        title: 'A short name for it; otherwise empty.',
      },
      ['note'],
    ),
  },
  {
    name: TV_LIMITS_TOOL_NAME,
    description:
      "Read the TV's bedtime, or change it. At bedtime the TV goes to standby and asks for a PIN " +
      'when woken. Give a start and/or an end as HH:MM to change it; empty to just read it.',
    schema: stringParamsSchema(
      {
        start: 'Bedtime start as HH:MM, 24 hour; otherwise empty.',
        end: 'Bedtime end as HH:MM, 24 hour; otherwise empty.',
      },
      [],
    ),
  },
  {
    name: ARCHIVE_CHAT_TOOL_NAME,
    description:
      'Archive a chat, by its name or id, when the user asks to archive it. It stops anything the ' +
      'chat is running and takes it off the list; a later message to it brings it back. Answers ' +
      'at once. If several chats match it says so: ask the user which.',
    schema: stringParamsSchema({ chat: "The chat's name (as the user said it) or its id." }, [
      'chat',
    ]),
  },
  {
    name: ASK_AGENT_TOOL_NAME,
    description:
      "Hand real work to the Manager's own agent: research, changes to code or files, anything that " +
      'needs more than a lookup or the tools above. Returns at once to say it was passed on; the ' +
      'result is written in the Manager chat, not read out here.',
    schema: stringParamsSchema(
      { request: 'What the agent should do, in plain language, with the detail it needs.' },
      ['request'],
    ),
  },
];

export const MANAGER_QUICK_TOOL_NAMES: ReadonlySet<string> = new Set(
  MANAGER_QUICK_TOOLS.map((t) => t.name),
);

/** The string arguments of a tool call, whatever shape the engine gave them. */
export function stringArgs(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  );
}

/** The built-in voice prompt; Settings → Manager can replace it (`managerVoicePrompt`). */
/**
 * The Manager voice's rule for a speaker who pauses mid-sentence. (An ordinary
 * call's voice agent is told only the user's voice instructions; spec/07 §
 * Voice instructions.)
 */
export const FRAGMENT_RULE =
  'The user often pauses mid-sentence ("uh", "um", "so basically"). If what you heard is an ' +
  'unfinished sentence, a fragment, or ends on a filler word or a dangling clause, it is not a ' +
  'full request yet: say nothing and wait for the rest. Only respond once the request is ' +
  'complete, and never ask "what do you mean?" about half a sentence.\n\n';

/**
 * The brief acknowledgement before a Manager tool that takes a while. Useful
 * when the answer is a while coming, grating when it is the same two words
 * every time or comes in front of an answer that was going to be instant.
 */
export const ACKNOWLEDGEMENT_RULE =
  'A brief acknowledgement before a hand-off is optional. Skip it when the answer will be quick — ' +
  'a short look-up, or a tool that answers at once — and just give the answer. When you do say ' +
  'one, keep it to a few words and vary it: never the same words twice in a row, and not always ' +
  '"one sec" (for instance "let me check", "on it", "I\'ll find out", "give me a moment", or just ' +
  '"okay"). ';

export const MANAGER_VOICE_PREAMBLE = `${DEFAULT_MANAGER_VOICE_PROMPT}\n\n`;

export const MANAGER_TOOLS_RULE =
  `To add a to-do call ${ADD_TASK_TOOL_NAME} (with the list when the user names one); to tick one ` +
  `off call ${COMPLETE_TASK_TOOL_NAME}; to delete one call ${REMOVE_TASK_TOOL_NAME}; to hear a ` +
  `list call ${READ_PROJECT_TOOL_NAME}; to read the diary call ${CALENDAR_AGENDA_TOOL_NAME}; ` +
  `to book something call ${ADD_EVENT_TOOL_NAME}; for a timer or alarm call ${SET_TIMER_TOOL_NAME}, ` +
  `and to hear how the timers are going call ${LIST_TIMERS_TOOL_NAME} — asking about a timer never ` +
  `sets a new one. To put something on a screen call ${SHOW_ON_SCREEN_TOOL_NAME}, to change it ` +
  `${UPDATE_SCREEN_TOOL_NAME}, to take it off ${REMOVE_FROM_SCREEN_TOOL_NAME}, and to see the ` +
  `screens ${LIST_SCREENS_TOOL_NAME}; for a short note on the idle screens call ` +
  `${SHOW_CARD_TOOL_NAME}, to see them ${LIST_CARDS_TOOL_NAME}, to take one down ${DISMISS_CARD_TOOL_NAME}. To archive a chat call ${ARCHIVE_CHAT_TOOL_NAME} with its name. For the TV: ${TV_STATUS_TOOL_NAME} says what is on, ${TV_OPEN_TOOL_NAME} opens an app or link, ${TV_CONTROL_TOOL_NAME} plays, pauses, seeks, sets the volume, puts it on standby or wakes it, ${TV_SHOW_TOOL_NAME} puts a note on it and ${TV_LIMITS_TOOL_NAME} reads or changes its bedtime. A request to log, add or remind is one of these ` +
  `— never go looking for a chat for it. The call started with every open chat listed; to find a chat call ${FIND_CHATS_TOOL_NAME}, and for a fresh or longer list call ${LIST_OPEN_CHATS_TOOL_NAME}; to say how ` +
  `one is getting on call ${CHAT_STATUS_TOOL_NAME}; to tell or ask an existing chat something call ` +
  `${SEND_TO_CHAT_TOOL_NAME} with the chat and the message, phrased for that chat. Only when the ` +
  `user names a chat does it go there. Real work that none of these covers — research, changes, ` +
  `anything needing more than a lookup — call ${ASK_AGENT_TOOL_NAME}. If a chat name could mean ` +
  'more than one chat, the tool says so: ask the user which one, naming the choices. Never guess ' +
  'a chat or invent what one is doing, and never say a task or event was added, or a chat or ' +
  'agent told something, unless the tool returned that it was done. If a tool reports it failed ' +
  'or is not set up, say so plainly. Speech-to-text sometimes mishears: a reply that is not clear ' +
  'English, or does not fit what you just asked, is not a yes. Before sending anything to a chat, ' +
  'or starting anything that goes outside this call (a message, a background job, a push to a ' +
  'repo), the user must have clearly asked for exactly that; if you only inferred it from a short ' +
  'or odd phrase, say what you heard and ask them to confirm first. Keep every spoken answer to one or two short sentences.\n\n';

/** What a Manager call's voice does with a chat's reply, which arrives as a pushed message. */
export const MANAGER_REPLY_RULE =
  `${SEND_TO_CHAT_TOOL_NAME} answers as soon as the chat has the message. Say in a few words ` +
  'that it has gone — vary how you say it — then carry on. When the chat answers, its reply ' +
  'arrives as a message naming the chat: tell the user the gist in one or two short sentences, ' +
  'not the whole text, and let them ask for more. If the reply is only a receipt — the chat saying ' +
  'it has passed the request on or sent it to another chat, with no answer in it — say nothing: ' +
  'you have already told the user it has gone. Several chats can be working at once. Never say ' +
  '"still waiting" unless the user asks how one is going.\n\n';

// ---------------------------------------------------------------------------
// The host side.

/** Where a quick tool was called from. */
export interface ManagerQuickContext {
  /** The voice device the conversation is on; absent for an app call. */
  deviceId?: string;
}

export interface ManagerVoiceTools {
  /** Who the voice is told it is (`host.settings` → `managerVoicePrompt`). Absent: the built-in text. */
  voicePrompt?: () => string;
  /** The Manager chat's own prompt (`managerPrompt`), put ahead of the voice prompt. Absent or blank: none. */
  managerPrompt?: () => string | undefined;
  /** Run one of {@link MANAGER_QUICK_TOOLS}; rejects when the action failed or is not set up. */
  quick(name: string, args: unknown, ctx?: ManagerQuickContext): Promise<string>;
}

export interface ManagerVoiceHostDeps {
  logger: Logger;
  /** Finding and resolving chats: the lookup every call shares (chatLookup.ts). */
  lookup: ChatLookup;
  /** Add a to-do; resolves with the task as it was filed. Rejects when Todoist is unreachable. */
  addTask(req: { content: string; due: string; project: string }): Promise<string>;
  /** Open to-dos, on one project or (empty name) across all. Rejects when the project is unknown. */
  listTasks(project: string): Promise<Array<{ id: string; content: string }>>;
  /** Tick one to-do off, or delete it; resolve once Todoist has done it. */
  closeTask(id: string): Promise<void>;
  deleteTask(id: string): Promise<void>;
  /** Run the calendar tool with these arguments; resolves with its output. */
  calendar(args: string[]): Promise<string>;
  /** Timers and alarms live on the server; resolves with what to tell the user, rejects on a refusal. */
  timers(req: TimerRequest): Promise<string>;
  /** Screens are kept by the server; resolves with what to tell the user, rejects on a refusal. */
  screens(req: ScreenRequest): Promise<string>;
  /** Archive a chat on this host or any other; rejects when it could not be archived. */
  archiveChat(chatId: string): Promise<void>;
  /** Hand a request to the Manager chat's own agent; resolves once it has it. */
  askAgent(request: string): Promise<void>;
  /** A quiet `[call]` line in the Manager chat. */
  recordNote(line: string): void;
  /** The account's Manager voice prompt, read at the start of each call. */
  voicePrompt?: () => string;
  /** The Manager's own prompt, read at the start of each call. */
  managerPrompt?: () => string | undefined;
}

/** The day after a YYYY-MM-DD date: Google's all-day end is exclusive. */
function nextDay(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new ChatLookupError(`"${date}" is not a date.`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** A number the voice passed as text; a lookup error when it is not one. */
function seconds(args: Record<string, string>, key: string): number | undefined {
  const raw = (args[key] ?? '').trim();
  if (raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new ChatLookupError(`"${raw}" is not a number of seconds.`);
  return n;
}

const TV_COMMANDS = ['play', 'pause', 'seek', 'volume', 'standby', 'wake'] as const;

function tvRequest(name: string, args: Record<string, string>): ScreenRequest {
  const screen = (args['tv'] ?? '').trim();
  const target = screen !== '' ? { screen } : {};
  if (name === TV_STATUS_TOOL_NAME) return { action: 'tv_status', ...target };
  if (name === TV_OPEN_TOOL_NAME) {
    return { action: 'tv_open', ...target, target: (args['target'] ?? '').trim() };
  }
  if (name === TV_SHOW_TOOL_NAME) {
    const title = (args['title'] ?? '').trim();
    return {
      action: 'tv_show',
      ...target,
      note: (args['note'] ?? '').trim(),
      ...(title !== '' ? { title } : {}),
    };
  }
  if (name === TV_LIMITS_TOOL_NAME) {
    const start = (args['start'] ?? '').trim();
    const end = (args['end'] ?? '').trim();
    return {
      action: 'tv_limits',
      ...(start !== '' ? { bedtimeStart: start } : {}),
      ...(end !== '' ? { bedtimeEnd: end } : {}),
    };
  }
  const command = (args['command'] ?? '').trim().toLowerCase();
  if (!(TV_COMMANDS as readonly string[]).includes(command)) {
    throw new ChatLookupError(`The command is one of ${TV_COMMANDS.join(', ')}.`);
  }
  const raw = (args['value'] ?? '').trim();
  const value = raw === '' ? undefined : Number(raw);
  if (value !== undefined && !Number.isFinite(value)) {
    throw new ChatLookupError(`"${raw}" is not a number.`);
  }
  return {
    action: 'tv_control',
    ...target,
    command: command as (typeof TV_COMMANDS)[number],
    ...(value !== undefined ? { value } : {}),
  };
}

function screenRequest(name: string, args: Record<string, string>): ScreenRequest {
  if (name === LIST_CARDS_TOOL_NAME) return { action: 'list_cards' };
  if (name === DISMISS_CARD_TOOL_NAME) {
    return { action: 'dismiss_card', card: (args['card'] ?? '').trim() };
  }
  if (name === SHOW_CARD_TOOL_NAME) {
    const detail = (args['detail'] ?? '').trim();
    const untilRaw = (args['until'] ?? '').trim();
    const names = (args['screens'] ?? '')
      .split(',')
      .map((n) => n.trim())
      .filter((n) => n !== '');
    return {
      action: 'show_card',
      text: (args['text'] ?? '').trim(),
      ...(detail !== '' ? { detail } : {}),
      // The user's time zone, as for an alarm.
      ...(untilRaw !== '' ? { until: accountLocalToEpoch(untilRaw) } : {}),
      ...(names.length > 0 ? { screens: names } : {}),
    };
  }
  const screen = (args['screen'] ?? '').trim();
  const page = (args['page'] ?? '').trim();
  const flag = (key: string): boolean | undefined => {
    const v = (args[key] ?? '').trim().toLowerCase();
    if (v === '') return undefined;
    if (v === 'true' || v === 'false') return v === 'true';
    throw new ChatLookupError(`${key.replace('_', ' ')} is "true" or "false".`);
  };
  const title = (args['title'] ?? '').trim();
  const html = args['html'] ?? '';
  const fullscreen = flag('fullscreen');
  if (name === LIST_SCREENS_TOOL_NAME) return { action: 'list' };
  if (name === REMOVE_FROM_SCREEN_TOOL_NAME) {
    return { action: 'remove', screen, page };
  }
  if (name === UPDATE_SCREEN_TOOL_NAME) {
    return {
      action: 'update',
      screen,
      page,
      ...(title !== '' ? { title } : {}),
      ...(html.trim() !== '' ? { html } : {}),
      ...(fullscreen !== undefined ? { fullscreen } : {}),
    };
  }
  return {
    action: 'show',
    screen,
    title,
    html,
    ...(fullscreen !== undefined ? { fullscreen } : {}),
  };
}

function timerRequest(
  name: string,
  args: Record<string, string>,
  deviceId: string | undefined,
): TimerRequest {
  const timer = (args['timer'] ?? '').trim();
  if (name === LIST_TIMERS_TOOL_NAME) return { action: 'list' };
  if (name === CANCEL_TIMER_TOOL_NAME) return { action: 'cancel', timer };
  if (name === UPDATE_TIMER_TOOL_NAME) {
    const add = seconds(args, 'add_seconds');
    const set = seconds(args, 'set_seconds');
    const state = (args['state'] ?? '').trim().toLowerCase();
    if (state !== '' && state !== 'pause' && state !== 'resume') {
      throw new ChatLookupError('State is "pause" or "resume".');
    }
    const rename = (args['rename'] ?? '').trim();
    if (add === undefined && set === undefined && state === '' && rename === '') {
      throw new ChatLookupError(
        'Say what to change: pause, resume, add time, the new time, or a name.',
      );
    }
    return {
      action: 'update',
      timer,
      ...(add !== undefined ? { addSeconds: add } : {}),
      ...(set !== undefined ? { setSeconds: set } : {}),
      ...(state !== '' ? { paused: state === 'pause' } : {}),
      ...(rename !== '' ? { label: rename } : {}),
    };
  }
  const secs = seconds(args, 'seconds');
  const atRaw = (args['at'] ?? '').trim();
  let at: number | undefined;
  if (atRaw !== '') {
    // The account's zone; Date.parse of a zone-less ISO string would use the host's zone.
    at = accountLocalToEpoch(atRaw);
  }
  if (secs === undefined && at === undefined) {
    throw new ChatLookupError('Say how long the timer is, or what time the alarm is for.');
  }
  const label = (args['label'] ?? '').trim();
  return {
    action: 'set',
    ...(deviceId !== undefined ? { deviceId } : {}),
    ...(label !== '' ? { label } : {}),
    ...(at !== undefined ? { at } : { seconds: secs! }),
  };
}

/** An ISO date-time with no zone, read in the account's time zone. */
export function accountLocalToEpoch(iso: string): number {
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(iso)) {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) throw new ChatLookupError(`"${iso}" is not a time.`);
    return t;
  }
  const asUtc = Date.parse(`${iso}Z`);
  if (Number.isNaN(asUtc)) throw new ChatLookupError(`"${iso}" is not a time.`);
  return zonedWallToEpoch(asUtc, accountTimeZone());
}

export function createManagerVoiceTools(deps: ManagerVoiceHostDeps): ManagerVoiceTools {
  return {
    ...(deps.voicePrompt ? { voicePrompt: deps.voicePrompt } : {}),
    ...(deps.managerPrompt ? { managerPrompt: deps.managerPrompt } : {}),
    async quick(name, rawArgs, ctx) {
      const spec = MANAGER_QUICK_TOOLS.find((t) => t.name === name);
      if (spec) {
        try {
          refuseUnknownArgs(name, spec.schema, (rawArgs ?? {}) as Record<string, unknown>);
        } catch (err) {
          throw new ChatLookupError((err as Error).message);
        }
      }
      const args = stringArgs(rawArgs);
      const need = (k: string): string => {
        const v = (args[k] ?? '').trim();
        if (v === '') throw new ChatLookupError(`Say the ${k.replace('_', ' ')}.`);
        return v;
      };
      if (name === ADD_TASK_TOOL_NAME) {
        const content = need('content');
        const out = await deps.addTask({
          content,
          due: (args['due'] ?? '').trim(),
          project: (args['project'] ?? '').trim(),
        });
        deps.recordNote(`task added: ${content}`);
        return out;
      }
      if (name === COMPLETE_TASK_TOOL_NAME || name === REMOVE_TASK_TOOL_NAME) {
        const wanted = need('task');
        const project = (args['project'] ?? '').trim();
        const tasks = await deps.listTasks(project);
        const where = project === '' ? '' : ` on "${project}"`;
        const lower = wanted.toLowerCase();
        const exact = tasks.filter((t) => t.content.toLowerCase() === lower);
        const terms = words(wanted);
        const found =
          exact.length > 0
            ? exact
            : tasks.filter((t) => {
                const hay = words(t.content);
                return terms.every((w) => hay.some((h) => h.startsWith(w)));
              });
        if (found.length === 0)
          throw new ChatLookupError(`No open task${where} matches "${wanted}".`);
        if (found.length > 1) {
          throw new ChatLookupError(
            `Several tasks${where} match "${wanted}": ${found
              .slice(0, LIST_LIMIT)
              .map((t) => `"${t.content}"`)
              .join(', ')}. Ask the user which one.`,
          );
        }
        const task = found[0]!;
        if (name === COMPLETE_TASK_TOOL_NAME) {
          await deps.closeTask(task.id);
          deps.recordNote(`task ticked off: ${task.content}`);
          return `Ticked off "${task.content}".`;
        }
        await deps.deleteTask(task.id);
        deps.recordNote(`task removed: ${task.content}`);
        return `Removed "${task.content}".`;
      }
      if (name === READ_PROJECT_TOOL_NAME) {
        const project = need('project');
        const tasks = await deps.listTasks(project);
        if (tasks.length === 0) return `"${project}" has no open tasks.`;
        const shown = tasks.slice(0, READ_LIMIT).map((t) => t.content);
        const more = tasks.length > READ_LIMIT ? ` (and ${tasks.length - READ_LIMIT} more)` : '';
        return `"${project}" has ${tasks.length} open: ${shown.join('; ')}${more}.`;
      }
      if (name === CALENDAR_AGENDA_TOOL_NAME) {
        const from = (args['from'] ?? '').trim();
        const to = (args['to'] ?? '').trim();
        const q = (args['query'] ?? '').trim();
        const out = await deps.calendar([
          'list',
          ...(from ? ['--from', from] : []),
          ...(to ? ['--to', to] : []),
          ...(q ? ['--q', q] : []),
        ]);
        return out.trim() === '' || out.trim() === '[]' ? 'Nothing in the calendar.' : out;
      }
      if (name === ADD_EVENT_TOOL_NAME) {
        const title = need('title');
        const start = need('start');
        const allDay = (args['all_day'] ?? '').trim().toLowerCase() === 'true';
        const end = (args['end'] ?? '').trim();
        if (!allDay && end === '') {
          throw new ChatLookupError('Say when the event ends, or make it all day.');
        }
        const out = await deps.calendar([
          'create',
          '--title',
          title,
          '--start',
          start,
          '--end',
          end || nextDay(start),
          ...(allDay ? ['--all-day'] : []),
        ]);
        deps.recordNote(`event added: ${title} (${start})`);
        return `Added. ${out}`;
      }
      if (
        name === SET_TIMER_TOOL_NAME ||
        name === LIST_TIMERS_TOOL_NAME ||
        name === CANCEL_TIMER_TOOL_NAME ||
        name === UPDATE_TIMER_TOOL_NAME
      ) {
        return deps.timers(timerRequest(name, args, ctx?.deviceId));
      }
      if (
        name === LIST_SCREENS_TOOL_NAME ||
        name === SHOW_ON_SCREEN_TOOL_NAME ||
        name === UPDATE_SCREEN_TOOL_NAME ||
        name === REMOVE_FROM_SCREEN_TOOL_NAME ||
        name === SHOW_CARD_TOOL_NAME ||
        name === LIST_CARDS_TOOL_NAME ||
        name === DISMISS_CARD_TOOL_NAME
      ) {
        return deps.screens(screenRequest(name, args));
      }
      if (
        name === TV_STATUS_TOOL_NAME ||
        name === TV_OPEN_TOOL_NAME ||
        name === TV_CONTROL_TOOL_NAME ||
        name === TV_SHOW_TOOL_NAME ||
        name === TV_LIMITS_TOOL_NAME
      ) {
        return deps.screens(tvRequest(name, args));
      }
      if (name === ARCHIVE_CHAT_TOOL_NAME) {
        const target = await deps.lookup.resolve(need('chat'), MANAGER_CHAT_ID);
        const label = displayName(target);
        if (target.status === 'archived') return `"${label}" is already archived.`;
        await deps.archiveChat(target.chatId);
        deps.recordNote(`chat archived: ${label}`);
        return `Archived "${label}".`;
      }
      if (name === ASK_AGENT_TOOL_NAME) {
        const request = need('request');
        await deps.askAgent(request);
        deps.recordNote(`-> agent: ${request}`);
        return 'Passed to the agent. Its result will be in the Manager chat, not read out here.';
      }
      throw new Error(`There is no tool called ${name} on this call.`);
    },
  };
}

/**
 * The voice's instructions on a call to the Manager (spec/07 § A call to the
 * Manager).
 */
export function managerHostedInstruction(voicePrompt?: string, managerPrompt?: string): string {
  const voice = voicePrompt?.trim() ? `${voicePrompt.trim()}\n\n` : MANAGER_VOICE_PREAMBLE;
  // The Manager's own prompt comes first: the voice is the Manager, with the voice prompt on top.
  const manager = managerPrompt?.trim() ? `${managerPrompt.trim()}\n\n` : '';
  return (
    manager +
    voice +
    FRAGMENT_RULE +
    MANAGER_TOOLS_RULE +
    ACKNOWLEDGEMENT_RULE +
    '\n\n' +
    MANAGER_REPLY_RULE
  ).trimEnd();
}
