import { cutAt } from '../textClean.js';
import type {
  AttachmentRef,
  ChatMessageEvent,
  ChatSender,
  JobSource,
  PanelSource,
} from '@patch/wire';
import { markWebhookText, webhookMarkNote } from '@patch/wire';
import {
  inboundOf,
  inboundSource,
  panelOf,
  triggerLineOf,
  userTurnLine,
  type Inbound,
  type PatchStart,
} from '@patch/wire/rows';
import { hasOpenDecisions, openCardsText } from './decisions.js';
import { ATTACHMENT_BLOCK_HEADER, attachmentLine } from '../chatAttachments.js';
import type { ChatState } from '../chatState.js';
import type { FolderTrust } from '../folderTrust.js';
import { prefixKeepingCommandFirst } from '../leadCommand.js';
import { noteBlock, noteFor, splitLeadingNotes } from '../notes.js';
import { discoverSkills } from '../projectSkills.js';
import { readFileSync } from 'node:fs';
import {
  buildGoalNote,
  buildHiddenNote,
  buildPeriodicReminder,
  buildTodoEditNote,
} from '../todos.js';

/**
 * Folded into a voice hand-off's turn: the request was spoken to the call's fast voice
 * and relayed here, and the answer is read aloud to the person on the call.
 */
export const voiceHandoffReminder = (): string => noteFor('note.voice-handoff');

/**
 * The prompt is built AROUND the typed text: `head` is everything folded in front of it (voice
 * prefix, reminders) and the attachment block goes after it. Kept apart so a queued turn's typed
 * text can be edited in place without losing any of it (spec/04 ## Message queueing § Edit).
 * `head` is null only when a rewrite did not keep the typed text as its suffix; the whole rewrite
 * is then all there is, and the turn cannot be edited.
 */
export class PromptParts {
  private head: string | null;
  private whole = '';

  constructor(
    private readonly message: string,
    voicePrefix: string,
    rewritten: string | undefined,
  ) {
    this.head = voicePrefix;
    if (rewritten === undefined) return;
    if (rewritten.endsWith(voicePrefix + message)) {
      this.head = rewritten.slice(0, rewritten.length - message.length);
    } else {
      this.head = null;
      this.whole = rewritten;
    }
  }

  prepend(block: string): void {
    if (block === '') return;
    if (this.head !== null) this.head = block + this.head;
    else this.whole = block + this.whole;
  }

  render(attachmentBlock: string | undefined): string {
    const text =
      this.head === null ? this.whole : prefixKeepingCommandFirst(this.head, this.message);
    return withAttachments(text, attachmentBlock);
  }
}

/** The text with the attachment block after it, or the block alone when there is no text. */
export function withAttachments(text: string, attachmentBlock: string | undefined): string {
  if (attachmentBlock === undefined) return text;
  return text.length > 0 ? `${text}\n\n${attachmentBlock}` : attachmentBlock;
}

/** The `[Attachments]` block that folds a message's attachment paths in for the agent to read; undefined when it has none. */
export function attachmentBlockOf(
  host: Pick<PromptHost, 'attachmentPath'>,
  chatId: string,
  attachments: AttachmentRef[] | undefined,
): string | undefined {
  if (attachments === undefined || attachments.length === 0) return undefined;
  return `${ATTACHMENT_BLOCK_HEADER}\n${attachments
    .map((att) => attachmentLine(att.kind, host.attachmentPath(chatId, att), att.name))
    .join('\n')}`;
}

export interface PromptInput {
  chatId: string;
  message: string;
  voicePrefix?: string;
  attachments?: AttachmentRef[];
  /** A person sent it: only a person can answer the user's cards. */
  fromUser?: boolean;
}

export interface PromptHost {
  now(): number;
  readonly folderTrust: Pick<FolderTrust, 'isTrusted'>;
  /** The host's own rewrite of the input, when it has one. */
  rewrite(): string | undefined;
  /** A side branch's conclusion owed to this turn (spec/04 § Send back). */
  consumeSendBacks(chatId: string): string;
  /** What the fast voice said on this chat that the agent never saw (spec/07). */
  consumeVoice(chatId: string): string;
  consumeDocumentDiffs(chatId: string): string;
  directCallNote(chatId: string): string | undefined;
  /** The absolute on-disk path of a stored attachment; throws when the file is gone (no fallback). */
  attachmentPath(chatId: string, att: AttachmentRef): string;
}

/** A reminder on a cadence is due every N agent turns or N minutes. */
function cadenceDue(
  every: { unit: 'turns' | 'minutes'; n: number },
  turnsSince: number,
  lastAt: number,
  now: number,
): boolean {
  return every.unit === 'turns' ? turnsSince >= every.n : now - lastAt >= every.n * 60_000;
}

