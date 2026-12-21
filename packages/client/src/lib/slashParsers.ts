import { parseReminderArg, type ReminderEvery } from '@patch/wire';
import type { ModelOption } from '../stores/modelCatalogStore.js';

// `/clear` slash command — clears the current chat's visible timeline from the
// UI without touching server-side history. The chat history stays on the host;
// `/clear` is a "fresh-screen" UX affordance so the view feels uncluttered after
// a long conversation.
//
// This is a BUILT-IN slash command, not a skill: it is always available in any
// chat regardless of folder, and it appears in the slash-command dropdown
// alongside skills.

/**
 * Parse a composer message. Returns `true` when the message is the `/clear`
 * command; `false` for anything else. Case-insensitive. No arguments are
 * accepted — `/clear foo` is NOT a clear command.
 */
export function parseClearCommand(message: string): boolean {
  return /^\/clear$/i.test(message.trim());
}

/** The built-in command entry for the slash-command autocomplete dropdown. */
export const CLEAR_COMMAND_NAME = 'clear';
export const CLEAR_COMMAND_DESCRIPTION = 'Clear the visible chat transcript';

// `/goal <text>` in the composer opens the goal editor on the text (spec/04 § Goals);
// confirming sets the goal and sends the text as the turn. `/goal clear` (or
// off/none/cancel/remove/stop), or a bare `/goal`, CLEARS it.
//
// This is a pure parse so it's unit-testable in isolation and the composer's
// send path stays a thin dispatch. `/goal` is matched case-insensitively on the
// command word only; the goal text itself is preserved verbatim (trimmed).

export interface GoalCommand {
  /** True when the message is a `/goal` command (and NOT a normal chat turn). */
  isGoal: boolean;
  /** The goal to set — `null` clears it. Only meaningful when `isGoal`. */
  goal: string | null;
  /**
   * The message to send as the turn: the input with the `/goal` token removed.
   * Empty when nothing but the command was typed. Only meaningful when `isGoal`.
   */
  message: string;
}

// A goal that is exactly one of these words is a request to clear, not a goal
// to set — "/goal clear" must never create a goal whose text is "clear".
const CLEAR_WORDS = new Set(['clear', 'off', 'none', 'cancel', 'remove', 'stop']);

const NOT_GOAL: GoalCommand = { isGoal: false, goal: null, message: '' };

/**
 * Parse a composer message. `/goal` is a command wherever it appears as its own
 * word (start of the message or after whitespace). The goal is the text after
 * it (`null` when nothing follows — a clear); text before it stays part of the
 * message sent. Any message without a `/goal` word → `isGoal: false`.
 */
export function parseGoalCommand(message: string): GoalCommand {
  const text = message.trim();
  const m = /(^|\s)\/goal(?=\s|$)/i.exec(text);
  if (!m) return NOT_GOAL;
  const before = text.slice(0, m.index + m[1]!.length).trim();
  const rest = text.slice(m.index + m[0].length).trim();
  if (CLEAR_WORDS.has(rest.toLowerCase())) {
    return { isGoal: true, goal: null, message: before };
  }
  return {
    isGoal: true,
    goal: rest.length > 0 ? rest : null,
    message: [before, rest].filter((x) => x.length > 0).join(' '),
  };
}

/** The built-in command entry for the slash-command autocomplete dropdown. */
export const GOAL_COMMAND_NAME = 'goal';
export const GOAL_COMMAND_DESCRIPTION = 'Set the chat goal; "/goal clear" removes it';

// patch/todo.md — Reminders. Typing `/remind <text>` in the composer sets the
// chat's reminder instead of sending a message; the reminder then shows at the
// top of the chat (ReminderBanner). A bare `/remind` (no text) CLEARS it.
//
// This is a pure parse so it's unit-testable in isolation and the composer's
// send path stays a thin dispatch. `/remind` is matched case-insensitively on
// the command word only; the reminder text itself is preserved verbatim (trimmed).

export interface ReminderCommand {
  /** True when the message is a `/remind` command (and NOT a normal chat turn). */
  isReminder: boolean;
  /** The reminder to set — `null` clears it. Only meaningful when `isReminder`. */
  reminder: string | null;
  /** How often to re-inject it into the agent (`/remind every 10 turns …`); `null` = banner only. */
  every: ReminderEvery | null;
  /** Set when the command was malformed (e.g. a cadence with no text). */
  error?: string;
}

const NOT_REMINDER: ReminderCommand = { isReminder: false, reminder: null, every: null };

/**
 * Parse a composer message. Returns `{ isReminder: true, reminder }` when the
 * message is a `/remind` command — `reminder` is the trimmed text after the
 * command, or `null` when nothing followed (a clear). Any other message →
 * `isReminder: false`.
 */
export function parseReminderCommand(message: string): ReminderCommand {
  const m = /^\/remind(?:\s+([\s\S]*))?$/i.exec(message.trim());
  if (!m) return NOT_REMINDER;
  try {
    const { reminder, every } = parseReminderArg(m[1] ?? null);
    return { isReminder: true, reminder, every };
  } catch (e) {
    return { isReminder: true, reminder: null, every: null, error: (e as Error).message };
  }
}

// 02-host.md § Self-wake — `/loop` slash command. Typing `/loop <interval>
// <message>` in the composer arms a DURABLE recurring self-wake instead of
// sending a chat turn — the host re-delivers `message` into this chat every
// `interval`, forever, until stopped. A bare `/loop` (no interval) CLEARS the
// pending wake (loop or plain one-shot — the composer's stop path). Unlike
// `/goal`/`/remind`, this reaches the same underlying scheduler the agent's
// `patch_loop` tool call reaches (see `chat.loop_request` in `@patch/wire`).
//
// This is a pure parse so it's unit-testable in isolation and the composer's
// send path stays a thin dispatch. `/loop` is matched case-insensitively on
// the command word only. Duration parsing (`"5m"`, `"1h30m"`, seconds) is NOT
// done here — the raw text is forwarded as-is and parsed host-side by the
// same `parseDelayMs` `patch_wake_me`'s `in` already goes through, so there is
// exactly one duration grammar in the whole system.

