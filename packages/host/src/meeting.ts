// Meeting mode (host side). A chat can listen to a meeting: surfaces upload
// short audio clips, the host transcribes them with the LOCAL Whisper (never a
// paid STT), and about every 30s one cheap model pass folds the new transcript
// into Now / Discussed / Actions. The raw transcript is never posted as chat
// messages; it reaches the chat's model as a note on the user's next
// turn (see `contextFor`).
//
// The analysis loop is a host timer, not a page timer, so it keeps going while
// a window is hidden. NO FALLBACK: a failed transcription or analysis is
// logged and put on `state.error` for the panel to show; it is never swallowed.

import { accountTimeZone } from './accountTime.js';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { ProviderRefusal } from './audio/providerRefusal.js';
import { join } from 'node:path';
import { z } from 'zod';
import { noteBlock, noteLabelOf } from './notes.js';
import {
  MeetingAudioStore,
  addSeq,
  hasSeq,
  laneKey,
  laneOfFile,
  type Lane,
  type Ranges,
} from './meetingAudio.js';
import { prompts } from './promptStore.js';
import { nameFixes } from './meetingVocab.js';
import type { Logger } from 'pino';
import type { MeetingEngine } from '@patch/wire/audio';
import {
  meetingElapsedMs,
  meetingTimeAt,
  meetingSpeakerLabel,
  MEETING_OWNER_EVERYONE,
  formatMeetingClock,
  DEFAULT_MEETING_SETTINGS,
  MeetingSettings,
  applyMeetingNotesOp,
  type MeetingNotesOp,
  type MeetingAction,
  type MeetingAgentNotesEdit,
  MeetingActionKind,
  MeetingCardKind,
  MeetingCardSource,
  MeetingVerdict,
  meetingCardProblem,
  DEFAULT_MEETING_RESEARCH_SECONDS,
  type MeetingNow,
  MeetingState,
  MeetingWriteup,
  type MeetingSummary,
  type MeetingTopic,
  type WireEvent,
} from '@patch/wire';

export const MEETING_ANALYSE_INTERVAL_MS = DEFAULT_MEETING_SETTINGS.analyseSeconds * 1000;
/** Longest provisional "Now" text kept on the state. */
const MAX_LIVE_CHARS = 300;
/** Transcript kept on the state; the oldest lines roll off past this. */
const MAX_TRANSCRIPT_LINES = 4000;
/** Most name corrections kept for the write-up's tooltips. */
const NAME_FIX_LIMIT = 200;
/** Most actions waiting at once; analysis passes add no more past this, so the list stays recognisable. */
const MAX_PENDING_ACTIONS = 5;
/** Cap on transcript fed into one analysis pass or one chat turn. */
const MAX_PROMPT_TRANSCRIPT_CHARS = 12_000;

export const MeetingAnalysis = z
  .object({
    now: z.object({ headline: z.string(), bullets: z.array(z.string()), who: z.string() }),
    topics: z.array(
      z.object({
        id: z.string().nullable().optional(),
        title: z.string(),
        points: z.array(z.string()),
        decided: z.boolean().optional(),
        atSeconds: z.number().optional(),
      }),
    ),
    actions: z.array(
      z
        .object({
          kind: MeetingActionKind,
          owner: z.string().min(1).optional(),
          title: z.string(),
          why: z.string(),
          atSeconds: z.number().optional(),
        })
        .refine((a) => a.kind !== 'other' || a.owner !== undefined, {
          message: 'an action for someone else needs an owner',
        }),
    ),
    /** Names for `Them N` voices, where the transcript makes who they are clear. */
    voices: z.array(z.object({ voice: z.number().int().min(1), name: z.string() })).optional(),
    summary: z
      .object({ headline: z.string(), bullets: z.array(z.string()) })
      .nullable()
      .optional(),
  })
  .strict();
export type MeetingAnalysis = z.infer<typeof MeetingAnalysis>;

