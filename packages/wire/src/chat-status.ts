// What a chat page says about its chat, as one description both the web bar and the phone's
// status strip draw: the goal, the background work, the artifacts and pads, the agents, and what the
// chat is about. Each surface only decides how a part looks and what a tap does.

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

/** What the chat is about, in the order it is listed. */
export const ABOUT_KINDS = [
  'tasks',
  'reminder',
  'wake',
  'parent',
  'job',
  'archived',
  'hidden',
  'snoozed',
] as const;
export type AboutKind = (typeof ABOUT_KINDS)[number];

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

export interface GoalEntry {
  text: string;
  /** Position among the goals, when there is more than one. */
  count?: string;
  /** Needs the person's notice: paused or waiting on them. */
  warn: boolean;
}

export interface AboutEntry {
  kind: AboutKind;
  text: string;
  /** Beside the text: tasks done of all. */
  count?: string;
  /** Needs the person's notice: a wake held for credit. */
  warn?: boolean;
}

/** What an agent is doing: `waiting` is on the person, so it is listed first. */
export type AgentState = 'waiting' | 'working' | 'paused';

export interface AgentEntry {
  /** The agent's own chat. */
  id: string;
  label: string;
  state: AgentState;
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
  /** Absent for what the running list does not carry. */
  status?: RunningItem['status'] | undefined;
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
    status: item.status,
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
  /** Artifacts and pads, newest first, as `mergeArtifacts` returns them. */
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

export interface ChatStatusView {
  goal: GoalEntry | null;
  /** Watches, processes, browsers, screens and job ticks, by kind then newest first. */
  background: LiveItem[];
  /** Artifacts and pads together, newest first; a pad's `ref.kind` is `pad`. */
  items: readonly ArtifactRef[];
  /** Waiting on the person first, then the rest newest first. */
  agents: AgentEntry[];
  about: AboutEntry[];
}

const AGENT_RANK: Record<AgentState, number> = { waiting: 0, working: 1, paused: 2 };

const agentState = (status: LiveItem['status']): AgentState =>
  status === 'awaiting-permission' ? 'waiting' : status === 'paused' ? 'paused' : 'working';

const startedNewestFirst = (a: LiveItem, b: LiveItem): number =>
  (b.startedAt ?? 0) - (a.startedAt ?? 0);

const aboutOf: Record<AboutKind, (i: ChatStatusInput, now: number) => AboutEntry[]> = {
  tasks: (i) => {
    if (i.todos.length === 0) return [];
    const done = i.todos.filter((t) => t.status === 'completed').length;
    const head =
      i.todos.find((t) => t.status === 'in_progress') ??
      i.todos.find((t) => t.status !== 'completed');
    return [
      { kind: 'tasks', text: head?.text ?? 'All tasks done', count: `${done}/${i.todos.length}` },
    ];
  },
  reminder: (i) => (i.reminder?.trim() ? [{ kind: 'reminder', text: i.reminder }] : []),
  wake: (i) =>
    i.pendingWake
      ? [{ kind: 'wake', text: i.pendingWake.message, warn: creditPause(i) !== null }]
      : [],
  parent: (i) =>
    i.parentChatId === undefined
      ? []
      : [
          {
            kind: 'parent',
            text: i.parentName ? `Started by "${i.parentName}" chat` : 'Started by another chat',
          },
        ],
  job: (i) =>
    i.jobId === null
      ? []
      : [{ kind: 'job', text: i.jobName ? `Run by "${i.jobName}" job` : 'Run by a job' }],
  archived: (i) => (i.status === 'archived' ? [{ kind: 'archived', text: 'Archived' }] : []),
  // An archived chat that keeps the flag is drawn as archived only.
  hidden: (i) => (i.hidden && i.status === 'active' ? [{ kind: 'hidden', text: 'Hidden' }] : []),
  snoozed: (i, now) =>
    i.snoozedUntil !== null && i.snoozedUntil > now
      ? [{ kind: 'snoozed', text: `Snoozed until ${formatWakeAt(i.snoozedUntil, now)}` }]
      : [],
};

function goalOf(set: GoalSetView | null | undefined): GoalEntry | null {
  if (!set) return null;
  const shown = set.goals[Math.min(set.current, set.goals.length - 1)]!;
  const position = goalPosition(set);
  return {
    text: goalTitle(shown),
    ...(position !== null ? { count: position } : {}),
    warn: set.phase === 'paused' || set.phase === 'needs_you',
  };
}

/** Everything worth saying about the chat. */
export function describeChatStatus(input: ChatStatusInput, now: number): ChatStatusView {
  const live = input.running.filter((r) => r.endedAt === undefined);
  const background = LIVE_KINDS.filter((k) => k !== 'agent').flatMap((kind) =>
    live.filter((r) => r.kind === kind).sort(startedNewestFirst),
  );
  const agents = live
    .filter((r) => r.kind === 'agent')
    .sort(startedNewestFirst)
    .map((r): AgentEntry => ({ id: r.id, label: r.label, state: agentState(r.status) }))
    .sort((a, b) => AGENT_RANK[a.state] - AGENT_RANK[b.state]);
  return {
    goal: goalOf(input.goalSet),
    background,
    items: input.artifacts,
    agents,
    about: ABOUT_KINDS.flatMap((kind) => aboutOf[kind](input, now)),
  };
}