const LEADING_COMMAND = /^\/([A-Za-z0-9][\w:-]*)(?=\s|$)/;

/**
 * A skill run a second time in the same chat is sent again as it is now on
 * disk: the point of re-running one is to pick up its edits. The first run is
 * left to Claude Code's own expansion. In-memory, so the first run after a
 * host restart counts as a first run.
 */
function skillRerunNote(host: PromptHost, state: ChatState, message: string): string | undefined {
  const name = LEADING_COMMAND.exec(message)?.[1];
  if (name === undefined) return undefined;
  if (!state.skillsRun.has(name)) {
    state.skillsRun.add(name);
    return undefined;
  }
  const folder = host.folderTrust.isTrusted(state.folder) ? state.folder : undefined;
  const skill = discoverSkills(folder).find((s) => s.name === name);
  if (skill === undefined) return undefined;
  return skillRerunBlock(name, readFileSync(skill.file, 'utf8'));
}

/** The note that carries a skill's current text when it is run a second time in a chat. */
export function skillRerunBlock(name: string, content: string): string {
  return noteFor('note.skill-rerun', { skill: name, content }, `${name} re-run`);
}

/**
 * The reminders a turn carries, in the order they are folded in. Each is consumed as it is
 * read (one reminder per change), so this runs once per accepted turn.
 */
function reminders(host: PromptHost, state: ChatState, input: PromptInput): string[] {
  const out: string[] = [];
  const now = host.now();
  const rerun = skillRerunNote(host, state, input.message);
  if (rerun !== undefined) out.push(rerun);
  // spec/02 § Task list — the list was edited from outside the chat; the agent's own TodoWrite
  // state cannot be written from out here, so it is told once per edit.
  if (state.todosEditedBy !== null) {
    out.push(buildTodoEditNote(state.todos, state.todosEditedBy));
    state.todosEditedBy = null;
  }
  // spec/04 § Hidden — the user hid or showed this chat since the agent's last turn.
  if (state.hiddenNotice !== null) {
    out.push(buildHiddenNote(state.hiddenNotice));
    state.hiddenNotice = null;
  }
  // spec/04 § Goals — set, replaced or cleared since the last turn.
  if (state.goalNotice !== null) {
    out.push(buildGoalNote(state.goalNotice.goal));
    state.goalNotice = null;
  }
  // spec/04 § Reminders — a standing principle is re-injected so it does not scroll out of attention.
  if (state.reminder !== null && state.reminderEvery !== null) {
    state.reminderTurnsSince += 1;
    if (cadenceDue(state.reminderEvery, state.reminderTurnsSince, state.reminderLastAt, now)) {
      state.reminderTurnsSince = 0;
      state.reminderLastAt = now;
      out.push(buildPeriodicReminder(state.reminder));
    }
  }
  // spec/09 § `patch_decide` — the user may answer a card by typing instead.
  if (input.fromUser === true && hasOpenDecisions(state)) {
    out.push(noteFor('note.open-cards', { cards: openCardsText(state) }));
  }
  out.push(host.consumeSendBacks(input.chatId));
  out.push(host.consumeVoice(input.chatId));
  out.push(host.consumeDocumentDiffs(input.chatId));
  // spec/07 — a hand-off lands in whatever the chat was doing; without this the agent treats it as
  // an interjection and every spoken request fans out into the earlier work. A turn spoken on a
  // direct call is answered aloud by the device, so it is told to answer at spoken length.
  if (input.voicePrefix?.startsWith('[voice hand-off')) {
    out.push(voiceHandoffReminder());
  } else if (input.voicePrefix?.startsWith('[voice')) {
    const callNote = host.directCallNote(input.chatId);
    if (callNote !== undefined) out.push(noteBlock('Direct call', callNote));
  }
  return out;
}

/**
 * What a turn is when the person did not write it (spec/04 § Messages not from the person): another
 * chat's send, what a Pad, a view or an MCP app wrote, or a turn Patch started. Null for the
 * person's own message. Read the same way the
 * transcript draws it, so the agent is told what the person sees.
 */
export function inboundOfTurn(req: {
  chatId: string;
  message: string;
  origin?: 'user' | 'machine' | undefined;
  jobTrigger?: boolean | undefined;
  job?: JobSource | undefined;
  from?: ChatSender | undefined;
  panel?: PanelSource | undefined;
  hookTrigger?: ChatMessageEvent['hookTrigger'];
  goalTrigger?: ChatMessageEvent['goalTrigger'];
  started?: PatchStart | undefined;
}): Inbound | null {
  const machine =
    req.origin === 'machine' ||
    req.jobTrigger === true ||
    req.hookTrigger !== undefined ||
    req.goalTrigger !== undefined;
  if (!machine) return null;
  const content = splitLeadingNotes(req.message).rest;
  if (req.from) return { kind: 'from', ...req.from, message: content };
  const line =
    triggerLineOf(req, content) ??
    userTurnLine({ content, origin: 'machine', jobTrigger: req.jobTrigger });
  return inboundOf(line ? { line, ...(req.panel ? { panel: panelOf(req.panel) } : {}) } : {});
}