/** What the research pass returns; each card is checked by `meetingCardProblem` before it is shown. */
export const MeetingResearchResult = z
  .object({
    cards: z.array(
      z
        .object({
          kind: MeetingCardKind,
          title: z.string().min(1),
          atSeconds: z.number().optional(),
          bullets: z.array(z.string().min(1)),
          verdict: MeetingVerdict.optional(),
          source: MeetingCardSource.optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type MeetingResearchResult = z.infer<typeof MeetingResearchResult>;

export interface ResearchInput {
  chatId: string;
  lines: { clock: string; speaker: string; text: string }[];
  /** Titles of cards already in the feed, so they are not researched again. */
  existing: string[];
  context: { now: string | null };
}

export interface MeetingPrompts {
  now: string;
  notes: string;
  actions: string;
}

/** How many already-analysed lines each pass re-reads as context. */
const EARLIER_CONTEXT_LINES = 40;
/** Names an `other` owner can take that actually mean the user. */
const USER_NAMES = new Set(['you', 'me', 'the user', 'user']);

export interface AnalyseInput {
  chatId: string;
  /** What the panel already shows, so the model updates rather than restarts. */
  previous: { now: MeetingNow | null; topics: MeetingTopic[]; actions: MeetingAction[] };
  newLines: { clock: string; speaker: string; text: string }[];
  /** The lines before `newLines`, already in the notes: context so an owner or commitment is read in the whole conversation. */
  earlierLines: { clock: string; speaker: string; text: string }[];
  /** The meeting has ended: also return `summary`. */
  final: boolean;
  elapsedMs: number;
  /** Tom's own notes so far: they often name who is on the call. */
  myNotes: string;
  /** The account's three editable instruction blocks, read fresh each pass. */
  prompts: MeetingPrompts;
}

export interface WriteupInput {
  chatId: string;
  /** Meeting date, e.g. "20 Oct". */
  date: string;
  durationMinutes: number;
  /** The whole cleaned transcript. */
  lines: { clock: string; speaker: string; text: string }[];
  /** Tom's own notes, verbatim; the write-up keeps his words and marks them `mine`. */
  myNotes: string;
  /** The points the live pass built, for emphasis only; the transcript is the source. */
  points: string[];
  prompts: MeetingPrompts;
}

export interface CorrectInput {
  chatId: string;
  /** Terms the user wants spelt a particular way; each entry may list mishearings after a colon. */
  glossary: string[];
  /** What the notes already say, so names can be judged against the meeting's subject. */
  context: { now: string | null; topics: string[] };
  /** Lines already cleaned, immediately before `lines`, for continuity only. */
  before: string[];
  lines: { speaker: string; text: string }[];
}

/**
 * A clip that could not be transcribed for a reason the panel states as-is
 * (e.g. the speech model is still being set up), not as a failure.
 */
/** The note that gives a chat's agent the meeting panel as it stands, plus transcript it has not seen. */
export function meetingContextNote(
  s: MeetingState,
  fresh: MeetingState['transcript'],
  now: number,
): string {
  const lines: string[] = [
    prompts.render('note.meeting-context', {
      status: s.status,
      elapsed: formatMeetingClock(meetingElapsedMs(s, now)),
    }),
  ];
  if (s.summary)
    lines.push(`Summary: ${s.summary.headline}`, ...s.summary.bullets.map((b) => `- ${b}`));
  else if (s.now) lines.push(`Right now: ${s.now.headline}`, ...s.now.bullets.map((b) => `- ${b}`));
  if (s.topics.length)
    lines.push(
      'Discussed:',
      ...s.topics.map(
        (t) =>
          `- [${t.id}] ${formatMeetingClock(t.at)} ${t.title}${t.decided ? ' (decided)' : ''}: ${t.points.join('; ')}`,
      ),
    );
  if (s.cards?.length)
    lines.push(
      "Research cards already on the user's panel:",
      ...s.cards.map(
        (c) =>
          `- ${c.kind} "${c.title}"${c.verdict ? ` (${c.verdict})` : ''}: ${c.bullets.join('; ')}${c.source ? ` [${c.source.name} ${c.source.url}]` : ''}`,
      ),
    );
  const pending = s.actions.filter((a) => a.status === 'pending' && a.kind === 'mine');
  if (pending.length)
    lines.push("Pending actions on the user's panel:", ...pending.map((a) => `- ${a.title}`));
  if (fresh.length) {
    let tx = fresh
      .map((l) => `[${formatMeetingClock(l.at)} ${meetingSpeakerLabel(l, s.voices)}] ${l.text}`)
      .join('\n');
    if (tx.length > MAX_PROMPT_TRANSCRIPT_CHARS) tx = `…${tx.slice(-MAX_PROMPT_TRANSCRIPT_CHARS)}`;
    lines.push('New transcript since your last turn:', tx);
  }
  return noteBlock(noteLabelOf('note.meeting-context'), lines.join('\n'));
}

/** The service refused this clip itself (a 4xx about the request), not the key, credit or rate: it will refuse it again. */
function clipRefused(err: unknown): boolean {
  if (!(err instanceof ProviderRefusal) || err.status === undefined) return false;
  return err.status >= 400 && err.status < 500 && ![401, 402, 403, 408, 429].includes(err.status);
}

/** The meeting stopped running at `t`. */
function closeStretch(state: MeetingState, t: number): void {
  const last = state.stretches?.[state.stretches.length - 1];
  if (last && last.to === undefined) last.to = Math.max(last.from, t);
}

/** The meeting is running again from `t`. */
function openStretch(state: MeetingState, t: number): void {
  (state.stretches ??= []).push({ from: t });
}

export class MeetingNotice extends Error {
  override readonly name = 'MeetingNotice';
}

export interface MeetingDeps {
  dir: string;
  /** Local Whisper only. */
  transcribe: (wav: Buffer) => Promise<string>;
  /**
   * Speech gate for the `them` (system audio) lane. A clip it rejects is dropped
   * without transcribing: engines invent text from silence and room noise.
   */
  hasSpeech?: (wav: Buffer) => Promise<boolean>;
  /**
   * Local diarisation: transcribes a `them` clip and says which distinct voice
   * spoke each stretch. `session` is stable for the whole meeting so voice
   * numbers stay the same across clips. Omitted: `them` stays one speaker.
   */
  transcribeVoices?: (session: string, wav: Buffer) => Promise<{ text: string; voice: number }[]>;
  /**
   * Like `transcribeVoices`, but resolved per meeting: given the engine this
   * meeting chose (undefined = the account default), the diarising function to
   * use, or undefined for local one-voice transcription. Wins over `transcribeVoices`.
   */
  transcribeVoicesFor?: (
    engine: MeetingEngine | undefined,
  ) => ((session: string, wav: Buffer) => Promise<{ text: string; voice: number }[]>) | undefined;
  /**
   * True once the owner has a voice print. Then every clip (mic included) is
   * diarised and voice 0 is the owner: those lines are 'you' whichever channel
   * they came in on, so in-room speech with no app still reads as the owner.
   */
  hasVoiceprint?: () => boolean;
  analyse: (input: AnalyseInput) => Promise<MeetingAnalysis>;
  /**
   * Cheap pass over new transcript lines that repairs mis-heard names and places
   * before the notes are built. Returns one corrected text per input line.
   * Omitted: transcripts go to analysis as transcribed.
   */
  correct?: (input: CorrectInput) => Promise<string[]>;
  /**
   * The final write-up, written when the meeting ends and on Regenerate.
   * Omitted: no write-up is made and the Summary tab says so.
   */
  writeup?: (input: WriteupInput) => Promise<MeetingWriteup>;
  /** Live research: one model plus web search over new transcript. Omitted: no research. */
  research?: (input: ResearchInput) => Promise<MeetingResearchResult>;
  /** Least seconds between research passes, read fresh so a Settings change applies mid-meeting. */
  researchSeconds?: () => number;
  /** The glossary, read fresh each pass so edits apply mid-meeting. */
  glossary?: () => string[];
  /** The meeting prompts, read fresh each pass so edits apply mid-meeting. */
  prompts: () => MeetingPrompts;
  emit: (event: WireEvent) => void;
  /**
   * Start a new chat linked to the meeting's chat, seeded with `message`, and
   * return its id. It runs through the chat's normal tools and permissions.
   */
  startChat: (parentChatId: string, message: string) => Promise<string>;
  /** Names the meeting's chat after its write-up. Omitted: the chat keeps its name. */
  nameChat?: (chatId: string, title: string) => Promise<void>;
  logger: Logger;
  now?: () => number;
  newId?: () => string;
  intervalMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (h: unknown) => void;
}

interface Runtime {
  state: MeetingState;
  timer: unknown;
  /** Index into `state.transcript` already analysed. */
  analysedUpTo: number;
  /** Index into `state.transcript` already given to the chat's model. */
  deliveredUpTo: number;
  /** Index into `state.transcript` already through the correction pass. */
  correctedUpTo: number;
  /** Index into `state.transcript` already given to research. */
  researchedUpTo: number;
  /** Wall-clock ms the last research pass started; not persisted (a restart may research at once). */
  lastResearchAt: number;
  /** The pass in flight, so only one runs and tests can wait for it. */
  researching: Promise<void> | undefined;
  /** Serialises analysis and write-ups. */
  chain: Promise<void>;
  /**
   * Serialises transcription alone, so a slow analysis pass never holds clips back.
   * One queue per channel: a slow or rate-limited clip on one must not hold the other behind it.
   */
  txChain: Record<'mic' | 'system', Promise<void>>;
  /**
   * Held clips (by file name) whose reading failed, and why: `service` (it could not be reached or is out of credit:
   * read again when it next works) or `clip` (the service refused this clip itself: only Retry reads it again).
   */
  failed: Map<string, 'service' | 'clip'>;
  /** Clips whose words are in the record, per `capture/lane`: written in the same file as the words, so a kill between the two cannot add them twice. */
  read: Record<string, Ranges>;
  /** Clips being read now, by file name: one read at a time per clip. */
  reading: Set<string>;
  /** Clips being written to disk now: a repeat waits for the write and is only receipted. */
  putting: Map<string, Promise<void>>;
  /** Re-reads of failed clips, apart from the live chain so a new clip never waits behind them. */
  backlog: Record<Lane, Promise<void>>;
  backlogOn: Record<Lane, boolean>;
  /** The person's Retry, and the clips taken up when the host starts. */
  retry: Promise<void>;
  /** The clips an End is waiting for (by `capture/lane`), until the host holds them all: only then are the notes finished. */
  endWaits: Record<string, Ranges> | undefined;
  /** The device that holds the clips an End waits for, for the meeting to say so. */
  endDevice: string | undefined;
  /** The write-up is the person's own words: late audio never writes over it (only Regenerate does). */
  writeupMine: boolean;
  /** A pass over late lines is queued or running. */
  finishing: boolean;
}

/** Consecutive segments from one voice read as one line. */
function mergeVoiceRuns(
  segs: { text: string; voice: number }[],
): { text: string; voice: number }[] {
  const out: { text: string; voice: number }[] = [];
  for (const g of segs) {
    const text = g.text.trim();
    if (text === '') continue;
    const last = out[out.length - 1];
    if (last && last.voice === g.voice) last.text += ` ${text}`;
    else out.push({ text, voice: g.voice });
  }
  return out;
}

/** How far apart (ms of meeting time) a mic line and a system line can be and still be one utterance. */
const ECHO_WINDOW_MS = 30_000;
/** Shorter lines are too easily genuine ("yes", "right, thanks"), so they are never treated as echo. */
const ECHO_MIN_WORDS = 4;
const ECHO_MIN_OVERLAP = 0.6;

const echoWords = (t: string): string[] =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter((w) => w !== '');

/** Within one edit: Whisper garbles a word rather than replacing it. */
function nearWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/**
 * True when a system-audio line is the owner's own mic speech coming back through the
 * speakers: most of its words appear in the mic text from the same few seconds.
 */
export function isMicEcho(systemText: string, micTexts: string[]): boolean {
  const words = echoWords(systemText);
  if (words.length < ECHO_MIN_WORDS) return false;
  const pool = micTexts.flatMap(echoWords);
  if (pool.length === 0) return false;
  const hit = words.filter((w) => pool.some((p) => nearWord(w, p))).length;
  return hit / words.length >= ECHO_MIN_OVERLAP;
}

/** The model complaining about its input instead of writing notes. */
/** Below this many transcript characters there is nothing to write up. */
const NEAR_EMPTY_TRANSCRIPT_CHARS = 5;

const META_TEXT = /\bno (new )?transcript\b|nothing (new )?to (process|summari[sz]e)/i;

/** A topic that starts sooner than this after the one before it is a fragment of it. */
const MIN_TOPIC_MS = 3 * 60_000;

/**
 * What Whisper emits for silence and noise: bracketed sound tags, bare
 * punctuation, and its stock sign-offs. None of it is something anyone said.
 */
const TRANSCRIPT_NOISE =
  /^(?:[[(][^\])]*[\])]|[\s.,!?…-]*|(?:you|thank you|thanks|thanks for watching|bye|okay|oh)[\s.!]*)$/i;

const normText = (x: string): string => x.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Folds each unfixed topic that begins within MIN_TOPIC_MS of the unfixed one
 * before it into that one: its title and points become points there, so nothing
 * said is lost, but one subject is no longer listed as a run of one-minute lines.
 * Tom's fixed topics are never merged into or out of.
 */
function consolidateTopics(topics: MeetingTopic[]): void {
  topics.sort((a, b) => a.at - b.at);
  for (let i = 1; i < topics.length; ) {
    const prev = topics[i - 1]!;
    const t = topics[i]!;
    if (prev.fixed || t.fixed || t.at - prev.at >= MIN_TOPIC_MS) {
      i++;
      continue;
    }
    const seen = new Set(prev.points.map(normText));
    for (const point of [t.title, ...t.points]) {
      if (seen.has(normText(point))) continue;
      seen.add(normText(point));
      prev.points.push(point);
    }
    prev.decided = prev.decided || t.decided;
    topics.splice(i, 1);
  }
}

export class MeetingError extends Error {
  override readonly name = 'MeetingError';
}

export class MeetingManager {
  private readonly runtimes = new Map<string, Runtime>();
  /** Actions whose dispatch is in flight, so a second decision cannot run one twice. */
  private readonly deciding = new Set<string>();
  private readonly audio: MeetingAudioStore;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly deps: MeetingDeps) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? (() => Math.random().toString(36).slice(2, 10));
    mkdirSync(deps.dir, { recursive: true });
    this.audio = new MeetingAudioStore(deps.dir, (file, err) =>
      deps.logger.error(
        { file, err: err.message },
        'meeting: a held clip cannot be read; it is left where it is',
      ),
    );
  }

  // ---- reads ----

  get(chatId: string): MeetingState | null {
    return this.load(chatId)?.state ?? null;
  }

  publish(chatId: string): void {
    this.deps.emit({ type: 'meeting.state', chatId, meeting: this.get(chatId) });
  }

  // ---- controls ----

  /** When a control pressed at `at` on a surface whose clock said `sentAt` as it sent happened, on this host's clock. */
  timeOf(e: { at?: number; sentAt?: number }): number | undefined {
    return e.at !== undefined && e.sentAt !== undefined
      ? e.at + (this.now() - e.sentAt)
      : undefined;
  }

  /** `at`: when it was pressed (host clock), for a start that waited in a surface's outbox; otherwise now. */
  start(chatId: string, settings?: MeetingSettings, at?: number): void {
    const existing = this.load(chatId);
    if (existing && existing.state.status !== 'ended') {
      throw new MeetingError(`chat ${chatId} already has a ${existing.state.status} meeting`);
    }
    const t = at ?? this.now();
    const rt: Runtime = {
      state: {
        status: 'live',
        startedAt: t,
        elapsedBaseMs: 0,
        resumedAt: t,
        now: null,
        live: null,
        settings: settings ? MeetingSettings.parse(settings) : { ...DEFAULT_MEETING_SETTINGS },
        summary: null,
        topics: [],
        actions: [],
        cards: [],
        researchOn: true,
        agentEdits: [],
        transcript: [],
        error: null,
        audio: { received: {}, failed: 0 },
        stretches: [{ from: t }],
      },
      timer: undefined,
      analysedUpTo: 0,
      deliveredUpTo: 0,
      correctedUpTo: 0,
      researchedUpTo: 0,
      lastResearchAt: 0,
      researching: undefined,
      chain: Promise.resolve(),
      txChain: { mic: Promise.resolve(), system: Promise.resolve() },
      failed: new Map(),
      read: {},
      reading: new Set(),
      putting: new Map(),
      backlog: { mic: Promise.resolve(), system: Promise.resolve() },
      backlogOn: { mic: false, system: false },
      retry: Promise.resolve(),
      endWaits: undefined,
      endDevice: undefined,
      writeupMine: false,
      finishing: false,
    };
    this.runtimes.set(chatId, rt);
    this.armTimer(chatId, rt);
    this.commit(chatId, rt);
  }

  /** Change how often the notes update; takes effect on the running timer now. */
  tune(chatId: string, settings: MeetingSettings): void {
    const rt = this.load(chatId);
    if (!rt || rt.state.status === 'ended') {
      throw new MeetingError(`chat ${chatId} has no running meeting to tune`);
    }
    // A change of speed carries no engine: the meeting keeps the one it has.
    const engine = settings.engine ?? rt.state.settings?.engine;
    rt.state.settings = MeetingSettings.parse({
      ...settings,
      ...(engine !== undefined ? { engine } : {}),
    });
    if (rt.state.status === 'live') this.armTimer(chatId, rt);
    this.commit(chatId, rt);
  }

  pause(chatId: string, at?: number): void {
    const rt = this.requireStatus(chatId, 'live');
    const t = at ?? this.now();
    rt.state.elapsedBaseMs = meetingElapsedMs(rt.state, t);
    delete rt.state.resumedAt;
    rt.state.status = 'paused';
    closeStretch(rt.state, t);
    this.disarmTimer(rt);
    this.commit(chatId, rt);
  }

  /** Resumes a paused meeting, or reopens one that has ended (its write-up stays until it ends again). */
  resume(chatId: string, at?: number): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if (rt.state.status === 'live') {
      throw new MeetingError(`chat ${chatId}'s meeting is live, not paused or ended`);
    }
    delete rt.state.endedAt;
    rt.endWaits = undefined;
    rt.endDevice = undefined;
    rt.state.status = 'live';
    rt.state.resumedAt = at ?? this.now();
    openStretch(rt.state, rt.state.resumedAt);
    this.armTimer(chatId, rt);
    this.commit(chatId, rt);
  }

  /**
   * Ends the meeting and runs the final pass (which writes the summary). With `held` (the clips the surface still
   * held), the notes wait until the host holds every one of them, however long that takes; the meeting is ended at
   * once. An End sent again for a meeting still waiting replaces the list.
   */
  async end(
    chatId: string,
    o: { held?: Record<string, Ranges>; at?: number; device?: string } = {},
  ): Promise<void> {
    const { held } = o;
    const rt = this.load(chatId);
    if (rt && rt.state.status === 'ended' && held !== undefined) {
      // An End sent again with a list: it replaces the one the notes are waiting on, and is nothing if they are not.
      if (!rt.endWaits) return;
      rt.endWaits = held;
      this.commit(chatId, rt);
      return this.maybeFinish(chatId, rt);
    }
    if (!rt || rt.state.status === 'ended') {
      throw new MeetingError(`chat ${chatId} has no meeting to end`);
    }
    const t = o.at ?? this.now();
    rt.state.elapsedBaseMs = meetingElapsedMs(rt.state, t);
    delete rt.state.resumedAt;
    rt.state.status = 'ended';
    rt.state.endedAt = t;
    closeStretch(rt.state, t);
    this.disarmTimer(rt);
    if (held !== undefined) {
      rt.endWaits = held;
      rt.endDevice = o.device;
    }
    this.commit(chatId, rt);
    if (held !== undefined) return this.maybeFinish(chatId, rt);
    await this.finish(chatId, rt, true);
  }

  /** How many of the clips in `wanted` the host does not hold yet. */
  private missing(rt: Runtime, wanted: Record<string, Ranges>): number {
    let n = 0;
    for (const [key, ranges] of Object.entries(wanted))
      for (const [a, b] of ranges)
        for (let s = a; s <= b; s++) if (!hasSeq(rt.state.audio?.received[key], s)) n++;
    return n;
  }

  /**
   * An ended meeting's notes are finished once every clip its End waited for is held. A clip that comes after the
   * notes are finished is read into the record, and the notes are written over it once the lanes have gone quiet.
   */
  private maybeFinish(chatId: string, rt: Runtime): Promise<void> {
    if (rt.state.status !== 'ended') return Promise.resolve();
    if (rt.endWaits) {
      if (this.missing(rt, rt.endWaits) > 0) return Promise.resolve();
      rt.endWaits = undefined;
      rt.endDevice = undefined;
      return this.finish(chatId, rt, true);
    }
    if (rt.finishing) return Promise.resolve();
    rt.finishing = true;
    return this.finish(chatId, rt, false).finally(() => {
      rt.finishing = false;
    });
  }

  /** Once the clips in flight are read: the final analysis and write-up (`always`), or only if late lines are not in the notes. */
  private async finish(chatId: string, rt: Runtime, always: boolean): Promise<void> {
    await this.settleReads(rt);
    await this.enqueue(rt, async () => {
      if (!always && rt.analysedUpTo >= rt.state.transcript.length) return;
      await this.analyse(chatId, rt, true);
      // A write-up the person has edited is theirs: audio that comes late never writes over it (Regenerate does).
      if (!rt.writeupMine) await this.writeUp(chatId, rt);
    });
  }

  /** Removes an ended meeting and its stored transcript from the chat; waits for any final pass still writing it. */
  async delete(chatId: string): Promise<void> {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting to delete`);
    if (rt.state.status !== 'ended') {
      throw new MeetingError(
        `chat ${chatId}'s meeting is ${rt.state.status}: end it before deleting`,
      );
    }
    await this.settleReads(rt);
    await rt.chain;
    this.runtimes.delete(chatId);
    rmSync(this.file(chatId), { force: true });
    await this.audio.removeAll(chatId);
    this.deps.emit({ type: 'meeting.state', chatId, meeting: null });
  }

  /** Writes the final write-up again from the transcript and My notes as they are now. */
  async regenerateWriteup(chatId: string): Promise<void> {
    const rt = this.requireStatus(chatId, 'ended');
    rt.writeupMine = false;
    await this.enqueue(rt, () => this.writeUp(chatId, rt));
  }

  /** Stores the user's edited write-up. Their wording is theirs: it is marked `mine`. */
  setWriteup(chatId: string, writeup: MeetingWriteup): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    rt.state.writeup = MeetingWriteup.parse(writeup);
    rt.writeupMine = true;
    this.commit(chatId, rt);
  }

  private async writeUp(chatId: string, rt: Runtime): Promise<void> {
    if (!this.deps.writeup) {
      rt.state.writeupError = 'no write-up generator is configured on this host';
      this.commit(chatId, rt);
      return;
    }
    const s = rt.state;
    if (s.transcript.reduce((n, l) => n + l.text.trim().length, 0) < NEAR_EMPTY_TRANSCRIPT_CHARS) {
      s.writeupError = 'no transcript content';
      this.commit(chatId, rt);
      return;
    }
    try {
      const w = await this.deps.writeup({
        chatId,
        date: new Date(s.startedAt).toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'short',
          timeZone: accountTimeZone(),
        }),
        durationMinutes: Math.max(1, Math.round(s.elapsedBaseMs / 60_000)),
        lines: s.transcript.map((l) => ({
          clock: formatMeetingClock(l.at),
          speaker: meetingSpeakerLabel(l, s.voices),
          text: l.text,
        })),
        myNotes: s.myNotes ?? '',
        points: s.topics.map((t) => t.title),
        prompts: this.deps.prompts(),
      });
      const parsed = MeetingWriteup.parse(w);
      s.writeup = parsed;
      s.writeupError = null;
      // The write-up's title names the chat: it is where a title is read.
      if (this.deps.nameChat && parsed.title.trim() !== '')
        await this.deps.nameChat(chatId, parsed.title.trim());
    } catch (err) {
      s.writeupError = `write-up failed: ${(err as Error).message}`;
      this.deps.logger.error({ chatId, err: (err as Error).message }, 'meeting: write-up failed');
    }
    this.commit(chatId, rt);
  }

  // ---- audio ----

  /** Every read of a held or live clip that is in flight or queued. */
  private settleReads(rt: Runtime): Promise<unknown> {
    return Promise.all([
      rt.txChain.mic,
      rt.txChain.system,
      rt.backlog.mic,
      rt.backlog.system,
      rt.retry,
    ]);
  }

  /**
   * One clip of audio. With `clip` (a surface that keeps clips until the host has them) the clip is written to this
   * disk first, with its place in the meeting, and its number is put in `state.audio` — the surface's receipt — before
   * anything is read from it; a repeat of a clip already held, or being written, is only receipted again. Without
   * `clip` the audio is read from memory, nothing is kept, and a meeting that has ended refuses it.
   */
  ingestAudio(
    chatId: string,
    source: Lane,
    wav: Buffer,
    speakerName?: string,
    device?: string,
    clip?: { capture: string; seq: number; capturedAt: number; sentAt: number },
  ): Promise<void> {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if (device !== undefined) rt.state.listeningOn = device;
    if (clip === undefined) {
      // A surface flushes its last clip before sending End; later audio is a bug.
      if (rt.state.status === 'ended') {
        throw new MeetingError(`chat ${chatId}'s meeting has ended`);
      }
      const at = meetingElapsedMs(rt.state, this.now());
      return this.chainRead(rt, source, async () => {
        await this.transcribeInto(chatId, rt, source, wav, speakerName, at);
      });
    }
    return this.keepClip(chatId, rt, source, wav, speakerName, device, clip);
  }

  /** A clip of a meeting that has ended still belongs to it: it was captured before the end. */
  private async keepClip(
    chatId: string,
    rt: Runtime,
    source: Lane,
    wav: Buffer,
    speakerName: string | undefined,
    device: string | undefined,
    clip: { capture: string; seq: number; capturedAt: number; sentAt: number },
  ): Promise<void> {
    const audio = (rt.state.audio ??= { received: {}, failed: 0 });
    const key = laneKey(clip.capture, source);
    const name = MeetingAudioStore.nameOf({ capture: clip.capture, source, seq: clip.seq });
    const writing = rt.putting.get(name);
    if (writing) {
      await writing;
      this.commit(chatId, rt);
      return;
    }
    if (hasSeq(audio.received[key], clip.seq)) {
      this.commit(chatId, rt);
      return;
    }
    // Its place in the meeting is fixed here, once: the surface's clock is read as the difference between what it said
    // as it sent and what this host's says, and that moment is looked up in when the meeting was running.
    const hostCapturedAt = clip.capturedAt + (this.now() - clip.sentAt);
    const put = this.audio.put(chatId, {
      chatId,
      capture: clip.capture,
      source,
      seq: clip.seq,
      capturedAt: clip.capturedAt,
      at: meetingTimeAt(rt.state.stretches ?? [], hostCapturedAt),
      ...(speakerName ? { speakerName } : {}),
      ...(device ? { device } : {}),
      wav,
    });
    rt.putting.set(name, put);
    try {
      await put;
    } finally {
      rt.putting.delete(name);
    }
    audio.received[key] = addSeq(audio.received[key], clip.seq);
    this.commit(chatId, rt);
    const read = this.chainRead(rt, source, async () => {
      await this.readStored(chatId, rt, name, true);
    });
    if (rt.state.status === 'ended') {
      void this.maybeFinish(chatId, rt).catch((err: Error) =>
        this.deps.logger.error(
          { chatId, err: err.message },
          'meeting: notes after late audio failed',
        ),
      );
    }
    return read;
  }

  private chainRead(rt: Runtime, source: Lane, work: () => Promise<void>): Promise<void> {
    const next = rt.txChain[source].then(work);
    rt.txChain[source] = next.catch(() => undefined);
    return next;
  }

  /**
   * Read one held clip from its file, when its turn comes. The file goes once its words are in the record (or it held
   * no speech); a failure leaves it, counted in `state.audio.failed`. After a clip is read, the failed ones of its
   * lane that the service may now take are tried, apart from the live clips.
   */
  private async readStored(
    chatId: string,
    rt: Runtime,
    name: string,
    backlogAfter: boolean,
  ): Promise<'done' | 'service' | 'clip' | 'skipped'> {
    if (rt.reading.has(name)) return 'skipped';
    rt.reading.add(name);
    try {
      const clip = await this.audio.read(chatId, name);
      if (!clip) return 'skipped';
      const key = laneKey(clip.capture, clip.source);
      const recorded = hasSeq(rt.read[key], clip.seq);
      const outcome = recorded
        ? 'done'
        : await this.transcribeInto(
            chatId,
            rt,
            clip.source,
            clip.wav,
            clip.speakerName,
            clip.at,
            () => {
              rt.read[key] = addSeq(rt.read[key], clip.seq);
            },
          );
      if (outcome !== 'done') {
        if (rt.failed.get(name) !== outcome) {
          rt.failed.set(name, outcome);
          this.settleFailed(chatId, rt);
        }
        return outcome;
      }
      await this.audio.remove(chatId, name);
      if (rt.failed.delete(name)) this.settleFailed(chatId, rt);
      if (backlogAfter) void this.readBacklog(chatId, rt, clip.source);
      return 'done';
    } finally {
      rt.reading.delete(name);
    }
  }

  /** Read again the lane's clips that failed because the service could not be reached, until it fails again. Clips it refused are left for Retry. */
  private readBacklog(chatId: string, rt: Runtime, lane: Lane): Promise<void> {
    if (rt.backlogOn[lane]) return rt.backlog[lane];
    const names = [...rt.failed]
      .filter(([n, why]) => why === 'service' && laneOfFile(n) === lane)
      .map(([n]) => n)
      .sort();
    if (names.length === 0) return Promise.resolve();
    rt.backlogOn[lane] = true;
    rt.backlog[lane] = (async () => {
      try {
        for (const n of names) {
          if ((await this.readStored(chatId, rt, n, false)) === 'service') break;
        }
      } catch (err) {
        this.deps.logger.error(
          { chatId, err: (err as Error).message },
          'meeting: backlog read failed',
        );
      } finally {
        rt.backlogOn[lane] = false;
      }
    })();
    return rt.backlog[lane];
  }

  private settleFailed(chatId: string, rt: Runtime): void {
    if (rt.state.audio) rt.state.audio.failed = rt.failed.size;
    this.commit(chatId, rt);
  }

  /** Read the clips held for `chatId` again, one at a time: those that failed (Retry), or every one held (a host that has started). */
  retryAudio(chatId: string, all = false): Promise<void> {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    rt.retry = rt.retry.then(async () => {
      const names = all ? await this.audio.names(chatId) : [...rt.failed.keys()].sort();
      for (const name of names) await this.readStored(chatId, rt, name, false);
    });
    const done = rt.retry;
    rt.retry = done.catch((err: Error) => {
      this.deps.logger.error({ chatId, err: err.message }, 'meeting: retry read failed');
    });
    return done;
  }

  /** At start: take up every clip a meeting still holds from before the host stopped. One meeting that cannot be taken up does not stop the others. */
  async resumeAudio(): Promise<void> {
    for (const chatId of await this.audio.chats()) {
      try {
        await this.audio.sweep(chatId);
        await this.retryAudio(chatId, true);
        const rt = this.load(chatId);
        if (rt) await this.maybeFinish(chatId, rt);
      } catch (err) {
        this.deps.logger.error(
          { chatId, err: (err as Error).message },
          'meeting: could not take up held audio',
        );
      }
    }
  }

  /** Put a transcript line where it was said; a pass that has gone over lines from there on goes over them again. */
  private insertLine(rt: Runtime, line: MeetingState['transcript'][number]): void {
    const lines = rt.state.transcript;
    let at = lines.length;
    while (at > 0 && lines[at - 1]!.at > line.at) at--;
    lines.splice(at, 0, line);
    rt.analysedUpTo = Math.min(rt.analysedUpTo, at);
    rt.deliveredUpTo = Math.min(rt.deliveredUpTo, at);
    rt.correctedUpTo = Math.min(rt.correctedUpTo, at);
    rt.researchedUpTo = Math.min(rt.researchedUpTo, at);
  }

  /** Words from one clip into the record. `service` when it could not be read because the service could not be reached; `clip` when the service refused this clip itself; `done` otherwise, including a clip with no speech. */
  private async transcribeInto(
    chatId: string,
    rt: Runtime,
    source: Lane,
    wav: Buffer,
    speakerName: string | undefined,
    at: number,
    /** Called as the words go into the record, in the same write, so the clip is marked read with them. */
    recorded?: () => void,
  ): Promise<'done' | 'service' | 'clip'> {
    const speaker = source === 'mic' ? 'you' : 'them';
    if (source === 'system' && this.deps.hasSpeech) {
      let speech: boolean;
      try {
        speech = await this.deps.hasSpeech(wav);
      } catch (err) {
        rt.state.error = `speech detection failed: ${(err as Error).message}`;
        this.deps.logger.error(
          { chatId, err: (err as Error).message },
          'meeting: speech detection failed',
        );
        this.commit(chatId, rt);
        return 'service';
      }
      if (!speech) return 'done';
    }
    const voices = this.deps.transcribeVoicesFor
      ? this.deps.transcribeVoicesFor(rt.state.settings?.engine)
      : this.deps.transcribeVoices;
    const printed = !!voices && !!this.deps.hasVoiceprint?.();
    let pieces: { text: string; voice?: number }[];
    try {
      if (voices && (speaker === 'them' || printed)) {
        pieces = mergeVoiceRuns(await voices(`${chatId}:${rt.state.startedAt}`, wav));
      } else {
        pieces = [{ text: (await this.deps.transcribe(wav)).trim() }];
      }
    } catch (err) {
      rt.state.error =
        err instanceof MeetingNotice
          ? err.message
          : `transcription failed: ${(err as Error).message}`;
      this.deps.logger.error(
        { chatId, err: (err as Error).message },
        'meeting: transcription failed',
      );
      this.commit(chatId, rt);
      return clipRefused(err) ? 'clip' : 'service';
    }
    let added = false;
    const recentMic = () =>
      rt.state.transcript
        .filter((l) => l.speaker === 'you' && Math.abs(at - l.at) <= ECHO_WINDOW_MS)
        .map((l) => l.text);
    for (const { text, voice } of pieces) {
      if (text === '' || TRANSCRIPT_NOISE.test(text)) continue;
      // Voice 0 is the owner's print; any other voice is someone else, even on the mic.
      const lineSpeaker = printed && voice !== undefined ? (voice === 0 ? 'you' : 'them') : speaker;
      // The owner's voice returning through system audio is not a second speaker.
      if (lineSpeaker === 'them' && source === 'system' && isMicEcho(text, recentMic())) continue;
      if (lineSpeaker === 'you' && source === 'mic') {
        // The system clip can land first: retract its echo now the mic text is known.
        // Only lines no pass has consumed yet, so the progress markers stay valid.
        const floor = Math.max(
          rt.analysedUpTo,
          rt.deliveredUpTo,
          rt.correctedUpTo,
          rt.researchedUpTo,
        );
        const before = rt.state.transcript.length;
        rt.state.transcript = rt.state.transcript.filter(
          (l, i) =>
            !(
              l.speaker === 'them' &&
              i >= floor &&
              Math.abs(at - l.at) <= ECHO_WINDOW_MS &&
              isMicEcho(l.text, [text])
            ),
        );
        if (rt.state.transcript.length !== before) added = true;
      }
      this.insertLine(rt, {
        at,
        speaker: lineSpeaker,
        ...(voice !== undefined && voice !== 0 ? { voice } : {}),
        ...(lineSpeaker === 'them' && speakerName ? { name: speakerName } : {}),
        text,
      });
      added = true;
    }
    if (!added) return 'done';
    if (rt.state.transcript.length > MAX_TRANSCRIPT_LINES) {
      const drop = rt.state.transcript.length - MAX_TRANSCRIPT_LINES;
      rt.state.transcript.splice(0, drop);
      rt.analysedUpTo = Math.max(0, rt.analysedUpTo - drop);
      rt.deliveredUpTo = Math.max(0, rt.deliveredUpTo - drop);
      rt.correctedUpTo = Math.max(0, rt.correctedUpTo - drop);
      rt.researchedUpTo = Math.max(0, rt.researchedUpTo - drop);
    }
    rt.state.error = null;
    recorded?.();
    this.commit(chatId, rt);
    return 'done';
  }

  /** Show `name` for a `them` voice (e.g. the user recognised Them 2 as Priya). */
  nameVoice(chatId: string, voice: number, name: string): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if (!rt.state.transcript.some((l) => l.voice === voice)) {
      throw new MeetingError(`chat ${chatId}'s meeting has no voice ${voice}`);
    }
    rt.state.voices = { ...rt.state.voices, [String(voice)]: name };
    this.commit(chatId, rt);
  }

  // ---- points ----

  /** A user edit to a point or bullet, or a new point. Marks the point fixed so analysis leaves it. */
  editNotes(chatId: string, edit: MeetingNotesOp): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    try {
      applyMeetingNotesOp(rt.state.topics, edit);
    } catch (err) {
      throw new MeetingError(`cannot edit points in chat ${chatId}: ${(err as Error).message}`);
    }
    this.commit(chatId, rt);
  }

  /** Stores the user's My notes text with the meeting; it is theirs, so analysis never touches it. */
  setMyNotes(chatId: string, text: string): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if ((rt.state.myNotes ?? '') === text) return;
    rt.state.myNotes = text;
    this.commit(chatId, rt);
  }

  // ---- research ----

  /** The "Research as we go" checkbox. Turning it on starts from now, not from the start of the call. */
  setResearch(chatId: string, on: boolean): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if ((rt.state.researchOn ?? false) === on) return;
    rt.state.researchOn = on;
    if (on) rt.researchedUpTo = rt.state.transcript.length;
    this.commit(chatId, rt);
  }

  /** Resolves when the research pass in flight, if any, has landed. Exposed for tests. */
  async settleResearch(chatId: string): Promise<void> {
    await this.load(chatId)?.researching;
  }

  /**
   * After an analysis pass: research the lines nobody has researched yet, at most
   * once per `researchSeconds`, and never two at once. Throttled lines wait for
   * the next pass rather than being dropped.
   */
  private maybeResearch(chatId: string, rt: Runtime): void {
    const research = this.deps.research;
    if (!research || rt.state.researchOn !== true || rt.state.status !== 'live') return;
    if (rt.researching) return;
    const fresh = rt.state.transcript.slice(rt.researchedUpTo);
    if (fresh.length === 0) return;
    const t = this.now();
    const gapMs = (this.deps.researchSeconds?.() ?? DEFAULT_MEETING_RESEARCH_SECONDS) * 1000;
    if (rt.lastResearchAt !== 0 && t - rt.lastResearchAt < gapMs) return;
    rt.lastResearchAt = t;
    const upTo = rt.state.transcript.length;
    const cards = rt.state.cards ?? [];
    const run = research({
      chatId,
      lines: fresh.map((l) => ({
        clock: formatMeetingClock(l.at),
        speaker: meetingSpeakerLabel(l),
        text: l.text,
      })),
      existing: cards.map((c) => c.title),
      context: { now: rt.state.now?.headline ?? null },
    })
      .then((res) => {
        const rejected = this.addCards(chatId, rt, res);
        rt.researchedUpTo = Math.max(rt.researchedUpTo, upTo);
        rt.state.researchError = rejected.length
          ? `research card not shown: ${rejected.join('; ')}`
          : null;
      })
      .catch((err: unknown) => {
        rt.state.researchError = `research failed: ${(err as Error).message}`;
        this.deps.logger.error({ chatId, err: (err as Error).message }, 'meeting: research failed');
      })
      .then(() => {
        rt.researching = undefined;
        this.commit(chatId, rt);
      });
    rt.researching = run;
  }

  /** Dedupes by term and keeps the cards that follow the sourcing rules; returns why each other was refused. */
  private addCards(chatId: string, rt: Runtime, res: MeetingResearchResult): string[] {
    const s = rt.state;
    const cards = (s.cards ??= []);
    const key = (x: string): string =>
      x
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const rejected: string[] = [];
    for (const c of res.cards) {
      const k = key(c.title);
      if (k === '' || cards.some((x) => x.key === k)) continue;
      const problem = meetingCardProblem(c);
      if (problem) {
        rejected.push(`"${c.title}": ${problem}`);
        continue;
      }
      cards.push({
        id: this.newId(),
        kind: c.kind,
        key: k,
        title: c.title,
        at: c.atSeconds !== undefined ? c.atSeconds * 1000 : meetingElapsedMs(s, this.now()),
        bullets: c.bullets,
        ...(c.verdict !== undefined ? { verdict: c.verdict } : {}),
        ...(c.source !== undefined ? { source: c.source } : {}),
      });
    }
    if (rejected.length)
      this.deps.logger.error({ chatId, rejected }, 'meeting: research cards rejected');
    return rejected;
  }

  // ---- agent edits ----

  /**
   * The chat agent changing the notes. The point it touches becomes fixed, so a
   * later analysis pass leaves it alone. Returns the chip label for its reply.
   */
  agentEdit(chatId: string, edit: MeetingAgentNotesEdit): string {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    const s = rt.state;
    const find = (id: string): MeetingTopic => {
      const t = s.topics.find((x) => x.id === id);
      if (!t) throw new MeetingError(`no point ${id} in chat ${chatId}`);
      return t;
    };
    let label: string;
    switch (edit.op) {
      case 'add_point':
        s.topics.push({
          id: this.newId(),
          at: meetingElapsedMs(s, this.now()),
          title: edit.title,
          points: edit.bullets ?? [],
          decided: edit.decided ?? false,
          fixed: true,
        });
        label = 'Added to points';
        break;
      case 'edit_point': {
        const t = find(edit.topicId);
        if (edit.title === undefined && edit.bullets === undefined)
          throw new MeetingError('edit_point needs a title or bullets');
        if (edit.title !== undefined) t.title = edit.title;
        if (edit.bullets !== undefined) t.points = edit.bullets;
        t.fixed = true;
        label = 'Edited a point';
        break;
      }
      case 'add_research': {
        const t = find(edit.topicId);
        const problem = meetingCardProblem({
          kind: 'explained',
          title: t.title,
          bullets: edit.bullets,
          source: edit.source,
        });
        if (problem) throw new MeetingError(`research not added: ${problem}`);
        const tail = edit.source ? ` (${edit.source.name}: ${edit.source.url})` : '';
        const added = edit.bullets.map((b, i) => (i === edit.bullets.length - 1 ? b + tail : b));
        t.points = [...t.points, ...added];
        t.fixed = true;
        label = 'Added research to points';
        break;
      }
      case 'set_summary':
        s.summary = { headline: edit.headline, bullets: edit.bullets };
        label = 'Edited the summary';
        break;
    }
    (s.agentEdits ??= []).push({ id: this.newId(), at: this.now(), label });
    this.commit(chatId, rt);
    return label;
  }

  // ---- actions ----

  /**
   * `do` runs an agent action in a linked chat and `chat` starts one on an
   * action of Tom's; both leave the row pointing at that chat. Someone else's
   * action never starts a chat. `dismiss` drops any row.
   */
  async decide(
    chatId: string,
    actionId: string,
    decision: 'do' | 'chat' | 'dismiss' | 'done' | 'reopen',
  ): Promise<void> {
    const rt = this.load(chatId);
    const action = rt?.state.actions.find((a) => a.id === actionId);
    if (!rt || !action) throw new MeetingError(`no action ${actionId} in chat ${chatId}`);
    if (decision === 'reopen') {
      if (action.status !== 'done') throw new MeetingError(`action ${actionId} is not done`);
      action.status = action.chatId ? 'running' : 'pending';
      delete action.resolvedAt;
      this.commit(chatId, rt);
      return;
    }
    if (action.status === 'dismissed' || action.status === 'done') {
      throw new MeetingError(`action ${actionId} is already ${action.status}`);
    }
    if (decision === 'done') {
      action.status = 'done';
      action.resolvedAt = this.now();
      this.commit(chatId, rt);
      return;
    }
    if (decision === 'dismiss') {
      action.status = 'dismissed';
      action.resolvedAt = this.now();
      this.commit(chatId, rt);
      return;
    }
    const wanted = decision === 'do' ? 'agent' : 'mine';
    if (action.kind !== wanted) {
      throw new MeetingError(
        `action ${actionId} is ${action.kind}'s, so it cannot be "${decision}"`,
      );
    }
    await this.startActionChat(chatId, rt, action);
  }

  /** Reassigns someone else's action to a speaker or `Everyone`. */
  setActionOwner(chatId: string, actionId: string, owner: string): void {
    const rt = this.load(chatId);
    const action = rt?.state.actions.find((a) => a.id === actionId);
    if (!rt || !action) throw new MeetingError(`no action ${actionId} in chat ${chatId}`);
    if (action.kind !== 'other') throw new MeetingError(`action ${actionId} has no owner to set`);
    if (action.owner === owner) return;
    action.owner = owner;
    delete action.absent;
    this.commit(chatId, rt);
  }

  /** Hands an action to Tom (`mine`), the agent (`agent`) or someone else (`other`, with `owner`). */
  assignAction(
    chatId: string,
    actionId: string,
    to: { kind: MeetingAction['kind']; owner?: string | undefined },
  ): void {
    const rt = this.load(chatId);
    const action = rt?.state.actions.find((a) => a.id === actionId);
    if (!rt || !action) throw new MeetingError(`no action ${actionId} in chat ${chatId}`);
    if ((to.kind === 'other') !== (to.owner !== undefined))
      throw new MeetingError('an action for someone else needs an owner, and only then');
    action.kind = to.kind;
    if (to.owner !== undefined) action.owner = to.owner;
    else delete action.owner;
    delete action.absent;
    this.commit(chatId, rt);
  }

  /** Rewrites an action's text. */
  setActionTitle(chatId: string, actionId: string, title: string): void {
    const rt = this.load(chatId);
    const action = rt?.state.actions.find((a) => a.id === actionId);
    if (!rt || !action) throw new MeetingError(`no action ${actionId} in chat ${chatId}`);
    action.title = title;
    this.commit(chatId, rt);
  }

  /** An action Tom wrote himself, at the meeting's time now. */
  addAction(
    chatId: string,
    add: { title: string; kind: MeetingAction['kind']; owner?: string | undefined },
  ): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if ((add.kind === 'other') !== (add.owner !== undefined))
      throw new MeetingError('an action for someone else needs an owner, and only then');
    rt.state.actions.push({
      id: this.newId(),
      kind: add.kind,
      ...(add.owner !== undefined ? { owner: add.owner } : {}),
      title: add.title,
      why: '',
      at: meetingElapsedMs(rt.state, this.now()),
      status: 'pending',
    });
    this.commit(chatId, rt);
  }

  /**
   * The retired "agent does its own actions" switch. Agent actions always wait
   * for Approve now, so only turning it off is accepted (older surfaces still send it).
   */
  setAgentRunsActions(chatId: string, on: boolean): void {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if (on)
      throw new MeetingError('agent actions wait for Approve; they no longer run by themselves');
    delete rt.state.agentRunsActions;
    this.commit(chatId, rt);
  }

  private async startActionChat(chatId: string, rt: Runtime, action: MeetingAction): Promise<void> {
    const key = `${chatId}:${action.id}`;
    if (this.deciding.has(key)) {
      throw new MeetingError(`action ${action.id} is already being started`);
    }
    if (action.status !== 'pending') {
      throw new MeetingError(`action ${action.id} is already ${action.status}`);
    }
    this.deciding.add(key);
    try {
      // Start first: if the chat cannot be made the row must stay pending.
      action.chatId = await this.deps.startChat(chatId, this.seedFor(rt.state, action));
    } finally {
      this.deciding.delete(key);
    }
    action.status = 'running';
    action.resolvedAt = this.now();
    this.commit(chatId, rt);
  }

  /** The first message of an action's chat: the action and enough of the meeting to act on it. */
  private seedFor(s: MeetingState, a: MeetingAction): string {
    const lines = [
      a.kind === 'agent'
        ? `Do this action from a meeting: ${a.title}`
        : `Help me with this action from a meeting: ${a.title}`,
      `Why it came up: ${a.why}`,
      '',
      'Meeting context:',
    ];
    const headline = s.summary?.headline ?? s.now?.headline;
    if (headline) lines.push(`Gist: ${headline}`);
    for (const t of s.topics)
      lines.push(`- ${formatMeetingClock(t.at)} ${t.title}: ${t.points.join('; ')}`);
    if (s.myNotes?.trim()) lines.push('My notes:', s.myNotes.trim());
    return lines.join('\n');
  }

  // ---- chat context ----

  /**
   * A note for the chat's next turn: the panel as it stands plus
   * transcript the model has not been given yet. Undefined when there is no
   * meeting or nothing new. Calling it marks the transcript as delivered.
   */
  contextFor(chatId: string): string | undefined {
    const rt = this.load(chatId);
    if (!rt) return undefined;
    const fresh = rt.state.transcript.slice(rt.deliveredUpTo);
    if (fresh.length === 0 && rt.state.status === 'ended') return undefined;
    rt.deliveredUpTo = rt.state.transcript.length;
    return meetingContextNote(rt.state, fresh, this.now());
  }

  /** Stop timers (host shutdown). Meetings stay on disk. */
  dispose(): void {
    for (const rt of this.runtimes.values()) {
      this.disarmTimer(rt);
    }
  }

  // ---- internals ----

  /** One analysis pass if there is anything new. Exposed for tests. */
  async tick(chatId: string): Promise<void> {
    const rt = this.load(chatId);
    if (!rt || rt.state.status !== 'live') return;
    await this.enqueue(rt, () => this.analyse(chatId, rt, false));
    // Also when there was nothing new to analyse: lines held back by the throttle are still waiting.
    this.maybeResearch(chatId, rt);
  }

  /** Repairs mis-heard names in the lines not yet analysed. A failure throws: the pass is retried. */
  private async correctLines(chatId: string, rt: Runtime): Promise<void> {
    if (!this.deps.correct) return;
    const from = Math.max(rt.analysedUpTo, rt.correctedUpTo);
    const upTo = rt.state.transcript.length;
    const lines = rt.state.transcript.slice(from, upTo);
    if (lines.length === 0) return;
    const out = await this.deps.correct({
      chatId,
      glossary: this.deps.glossary?.() ?? [],
      context: {
        now: rt.state.now?.headline ?? null,
        topics: rt.state.topics.map((t) => t.title),
      },
      before: rt.state.transcript.slice(Math.max(0, from - 5), from).map((l) => l.text),
      lines: lines.map((l) => ({ speaker: meetingSpeakerLabel(l, rt.state.voices), text: l.text })),
    });
    if (out.length !== lines.length)
      throw new MeetingError(`correction returned ${out.length} lines for ${lines.length}`);
    lines.forEach((l, i) => {
      const fixed = out[i] as string;
      const found = nameFixes(l.text, fixed);
      if (found.length > 0) {
        const have = rt.state.nameFixes ?? [];
        for (const f of found)
          if (!have.some((x) => x.from === f.from && x.to === f.to)) have.push(f);
        rt.state.nameFixes = have.slice(-NAME_FIX_LIMIT);
      }
      l.text = fixed;
    });
    rt.correctedUpTo = upTo;
  }

  private async analyse(chatId: string, rt: Runtime, final: boolean): Promise<void> {
    if (
      rt.state.transcript.length - rt.analysedUpTo === 0 &&
      !(final && rt.state.summary === null && rt.state.transcript.length > 0)
    ) {
      return;
    }
    const upTo = rt.state.transcript.length;
    try {
      await this.correctLines(chatId, rt);
      const newLines = rt.state.transcript.slice(rt.analysedUpTo, upTo);
      const earlierLines = rt.state.transcript.slice(
        Math.max(0, rt.analysedUpTo - EARLIER_CONTEXT_LINES),
        rt.analysedUpTo,
      );
      const toInput = (l: (typeof newLines)[number]) => ({
        clock: formatMeetingClock(l.at),
        speaker: meetingSpeakerLabel(l, rt.state.voices),
        text: l.text,
      });
      const raw = await this.deps.analyse({
        chatId,
        previous: { now: rt.state.now, topics: rt.state.topics, actions: rt.state.actions },
        newLines: newLines.map(toInput),
        earlierLines: earlierLines.map(toInput),
        final,
        elapsedMs: meetingElapsedMs(rt.state, this.now()),
        myNotes: rt.state.myNotes ?? '',
        prompts: this.deps.prompts(),
      });
      const a = MeetingAnalysis.parse(raw);
      this.merge(rt, a, final, newLines[0]?.at);
      rt.analysedUpTo = upTo;
      rt.state.error = null;
    } catch (err) {
      rt.state.error = `analysis failed: ${(err as Error).message}`;
      this.deps.logger.error({ chatId, err: (err as Error).message }, 'meeting: analysis failed');
    }
    this.commit(chatId, rt);
  }

  private merge(rt: Runtime, a: MeetingAnalysis, final: boolean, batchStart?: number): void {
    const s = rt.state;
    const elapsed = meetingElapsedMs(s, this.now());
    // A topic arose in the lines this pass was given, so its start lies between
    // the first of them and now. The model misreads clocks (a 27:15 point in a
    // 17:xx meeting), so an `atSeconds` outside that window is pulled into it.
    const startOf = (atSeconds: number | undefined): number => {
      if (atSeconds === undefined) return elapsed;
      const lo = Math.min(batchStart ?? 0, elapsed);
      return Math.min(Math.max(atSeconds * 1000, lo), elapsed);
    };
    if (!final && META_TEXT.test(`${a.now.headline} ${a.now.bullets.join(' ')}`))
      throw new MeetingError(`analysis returned model commentary: ${a.now.headline}`);
    s.now = final ? s.now : a.now;
    for (const t of a.topics) {
      const existing = t.id ? s.topics.find((x) => x.id === t.id) : undefined;
      const at = startOf(t.atSeconds);
      // Tom's own words are fixed input: a later pass never rewrites them.
      if (existing?.fixed) continue;
      if (existing) {
        existing.title = t.title;
        existing.points = t.points;
        existing.decided = t.decided ?? existing.decided;
      } else {
        s.topics.push({
          id: this.newId(),
          at,
          title: t.title,
          points: t.points,
          decided: t.decided ?? false,
        });
      }
    }
    // Points read oldest first however the model or an edit left them.
    consolidateTopics(s.topics);
    for (const v of a.voices ?? []) {
      const name = v.name.trim();
      if (name === '' || s.voices?.[String(v.voice)] !== undefined) continue;
      if (!s.transcript.some((l) => l.voice === v.voice)) continue;
      s.voices = { ...s.voices, [String(v.voice)]: name };
    }
    const norm = (x: string): string => x.toLowerCase().replace(/\s+/g, ' ').trim();
    const present = new Set(
      [
        ...s.transcript.map((l) => meetingSpeakerLabel(l, s.voices)),
        ...Object.values(s.voices ?? {}),
      ].map(norm),
    );
    for (const act of a.actions) {
      if (s.actions.some((x) => norm(x.title) === norm(act.title))) continue;
      if (s.actions.filter((x) => x.status === 'pending').length >= MAX_PENDING_ACTIONS) break;
      // The model's owner is only a claim: Tom's own name means the action is Tom's,
      // and a name nobody spoke under means someone who was not in the meeting.
      const owner = act.owner?.trim();
      const toUser = act.kind === 'other' && owner !== undefined && USER_NAMES.has(norm(owner));
      const kind = toUser ? 'mine' : act.kind;
      const absent =
        kind === 'other' &&
        owner !== undefined &&
        norm(owner) !== norm(MEETING_OWNER_EVERYONE) &&
        !present.has(norm(owner));
      s.actions.push({
        id: this.newId(),
        kind,
        ...(kind === 'other' && owner !== undefined ? { owner } : {}),
        ...(absent ? { absent: true } : {}),
        title: act.title,
        why: act.why,
        at: act.atSeconds !== undefined ? act.atSeconds * 1000 : meetingElapsedMs(s, this.now()),
        status: 'pending',
      });
    }
    if (final) {
      if (!a.summary) throw new MeetingError('final analysis returned no summary');
      if (META_TEXT.test(`${a.summary.headline} ${a.summary.bullets.join(' ')}`)) {
        // Nothing new to add since the last pass is a normal ending: the
        // summary is what the meeting already found, not an error.
        s.summary = {
          headline: s.now?.headline ?? s.topics[0]?.title ?? 'Meeting ended',
          bullets: s.topics.map((t) => t.title),
        };
        return;
      }
      s.summary = a.summary as MeetingSummary;
    }
  }

  private enqueue(rt: Runtime, job: () => Promise<void>): Promise<void> {
    const next = rt.chain.then(job);
    rt.chain = next.catch(() => undefined);
    return next;
  }

  private requireStatus(chatId: string, status: MeetingState['status']): Runtime {
    const rt = this.load(chatId);
    if (!rt) throw new MeetingError(`chat ${chatId} has no meeting`);
    if (rt.state.status !== status) {
      throw new MeetingError(`chat ${chatId}'s meeting is ${rt.state.status}, not ${status}`);
    }
    return rt;
  }

  private armTimer(chatId: string, rt: Runtime): void {
    this.disarmTimer(rt);
    const set = this.deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    rt.timer = set(() => {
      void this.tick(chatId).catch((err: unknown) =>
        this.deps.logger.error({ chatId, err: (err as Error).message }, 'meeting: tick crashed'),
      );
    }, this.intervalMs(rt));
  }

  /** A test-injected interval wins; otherwise the meeting's own setting. */
  private intervalMs(rt: Runtime): number {
    if (this.deps.intervalMs !== undefined) return this.deps.intervalMs;
    const secs = rt.state.settings?.analyseSeconds;
    return secs !== undefined ? secs * 1000 : MEETING_ANALYSE_INTERVAL_MS;
  }

  private disarmTimer(rt: Runtime): void {
    if (rt.timer === undefined) return;
    (this.deps.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(rt.timer);
    rt.timer = undefined;
  }

  private file(chatId: string): string {
    return join(this.deps.dir, `${chatId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  }

  private load(chatId: string): Runtime | undefined {
    const hit = this.runtimes.get(chatId);
    if (hit) return hit;
    let raw: string;
    try {
      raw = readFileSync(this.file(chatId), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    // A corrupt meeting file is loud: it is the only copy of the transcript.
    const parsed = JSON.parse(raw) as {
      state: unknown;
      analysedUpTo: number;
      deliveredUpTo: number;
      researchedUpTo?: number;
      readClips?: Record<string, Ranges>;
      endWaits?: Record<string, Ranges>;
      endDevice?: string;
      writeupMine?: boolean;
    };
    const state = MeetingState.parse(parsed.state);
    const rt: Runtime = {
      state,
      timer: undefined,
      analysedUpTo: parsed.analysedUpTo,
      deliveredUpTo: parsed.deliveredUpTo,
      correctedUpTo: parsed.analysedUpTo,
      researchedUpTo: parsed.researchedUpTo ?? parsed.analysedUpTo,
      lastResearchAt: 0,
      researching: undefined,
      chain: Promise.resolve(),
      txChain: { mic: Promise.resolve(), system: Promise.resolve() },
      failed: new Map(),
      read: {},
      reading: new Set(),
      putting: new Map(),
      backlog: { mic: Promise.resolve(), system: Promise.resolve() },
      backlogOn: { mic: false, system: false },
      retry: Promise.resolve(),
      endWaits: undefined,
      endDevice: undefined,
      writeupMine: false,
      finishing: false,
    };
    rt.read = parsed.readClips ?? {};
    rt.endWaits = parsed.endWaits;
    rt.endDevice = parsed.endDevice;
    rt.writeupMine = parsed.writeupMine ?? false;
    // This host keeps clips: it says so on every meeting it holds.
    rt.state.audio ??= { received: {}, failed: 0 };
    rt.state.audio.failed = 0;
    // A meeting from before stretches were kept: one stretch, as long as it has run.
    if (!rt.state.stretches) {
      const t = this.now();
      const { status, elapsedBaseMs: ran } = rt.state;
      rt.state.stretches =
        status === 'live'
          ? [{ from: (rt.state.resumedAt ?? t) - ran }]
          : status === 'ended'
            ? [{ from: (rt.state.endedAt ?? t) - ran, to: rt.state.endedAt ?? t }]
            : [{ from: t - ran, to: t }];
    }
    this.runtimes.set(chatId, rt);
    // A host restart finds the meeting `live` with no audio coming: park it as
    // paused rather than pretending it is still listening.
    if (rt.state.status === 'live') {
      const t = this.now();
      rt.state.elapsedBaseMs = meetingElapsedMs(rt.state, t);
      delete rt.state.resumedAt;
      rt.state.status = 'paused';
      closeStretch(rt.state, t);
    }
    return rt;
  }

  private commit(chatId: string, rt: Runtime): void {
    // The provisional Now: whatever has been said that the notes do not cover yet.
    const unanalysed = rt.state.transcript.slice(rt.analysedUpTo);
    const text = unanalysed.map((l) => l.text).join(' ');
    rt.state.live = rt.state.status === 'ended' || text === '' ? null : text.slice(-MAX_LIVE_CHARS);
    // What the notes are still waiting for is on the state, for every surface that shows the meeting.
    if (rt.state.audio) {
      const clips = rt.endWaits ? this.missing(rt, rt.endWaits) : 0;
      if (clips > 0) {
        rt.state.audio.waiting = { clips, ...(rt.endDevice ? { device: rt.endDevice } : {}) };
      } else delete rt.state.audio.waiting;
    }
    const f = this.file(chatId);
    const tmp = `${f}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({
        state: rt.state,
        analysedUpTo: rt.analysedUpTo,
        deliveredUpTo: rt.deliveredUpTo,
        researchedUpTo: rt.researchedUpTo,
        readClips: rt.read,
        ...(rt.endWaits ? { endWaits: rt.endWaits } : {}),
        ...(rt.endDevice ? { endDevice: rt.endDevice } : {}),
        ...(rt.writeupMine ? { writeupMine: true } : {}),
      }),
    );
    renameSync(tmp, f);
    this.deps.emit({ type: 'meeting.state', chatId, meeting: structuredClone(rt.state) });
  }
}
