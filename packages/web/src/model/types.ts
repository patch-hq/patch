// The layout model: one tree whose leaves are groups, each a window onto a workspace of
// tabs. Pure data; behaviour lives in tree/splits/workspace/place.

import type { Tab as BaseTab, Workspace as BaseWorkspace } from '@patch/client';

/** Field lists per kind. `id` fields form the ref's identity key, `data` fields
 *  ride along without identifying it. A trailing `?` marks an optional string.
 *  `kept` leaves the page loaded for a while once its tab is out of sight.
 *  `home` says which subject a ref belongs to: itself, its chat, Jobs, Pads or Artifacts. */
export const KINDS = {
  chat: { id: ['chatId'], data: [], home: 'self' },
  newChat: { id: ['draft?'], data: ['folder?', 'host?', 'model?', 'text?'], home: 'self' },
  terminal: { id: ['chatId'], data: [], home: 'chat' },
  browser: { id: ['chatId'], data: [], home: 'chat' },
  jobs: { id: [], data: [], home: 'self' },
  job: { id: ['jobId'], data: [], home: 'jobs', dirtyAware: true },
  jobRuns: { id: ['jobId'], data: ['run?'], home: 'jobs' },
  jobPrompt: { id: ['jobId'], data: [], home: 'jobs' },
  jobSequence: { id: ['head'], data: [], home: 'jobs', dirtyAware: true },
  webhook: { id: ['addressId'], data: [], home: 'jobs' },
  webhookGroup: { id: ['groupId'], data: [], home: 'jobs' },
  settings: { id: [], data: ['page?', 'host?', 'prompt?', 'setting?'], home: 'self' },
  pads: { id: [], data: [], home: 'self' },
  pad: { id: ['padId'], data: [], home: 'pads' },
  newPad: { id: ['chatId?'], data: [], home: 'pads' },
  artifacts: { id: [], data: ['tab?'], home: 'self' },
  template: { id: ['templateId'], data: [], home: 'artifacts' },
  inbox: { id: [], data: [], home: 'self' },
  artifact: { id: ['chatId', 'artifactId'], data: [], home: 'chat', kept: true },
  view: { id: ['chatId', 'viewId'], data: [], home: 'chat' },
  lifecycle: { id: ['section'], data: ['folder?', 'host?'], home: 'self' },
  web: { id: ['url'], data: [], home: 'self' },
  file: { id: ['hostId', 'path'], data: ['line?'], home: 'self', dirtyAware: true },
} as const satisfies Record<
  string,
  {
    id: readonly string[];
    data: readonly string[];
    home: 'self' | 'chat' | 'jobs' | 'pads' | 'artifacts';
    dirtyAware?: true;
    kept?: true;
  }
>;

export type Kind = keyof typeof KINDS;

type Fields<F extends readonly string[]> = {
  [K in F[number] as K extends `${string}?` ? never : K]: string;
} & {
  [K in F[number] as K extends `${infer N}?` ? N : never]?: string;
};

export type Ref = {
  [K in Kind]: { kind: K } & Fields<(typeof KINDS)[K]['id']> & Fields<(typeof KINDS)[K]['data']>;
}[Kind];

export type RefOf<K extends Kind> = Extract<Ref, { kind: K }>;

export interface Tab extends BaseTab<Ref> {
  /** One-shot jump target for a chat tab, cleared by the tab's content. */
  pendingSeq?: number;
  /** Never persisted. */
  dirty?: boolean;
  /** What a web tab's page calls itself, live. Never persisted. */
  page?: { title: string; favicon?: string };
}

/** What a group shows: a subject (any ref) and its tabs. `tabs[0]` is the subject tab and stays. */
export interface Workspace extends BaseWorkspace<Ref, Tab> {
  /** The tabs that show side by side; a tab is in at most one split. */
  splits: Split<Pane>[];
}

/** A window onto one workspace. */
export interface Group {
  type: 'group';
  id: string;
  workspaceId: string;
}

/** One tab's place in a split; its id is the tab's. */
export interface Pane {
  type: 'pane';
  id: string;
}

export type Leaf = Group | Pane;

export interface Split<L extends Leaf = Group> {
  type: 'split';
  id: string;
  dir: 'row' | 'column';
  /** `size` is the child's fraction of the split; all sizes sum to 1. */
  children: { node: Node<L>; size: number }[];
}

export type Node<L extends Leaf = Group> = L | Split<L>;

/** Where the user was: the one fact Back and Forward step through. */
export interface Selection {
  groupId: string;
  workspaceId: string;
  tabId: string;
  ref: Ref;
}

export interface History {
  entries: Selection[];
  /** Index of the current entry. */
  at: number;
}

export interface Scene {
  root: Node;
  focusedGroupId: string;
  workspaces: Record<string, Workspace>;
}

/** What one close took from a workspace, and where it was. */
export interface Closed {
  subject: Ref;
  /** In row order; `index` is the tab's place in the row before. */
  tabs: { tab: BaseTab<Ref>; index: number }[];
  /** The workspace's active tab at the time, closed with the rest or not. */
  activeId: string;
  /** The splits that closed whole. */
  splits: Split<Pane>[];
  /** Closing took the group away too. */
  ownGroup: boolean;
}

export interface Layout extends Scene {
  history: History;
  /** What reopening puts back, newest last. */
  closed: Closed[];
}

export type Edge = 'left' | 'right' | 'top' | 'bottom';

const fieldName = (spec: string): string => (spec.endsWith('?') ? spec.slice(0, -1) : spec);
const specs = (kind: Kind): readonly string[] => [...KINDS[kind].id, ...KINDS[kind].data];

const kinds = Object.keys(KINDS) as Kind[];
const NAMES = Object.fromEntries(kinds.map((k) => [k, specs(k).map(fieldName)])) as Record<
  Kind,
  string[]
>;
const ID_NAMES = Object.fromEntries(kinds.map((k) => [k, KINDS[k].id.map(fieldName)])) as Record<
  Kind,
  string[]
>;

export const kindOf = (value: string): Kind | null =>
  Object.hasOwn(KINDS, value) ? (value as Kind) : null;

export const isKept = (ref: Ref): boolean => 'kept' in KINDS[ref.kind];

/** The fields a ref of this kind carries, by name. */
export const fieldNames = (kind: Kind): string[] => NAMES[kind];

/** The fields that make up a ref's identity, by name. */
export const idFieldNames = (kind: Kind): string[] => ID_NAMES[kind];

export function isRef(v: unknown): v is Ref {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const kind = typeof r['kind'] === 'string' ? kindOf(r['kind']) : null;
  if (kind === null) return false;
  return specs(kind).every((spec) => {
    const value = r[fieldName(spec)];
    return typeof value === 'string' || (spec.endsWith('?') && value === undefined);
  });
}
