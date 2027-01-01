// A spoken yes or no to a permission request (spec/07 § Permission prompts
// during voice), the same on every engine.
//
// A yes runs a tool, so it counts only as the answer to a question the user was
// asked: the call says the request aloud, and the next thing the user says, if
// it is nothing but a yes, approves that request and no other. Anything else
// said, by the user or by the voice, puts the question behind them, and the call
// asks again. Words the engine cannot say are finished are never a yes, since more
// may follow them. A no needs none of that: refusing runs nothing.

import { DEFAULT_ADDRESS_WORD } from '@patch/wire/audio';
import {
  labelText,
  markCode,
  requestView,
  TOOL_SAYS,
  type ChatPermissionRequestEvent,
} from '@patch/wire';
import type { SpeakerGate } from './deviceVoice.js';

/** An approval the chat is waiting on, as the call says it. */
export interface WaitingApproval {
  requestId: string;
  /** What the agent wants to do, as a voice agent is told it. */
  request: string;
  /** The request as a call with no voice agent says it, before how to answer it. */
  question: string;
  /** `question` says all the tool was given. */
  whole: boolean;
  /** `request` leaves out nothing that bears on what would be done. */
  agentToldAll: boolean;
}

/** The chat's approvals, as a call reads and answers them. */
export interface ChatApprovals {
  /** The approvals the chat waits on, oldest first. */
  waitingApprovals(chatId: string): WaitingApproval[];
  answerApproval(requestId: string, approve: boolean): void;
}

/** How often one call says the same request before leaving it to its card. */
const MAX_ASKS = 3;

/** A yes said over the last of the question ("...yes or no?") is still an answer to it. */
const EARLY_ANSWER_MS = 1_000;

/** The longest part of a request read out; the card shows the rest. */
const MAX_DETAIL_CHARS = 200;

/** The most of a whole request a question reads out. */
const MAX_QUESTION_CHARS = 400;

/** The longest utterance that is only an answer. */
const MAX_ANSWER_WORDS = 5;