/** The label in front of a message the person did not write: where it came from, chip and name. */
function automaticLabel(inbound: Inbound): string {
  const source = inboundSource(inbound);
  return source === null ? 'An automatic message' : `An automatic message (${source})`;
}

/** What a message says in front of itself when it reaches an agent that is already working, so the agent can tell a person from Patch. */
export function whileWorkingNote(inbound: Inbound | null): string {
  return inbound !== null
    ? `${automaticLabel(inbound)} arrived while you were working:\n\n`
    : 'The user sent a message while you were working:\n\n';
}

/** What a message the person did not write says in front of itself when the agent is idle; none for the person's own. */
export function whenIdleNote(inbound: Inbound | null): string | undefined {
  return inbound !== null ? `${automaticLabel(inbound)}:\n\n` : undefined;
}

/**
 * What the agent is told around a turn that is not the person's, built from where it came from: in
 * front of the message (and which of the two depends on whether the agent is working), and after
 * it. A job's autonomy prompt and the webhook request it carries are said here and nowhere else;
 * the record's message holds only what the job wrote.
 */
export function agentFrame(
  inbound: Inbound | null,
  job: JobSource | undefined,
): { whileWorking: string; whenIdle?: string; after?: string } {
  const { mark, event } = job ?? {};
  const said =
    (job?.autonomy === undefined ? '' : `${job.autonomy}\n\n`) +
    (mark === undefined ? '' : `${webhookMarkNote(mark)}\n\n`);
  const idle = whenIdleNote(inbound);
  const json = JSON.stringify(event, null, 2);
  return {
    whileWorking: whileWorkingNote(inbound) + said,
    ...(idle !== undefined ? { whenIdle: idle + said } : {}),
    ...(event !== undefined
      ? {
          // A server from before marks sends the request without one.
          after:
            mark === undefined
              ? `\n\nTrigger event:\n\`\`\`json\n${json}\n\`\`\``
              : `\n\nTrigger event, the webhook request as data:\n${markWebhookText(json, mark)}`,
        }
      : {}),
  };
}

/** The prompt the agent reads: the typed text, the reminders folded in front of it, and the attachments after. */
export function buildPrompt(host: PromptHost, state: ChatState, input: PromptInput): string {
  const parts = new PromptParts(input.message, input.voicePrefix ?? '', host.rewrite());
  for (const reminder of reminders(host, state, input)) parts.prepend(reminder);
  // spec/14 & spec/15 § Composer — fold attachment paths into the turn so the agent reads the files.
  const block = attachmentBlockOf(host, input.chatId, input.attachments);
  return parts.render(block);
}

/**
 * G2-d4: clean a raw user prompt into a one-line preview snippet for the
 * sidebar. Strips dev control-token markers ([[edit]], [[permission]], …),
 * collapses whitespace, and truncates. Returns null if nothing readable
 * remains (e.g. a bare `[[permission]]` marker), so we never overwrite a
 * meaningful label with an empty string.
 */
export function makePreviewSnippet(prompt: string): string | null {
  // Strip the appended `[Attachments]` block first so a pasted image never
  // titles/previews the chat with a raw file path. When the turn was
  // attachment-ONLY (no typed text), label it from the attachment instead of
  // returning null (which would leave the row showing only its folder).
  const attIdx = prompt.indexOf(`${ATTACHMENT_BLOCK_HEADER}\n`);
  const body = attIdx >= 0 ? prompt.slice(0, attIdx) : prompt;
  const cleaned = body
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') {
    if (attIdx < 0) return null;
    // Tolerate a `)` in the display name (e.g. `photo (1).jpg`) so an
    // image-only turn is still labelled from its filename rather than falling
    // through — same fragility fixed in `parseAttachmentBlock`.
    const m = /- (image|file): .+[/\\][^\s/\\]+ \((.*)\)/.exec(prompt.slice(attIdx));
    if (!m) return null;
    /* v8 ignore next -- `m[2]` is the `(.*)` group; a successful match always defines it (possibly as ''), so the `?? ''` fallback is unreachable defensive code. */
    const name = (m[2] ?? '').trim();
    if (m[1] === 'image') return name && name.toLowerCase() !== 'image' ? name : 'Image';
    return name !== '' ? name : 'Attachment';
  }
  const MAX = 120;
  return cleaned.length > MAX ? `${cutAt(cleaned, MAX - 1)}…` : cleaned;
}
