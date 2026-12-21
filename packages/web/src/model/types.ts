// The layout model: one tree whose leaves are groups, each holding tabs, each tab
// holding its own history of refs. Pure data; behaviour lives in tree/tab/place.

/** Field lists per kind. `id` fields form the ref's identity key, `data` fields
 *  ride along without identifying it. A trailing `?` marks an optional string.
 *  `home` says which subject a ref belongs to: itself, its chat, Jobs or Pads. */
export const KINDS = {
  chat: { id: ['chatId'], data: [], home: 'self' },
  newChat: { id: ['draft?'], data: ['folder?', 'host?', 'model?'], home: 'self' },
  terminal: { id: ['chatId'], data: [], home: 'chat' },
  browser: { id: ['chatId'], data: [], home: 'chat' },
  file: { id: ['chatId', 'path'], data: [], home: 'chat', dirtyAware: true },
  files: { id: ['chatId'], data: [], home: 'chat' },
  hostFiles: { id: [], data: [], home: 'self' },
  jobs: { id: [], data: [], home: 'self' },
  job: { id: ['jobId'], data: [], home: 'jobs', dirtyAware: true },
  jobRuns: { id: ['jobId'], data: ['run?'], home: 'jobs' },
  jobPrompt: { id: ['jobId'], data: [], home: 'jobs' },
  jobSequence: { id: ['head'], data: [], home: 'jobs', dirtyAware: true },
  webhook: { id: ['addressId'], data: [], home: 'jobs' },
  webhookGroup: { id: ['groupId'], data: [], home: 'jobs' },
  webhookAccess: { id: [], data: [], home: 'jobs' },
  settings: { id: [], data: ['page?', 'host?', 'prompt?'], home: 'self' },
  pads: { id: [], data: [], home: 'self' },
  pad: { id: ['padId'], data: [], home: 'pads' },
  newPad: { id: ['chatId?'], data: [], home: 'pads' },
  triage: { id: [], data: [], home: 'self' },
  inbox: { id: [], data: [], home: 'self' },
  waiting: { id: [], data: [], home: 'self' },
  artifact: { id: ['chatId', 'artifactId'], data: [], home: 'chat' },
  view: { id: ['chatId', 'viewId'], data: [], home: 'chat' },
  lifecycle: { id: ['section'], data: ['folder?', 'host?'], home: 'self' },
  web: { id: ['url'], data: [], home: 'self' },
} as const satisfies Record<
  string,
  {
    id: readonly string[];
    data: readonly string[];
    home: 'self' | 'chat' | 'jobs' | 'pads';
    dirtyAware?: true;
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

export interface Tab {
  /** Opaque and stable across navigation and moves; not the ref key. */
  id: string;
  ref: Ref;
  /** One-shot jump target for a chat tab, cleared by the tab's content. */
  pendingSeq?: number;
  /** Never persisted. */
  dirty?: boolean;
  /** What a web tab's page calls itself, live. Never persisted. */
  page?: { title: string; favicon?: string };
}

/** What a group shows: a subject (any ref) and its tabs. `tabs[0]` is the subject tab and stays. */
export interface Workspace {
  id: string;
  subject: Ref;
  tabs: Tab[];
  activeId: string;
}

/** A window onto one workspace. */
export interface Group {
  type: 'group';
  id: string;
  workspaceId: string;
}

export interface Split {
  type: 'split';
  id: string;
  dir: 'row' | 'column';
  /** `size` is the child's fraction of the split; all sizes sum to 1. */
  children: { node: Node; size: number }[];
}

export type Node = Group | Split;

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

export interface Layout extends Scene {
  history: History;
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