export interface LoopCommand {
  /** True when the message is a `/loop` command (and NOT a normal chat turn). */
  isLoop: boolean;
  /**
   * `null` when this is the CANCEL form (a bare `/loop`); otherwise the raw
   * interval text as typed (e.g. `"5m"`), unparsed.
   */
  every: string | null;
  /**
   * The message to loop. `null` when cancelling, OR when an interval was
   * given with no message following it — an incomplete arm the caller should
   * reject rather than guess a message for (NO FALLBACK).
   */
  message: string | null;
  /** `--in <duration>`: delay before the first fire (raw, parsed host-side). */
  startIn?: string;
  /** `--at <HH:MM | ISO>`: when the first fire happens (raw; see resolveStartAt). */
  startAt?: string;
}

const NOT_LOOP: LoopCommand = { isLoop: false, every: null, message: null };

/**
 * Parse a composer message. Returns `{ isLoop: true, every: null, message:
 * null }` for a bare `/loop` (cancel), `{ isLoop: true, every, message: null
 * }` for `/loop <interval>` with nothing after it (incomplete — the caller
 * shows a usage error rather than arming with a guessed message), or
 * `{ isLoop: true, every, message }` for a full `/loop <interval> <message>`.
 * Any other message → `isLoop: false`.
 */
export function parseLoopCommand(message: string): LoopCommand {
  const m = /^\/loop(?:\s+(\S+)(?:\s+([\s\S]*))?)?$/i.exec(message.trim());
  if (!m) return NOT_LOOP;
  const every = m[1] ?? null;
  if (every === null) return { isLoop: true, every: null, message: null };
  let rest = (m[2] ?? '').trim();
  const start: { startIn?: string; startAt?: string } = {};
  // Leading `--in <x>` / `--at <x>` flags set when the first fire happens.
  for (;;) {
    const f = /^--(in|at)\s+(\S+)\s*/i.exec(rest);
    if (!f) break;
    if (f[1]!.toLowerCase() === 'in') start.startIn = f[2]!;
    else start.startAt = f[2]!;
    rest = rest.slice(f[0].length);
  }
  return { isLoop: true, every, message: rest.length > 0 ? rest : null, ...start };
}

/**
 * Turn a `--at` value into an ISO timestamp. `HH:MM` means the next time the
 * local clock reads that (today if still ahead, otherwise tomorrow); anything
 * else must parse as a date. Returns null when it is neither — the caller
 * reports a usage error rather than guessing.
 */
export function resolveStartAt(raw: string, now: Date = new Date()): string | null {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (hm) {
    const h = Number(hm[1]);
    const min = Number(hm[2]);
    if (h > 23 || min > 59) return null;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// spec/04-chats-and-folders.md § Model — `/model <name>` slash command. Typing
// `/model <name>` in the composer changes the chat's model the same way the
// picker does, without opening it — matched against the host's catalogue by
// id or label, case-insensitively, and by unique substring where nothing
// matches exactly. Unlike `/goal`/`/remind`/`/loop`, a bare `/model` has no
// sensible "clear" meaning (a chat always has a model), so it's a usage error.
//
// This is a pure parse (`parseModelCommand`) plus a pure catalogue match
// (`matchModel`), so both are unit-testable in isolation and the composer's
// send path stays a thin dispatch.

export interface ModelCommand {
  /** True when the message is a `/model` command (and NOT a normal chat turn). */
  isModel: boolean;
  /** The raw query text, trimmed. `null` for a bare `/model` (a usage error). */
  query: string | null;
}

const NOT_MODEL: ModelCommand = { isModel: false, query: null };

/**
 * Parse a composer message. Returns `{ isModel: true, query }` when the
 * message is a `/model` command — `query` is the trimmed text after the
 * command, or `null` when nothing followed. Any other message → `isModel:
 * false`.
 */
export function parseModelCommand(message: string): ModelCommand {
  const m = /^\/model(?:\s+([\s\S]*))?$/i.exec(message.trim());
  if (!m) return NOT_MODEL;
  const rest = (m[1] ?? '').trim();
  return { isModel: true, query: rest.length > 0 ? rest : null };
}

export type ModelMatch =
  | { status: 'found'; modelId: string }
  | { status: 'not_found' }
  | { status: 'ambiguous'; candidates: string[] };

/**
 * Resolve a typed query against the host's model catalogue. Tries an exact
 * (case-insensitive) id or label match first; failing that, a case-insensitive
 * substring match against either field — unique is a find, more than one is
 * `ambiguous` (naming the candidates' labels), none is `not_found`. Never
 * rounds to a near match (spec/04 § Model: "never rounded to a near match").
 */
export function matchModel(query: string, models: readonly ModelOption[]): ModelMatch {
  const q = query.trim().toLowerCase();
  const exact = models.find((m) => m.id.toLowerCase() === q || m.label.toLowerCase() === q);
  if (exact) return { status: 'found', modelId: exact.id };
  const partial = models.filter(
    (m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q),
  );
  if (partial.length === 1) return { status: 'found', modelId: partial[0]!.id };
  if (partial.length > 1) return { status: 'ambiguous', candidates: partial.map((m) => m.label) };
  return { status: 'not_found' };
}
