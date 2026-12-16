// What a chat page says about its chat, as one ordered list both the web chips and the phone's
// status strip draw. Each surface only decides how an entry looks and what a tap does.

import type {
  ArtifactTabRef,
  ChatStatus,
  ChatStatusInfo,
  PendingWake,
  RunningItem,
} from './events.js';
import { GOAL_PHASE_LABEL, goalPosition, goalTitle, type GoalSetView } from './goals.js';
import { count } from './plural.js';
import { creditPause } from './turn-states.js';
import { formatWakeAt } from './snooze-format.js';

export interface ArtifactRef {
  artifactId: string;
  title: string;
  path: string;
  url: string;
  /** The tab it opens; absent when the card names no page this build knows. */
  ref?: ArtifactTabRef | undefined;
  seq: number;
  /** When the page was last published (ms). */
  at: number;
}

/** One artifact as `GET /api/chats/:id/artifacts` returns it. */
export interface ServerArtifact extends Omit<ArtifactRef, 'at'> {
  updatedAt: number;
}

/** The part of a transcript entry an artifact is read from. */
export interface ArtifactEntry {
  kind: string;
  seq: number;
  artifactId?: string | undefined;
  artifactTitle?: string | undefined;
  artifactPath?: string | undefined;
  artifactUrl?: string | undefined;
  artifactRef?: ArtifactTabRef | undefined;
  messageAt?: number | undefined;
}

const newestFirst = (a: ArtifactRef, b: ArtifactRef): number => b.seq - a.seq;

/** The artifacts a transcript holds, newest first. A republish replaces its entry, so each id appears once. */
export function deriveArtifacts(entries: readonly ArtifactEntry[]): ArtifactRef[] {
  const rows: ArtifactRef[] = [];
  for (const e of entries) {
    if (e.kind !== 'artifact' || !e.artifactId) continue;
    rows.push({
      artifactId: e.artifactId,
      title: e.artifactTitle ?? '',
      path: e.artifactPath ?? '',
      url: e.artifactUrl ?? '',
      ref: e.artifactRef,
      seq: e.seq,
      at: e.messageAt ?? 0,
    });
  }
  return rows.sort(newestFirst);
}

/**
 * The transcript is paged, so the server's list supplies the older artifacts. One already in the
 * transcript wins (it carries the live title); an archived one is dropped by id, since the
 * transcript still holds its card.
 */
export function mergeArtifacts(
  live: readonly ArtifactRef[],
  served: readonly ServerArtifact[],
  archivedIds: ReadonlySet<string>,
): ArtifactRef[] {
  const known = new Set(live.map((a) => a.artifactId));
  const older = served
    .filter((a) => !known.has(a.artifactId))
    .map(({ updatedAt, ...a }) => ({ ...a, at: updatedAt }));
  return [...live, ...older].filter((a) => !archivedIds.has(a.artifactId)).sort(newestFirst);
}

/** Left to right: the one decision about which fact comes first. */
export const STATUS_ORDER = [
  'agent',
  'watch',
  'process',
  'browser',
  'screen',
  'tick',
  'goal',
  'tasks',
  'artifact',
  'reminder',
  'wake',
  'parent',
  'job',
  'archived',
  'hidden',
  'snoozed',
] as const;
export type ChatStatusKind = (typeof STATUS_ORDER)[number];

/** Artifact chips drawn before the rest are summed up as "+N". */
export const ARTIFACT_CHIP_LIMIT = 5;

/** The kinds of live thing, in the order they are listed. */
export const LIVE_KINDS = ['agent', 'watch', 'process', 'browser', 'screen', 'tick'] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

/** What a kind is called, counted: "3 agents", "2 watches". */
const LIVE_NOUN: Record<LiveKind, [one: string, many: string]> = {
  agent: ['agent', 'agents'],
  watch: ['watch', 'watches'],
  process: ['process', 'processes'],
  browser: ['browser', 'browsers'],
  screen: ['screen', 'screens'],
  tick: ['job tick', 'job ticks'],
};

export const liveKindCount = (kind: LiveKind, n: number): string => count(n, ...LIVE_NOUN[kind]);

export const isLiveKind = (kind: string): kind is LiveKind =>
  (LIVE_KINDS as readonly string[]).includes(kind);

export interface StatusEntry {
  /** Unique in the list: the kind, or the artifact's or live item's own id. */
  id: string;
  kind: ChatStatusKind;
  text: string;
  /** Beside the text: the live count, or tasks done of all. */
  count?: string;
  /** Needs the person's notice: held, paused or stopped. */
  warn?: boolean;
  /** The live item an entry of a live kind stands for. */
  itemId?: string;
  /** False for an artifact past the limit; it is only listed in the artifacts popover. */
  chip: boolean;
}

/**
 * One live thing in the chat, whatever its source: an entry of the host's running list, or
 * something that list does not carry (an in-chat browser, a scheduled job's tick). Ended when
 * `endedAt` is set.
 */
export interface LiveItem {
  id: string;
  kind: LiveKind;
  /** What the thing is, in its own words: an agent's title, a watch's description, a command. */
  label: string;
  /** Newest first within a kind; a thing with no start (the browser) sorts last. */
  startedAt?: number | undefined;
  endedAt?: number | undefined;
}