const YES = /^(?:yes|yeah|yep|yup|sure|approved?|ok|okay|allow|go ahead|do it)$/;
/** Words that may stand beside a yes without making it more than one. */
const BESIDE_YES = /^(?:it|that|please|thanks|thank you|um|uh|oh)$/;
const REFUSAL = /\b(?:no|nope|nah|deny|denied|never|not|don'?t|cancel|stop|reject)\b|n't\b/;
/** A refusal made only of these is nothing but one; any other word is something more to pass on. */
const REFUSAL_WORDS = new Set(
  (
    "no nope nah deny denied never not don't dont do cancel stop reject it that this " +
    'allow approve go ahead please thanks thank you okay ok yes sure um uh oh'
  ).split(' '),
);

/** What an utterance says to a waiting request. */
export interface SpokenAnswer {
  approve: boolean;
  /** The utterance is the answer and nothing more, so there is nothing to pass on. */
  whole: boolean;
}

/**
 * Read an utterance as an answer. A refusal is heard anywhere in it, because a
 * refusal missed runs a tool and one misheard only asks again. A yes is the whole
 * utterance or it is not one: "okay, and also..." is the user talking.
 */
export function parseSpokenAnswer(
  text: string,
  addressWord: string = DEFAULT_ADDRESS_WORD,
): SpokenAnswer | null {
  const plain = text.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const words = withoutAddress(plain.match(/[\p{L}\p{N}']+/gu) ?? [], addressWord);
  const said = words.join(' ');
  if (REFUSAL.test(said)) {
    return {
      approve: false,
      whole: words.length <= MAX_ANSWER_WORDS && words.every((w) => REFUSAL_WORDS.has(w)),
    };
  }
  if (plain.includes('?') || words.length > MAX_ANSWER_WORDS) return null;
  const parts: string[] = said.match(/go ahead|do it|thank you|\S+/g) ?? [];
  const onlyYes = parts.every((p) => YES.test(p) || BESIDE_YES.test(p));
  return onlyYes && parts.some((p) => YES.test(p)) ? { approve: true, whole: true } : null;
}

/** The words after "patch," or "hey patch,", which address the call and answer nothing. */
function withoutAddress(words: string[], addressWord: string): string[] {
  const address: string[] = addressWord.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  if (address.length === 0) return words;
  const opensAt = (at: number): boolean => address.every((w, i) => words[at + i] === w);
  if (opensAt(0)) return words.slice(address.length);
  if (/^(?:hey|hi|hello|ok|okay|yo)$/.test(words[0] ?? '') && opensAt(1)) {
    return words.slice(1 + address.length);
  }
  return words;
}

const onOneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

function readable(text: string): string {
  const line = onOneLine(text);
  return line.length <= MAX_DETAIL_CHARS
    ? line
    : `${line.slice(0, MAX_DETAIL_CHARS)}, and more that is on the chat's card`;
}

/** What the app or the tool says about a request, as its card says it: never the agent's own words, which the card leaves out. */
function saidAbout(request: ChatPermissionRequestEvent['request']): string {
  const { about, details } = requestView(request);
  const tool = details.find((d) => !d.given && d.label === TOOL_SAYS);
  return about !== undefined ? about : tool !== undefined ? `${tool.label}: ${tool.value}` : '';
}

/** A waiting request as a voice agent is told of it when a call starts, in its card's words. */
export function waitingQuestion(request: ChatPermissionRequestEvent['request']): string {
  const { tool, about, details } = requestView(request);
  const says = [
    ...(about === undefined ? [] : [readable(about)]),
    ...details
      .filter((d) => d.kind !== 'diff')
      .map((d) => (d.label === '' ? readable(d.value) : `${labelText(d)}: ${readable(d.value)}`)),
  ];
  return [`May it run ${tool}?`, says.join('. ')].filter((part) => part !== '').join(' ');
}

const isNumber = (v: unknown): boolean => typeof v === 'number';

/**
 * What a voice agent is not told, and need not be: it changes neither what is done nor to what. With anything else
 * left out, a yes to the agent cannot count.
 */
const NEED_NOT_BE_TOLD: Record<
  string,
  Record<string, (value: unknown, folder: string | undefined) => boolean>
> = {
  Bash: {
    timeout: isNumber,
    run_in_background: (v) => v === false,
    description: (v) => typeof v === 'string',
    cwd: (v, folder) => folder !== undefined && v === folder,
  },
  Read: { offset: isNumber, limit: isNumber },
};

/**
 * A request in words to read out: the tool, what it would act on as the tool was
 * given it, then the description, which is only the agent's word for it.
 * `folder`: the chat's own.
 */
export function approvalInWords(ev: ChatPermissionRequestEvent, folder?: string): WaitingApproval {
  const { tool, args, description } = ev.request;
  const about = saidAbout(ev.request);
  const given = args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const named = ['command', 'file_path', 'notebook_path', 'path', 'url'].find((k) => {
    const value = given[k];
    return typeof value === 'string' && value.trim() !== '';
  });
  const target = named === undefined ? undefined : (given[named] as string);
  const parts = [target, about].filter((p): p is string => p !== undefined && p !== '');
  const needTelling = Object.entries(given).filter(
    ([name, value]) =>
      value !== undefined &&
      name !== named &&
      !(name === 'title' && value === description) &&
      !NEED_NOT_BE_TOLD[tool]?.[name]?.(value, folder),
  );
  return {
    requestId: ev.requestId,
    request: [
      `use ${tool}`,
      ...(target === undefined ? [] : [readable(target)]),
      ...(about !== '' ? [readable(about)] : []),
    ].join('. '),
    ...spokenQuestion(ev.request),
    agentToldAll:
      needTelling.length === 0 &&
      (args === null || args === undefined || typeof args === 'object') &&
      [tool, ...parts].every((p) => markCode(p) === p && onOneLine(p).length <= MAX_DETAIL_CHARS),
  };
}

/** A waiting request as it is to be said now. `onCard`: a spoken yes cannot count, so it is answered on its card. */
export type SpokenRequest = WaitingApproval & { onCard: boolean };

/** How `requestView` marks a character that does not show. */
const MARKED = /‹U\+[0-9A-F]+›/g;

/** What the tool was given, as its card says it. A character that does not show can only be said to be there. */
function spokenQuestion(
  request: ChatPermissionRequestEvent['request'],
): Pick<WaitingApproval, 'question' | 'whole'> {
  const { tool, about, details } = requestView(request);
  const texts = details.filter((d) => d.kind !== 'diff');
  const written = [
    ...(about === undefined ? [] : [about]),
    ...texts.map((d) =>
      d.kind === 'command' ? d.value : `${d.given ? 'argument ' : ''}${d.label}: ${d.value}`,
    ),
  ];
  const aloud = (text: string): string => onOneLine(text.replace(MARKED, ' hidden character '));
  const parts = written.map(aloud);
  let room = MAX_QUESTION_CHARS;
  const said = parts.map((part) => {
    const words = part.slice(0, Math.min(room, MAX_DETAIL_CHARS));
    room -= words.length;
    return words;
  });
  return {
    question: [
      `Your agent wants to use ${aloud(tool)}`,
      ...said.filter((words) => words !== ''),
    ].join('. '),
    whole:
      texts.length === details.length &&
      [tool, ...written].every((text) => text.search(MARKED) === -1) &&
      said.every((words, i) => words === parts[i]),
  };
}

/** The question as a session with no voice agent says it. */
export function approvalQuestion({ question, whole, onCard }: SpokenRequest): string {
  return [
    question,
    ...(whole ? [] : ['There is more to it']),
    onCard ? 'You can allow it on its card in the chat.' : 'Yes or no?',
  ].join('. ');
}

/** Which request one call has asked the user about, and what their next words do to it. */
export class SpokenApproval {
  /** The request the call is saying, or has said with nothing said since. */
  private asked: { requestId: string; heard: boolean } | undefined;
  private readonly asks = new Map<string, number>();
  /** The user's last words came finished, so a yes from them could count. */
  private wordsFinish = true;
  /** Clips playing into the call, or waiting to. */
  private clips = 0;

  constructor(
    private readonly d: {
      approvals: ChatApprovals;
      /** The chat the call is on. */
      chatId: () => string;
      /** Only the owner is asked, and only the owner's words answer. */
      gate: Pick<SpeakerGate, 'role' | 'acting'>;
      log: (event: string, fields: Record<string, unknown>) => void;
      addressWord?: string | undefined;
      /** The requests are put by a voice agent, from `request`, and not by `question`. */
      voiceAgent?: true;
    },
  ) {}

  /**
   * The request to say now, taken as being said; null when one is already asked or none
   * is left to ask, or a clip is playing. One to be answered on its card is said once.
   */
  ask(): SpokenRequest | null {
    if (this.d.gate.role !== 'owner' || this.clips > 0) return null;
    const waiting = this.waiting();
    if (waiting.some((w) => w.requestId === this.asked?.requestId)) return null;
    this.asked = undefined;
    const next = waiting.find((w) => (this.asks.get(w.requestId) ?? 0) < MAX_ASKS);
    if (!next) return null;
    const toldAll = this.d.voiceAgent ? next.agentToldAll : next.whole;
    const onCard = !this.wordsFinish || !toldAll;
    if (!onCard) this.asked = { requestId: next.requestId, heard: false };
    this.asks.set(next.requestId, onCard ? MAX_ASKS : (this.asks.get(next.requestId) ?? 0) + 1);
    return { ...next, onCard };
  }

  /** The user has been asked and has not answered. */
  get open(): boolean {
    return this.asked?.heard === true;
  }

  /** The voice finished saying something: the question, or something after it. */
  replyEnded(): void {
    if (!this.asked) return;
    if (this.asked.heard) this.asked = undefined;
    else this.asked.heard = true;
  }

  /** The user spoke over the voice. `finished`: over a reply already made in full, `leftMs` before its end. */
  replyCut(cut: { finished: boolean; leftMs: number }): void {
    if (this.asked?.heard && cut.finished && cut.leftMs <= EARLY_ANSWER_MS) return;
    this.drop();
  }

  /** The question is behind them, whatever they say next. */
  drop(): void {
    this.asked = undefined;
  }

  /** Plays a clip an agent chose. The microphone may hear a yes in it, so no question is open until it is over. */
  async whileClipPlays<T>(play: () => Promise<T>): Promise<T> {
    this.drop();
    this.clips++;
    try {
      return await play();
    } finally {
      this.clips--;
    }
  }

  /**
   * The user's words. `finished`: the engine knows no more of them follow. `leftMs`: how
   * much of what the voice said is still to be heard. True when they were an answer and
   * nothing more: they are used up, and go nowhere else.
   */
  answer(words: string, heard: { finished: boolean; leftMs: number }): boolean {
    this.wordsFinish = heard.finished;
    if (this.d.gate.acting !== 'owner') return false;
    const asked = this.asked;
    this.drop();
    const waiting = this.waiting();
    const newest = waiting.at(-1);
    if (newest === undefined) return false;
    const said = parseSpokenAnswer(words, this.d.addressWord);
    if (said === null) return false;
    const about = waiting.find((w) => w.requestId === asked?.requestId);
    if (!said.approve) {
      this.respond((about ?? newest).requestId, false);
      return said.whole && heard.finished;
    }
    if (!heard.finished || !about || !asked?.heard || heard.leftMs > EARLY_ANSWER_MS) return false;
    this.respond(about.requestId, true);
    return true;
  }

  private waiting(): WaitingApproval[] {
    return this.d.approvals.waitingApprovals(this.d.chatId());
  }

  private respond(requestId: string, approve: boolean): void {
    this.d.log('spoken permission answer', { chatId: this.d.chatId(), requestId, approve });
    this.d.approvals.answerApproval(requestId, approve);
  }
}