/** The running list's item as the status model sees it; a process is named by its command. */
export function liveItemOf(item: RunningItem): LiveItem {
  return {
    id: item.id,
    kind: item.kind,
    label: item.kind === 'process' ? item.command : item.label,
    startedAt: item.startedAt,
    endedAt: item.endedAt,
  };
}

/** What a chat row must carry for its status; the web and phone rows both do. */
export interface ChatStatusInput {
  status: ChatStatus;
  hidden?: boolean | undefined;
  snoozedUntil: number | null;
  chatStatus?: ChatStatusInfo | undefined;
  /** The chat's goals, or null when none was ever set. */
  goalSet?: GoalSetView | null | undefined;
  todos: readonly { text: string; status: 'pending' | 'in_progress' | 'completed' }[];
  reminder: string | null;
  pendingWake: Pick<PendingWake, 'message'> | null;
  parentChatId?: string | undefined;
  parentName?: string | null | undefined;
  jobId: string | null;
  jobName?: string | null | undefined;
  /** Everything live in the chat, from every source; ended items are ignored. */
  running: readonly LiveItem[];
  /** Newest first, as `mergeArtifacts` returns them. */
  artifacts: readonly ArtifactRef[];
}

/** The word on the goal chip: the set's phase, except that an archived chat has put its goal on hold. */
export function goalStateWord(
  input: Pick<ChatStatusInput, 'status' | 'goalSet'>,
): (typeof GOAL_PHASE_LABEL)[keyof typeof GOAL_PHASE_LABEL] {
  const set = input.goalSet;
  if (!set) throw new Error('goalStateWord: the chat has no goal');
  const open = set.phase !== 'met' && set.phase !== 'impossible';
  return input.status === 'archived' && open
    ? GOAL_PHASE_LABEL.paused
    : GOAL_PHASE_LABEL[set.phase];
}

type Fields = Pick<StatusEntry, 'text' | 'count' | 'warn'>;
const one = (kind: ChatStatusKind, fields: Fields): StatusEntry[] => [
  { id: kind, kind, chip: true, ...fields },
];

const liveEntries =
  (kind: LiveKind) =>
  (i: ChatStatusInput): StatusEntry[] =>
    i.running
      .filter((r) => r.kind === kind && r.endedAt === undefined)
      .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
      .map((r) => ({ id: `${kind}:${r.id}`, kind, itemId: r.id, text: r.label, chip: true }));

const entriesOf: Record<ChatStatusKind, (i: ChatStatusInput, now: number) => StatusEntry[]> = {
  agent: liveEntries('agent'),
  watch: liveEntries('watch'),
  process: liveEntries('process'),
  browser: liveEntries('browser'),
  screen: liveEntries('screen'),
  tick: liveEntries('tick'),
  goal: (i) => {
    const set = i.goalSet;
    if (!set) return [];
    const shown = set.goals[Math.min(set.current, set.goals.length - 1)]!;
    const position = goalPosition(set);
    return one('goal', {
      text: goalTitle(shown),
      ...(position !== null ? { count: position } : {}),
      warn: set.phase === 'paused' || set.phase === 'needs_you',
    });
  },
  tasks: (i) => {
    if (i.todos.length === 0) return [];
    const done = i.todos.filter((t) => t.status === 'completed').length;
    const head =
      i.todos.find((t) => t.status === 'in_progress') ??
      i.todos.find((t) => t.status !== 'completed');
    return one('tasks', {
      text: head?.text ?? 'All tasks done',
      count: `${done}/${i.todos.length}`,
    });
  },
  artifact: (i) =>
    i.artifacts.map((a, n) => ({
      id: a.artifactId,
      kind: 'artifact',
      text: a.title,
      chip: n < ARTIFACT_CHIP_LIMIT,
    })),
  reminder: (i) => (i.reminder?.trim() ? one('reminder', { text: i.reminder }) : []),
  wake: (i) =>
    i.pendingWake
      ? one('wake', { text: i.pendingWake.message, warn: creditPause(i) !== null })
      : [],
  parent: (i) =>
    i.parentChatId === undefined
      ? []
      : one('parent', {
          text: i.parentName ? `Started by "${i.parentName}" chat` : 'Started by another chat',
        }),
  job: (i) =>
    i.jobId === null
      ? []
      : one('job', { text: i.jobName ? `Run by "${i.jobName}" job` : 'Run by a job' }),
  archived: (i) => (i.status === 'archived' ? one('archived', { text: 'Archived' }) : []),
  // An archived chat that keeps the flag is drawn as archived only.
  hidden: (i) => (i.hidden && i.status === 'active' ? one('hidden', { text: 'Hidden' }) : []),
  snoozed: (i, now) =>
    i.snoozedUntil !== null && i.snoozedUntil > now
      ? one('snoozed', { text: `Snoozed until ${formatWakeAt(i.snoozedUntil, now)}` })
      : [],
};

/** Everything worth saying about the chat, in `STATUS_ORDER`; artifacts keep their given order. */
export function describeChatStatus(input: ChatStatusInput, now: number): StatusEntry[] {
  return STATUS_ORDER.flatMap((kind) => entriesOf[kind](input, now));
}

/** Artifacts that did not get a chip. */
export function overflowCount(entries: readonly StatusEntry[]): number {
  return entries.filter((e) => !e.chip).length;
}
