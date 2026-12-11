// The layout model: one tree whose leaves are groups, each holding tabs, each tab
// holding its own history of refs. Pure data; behaviour lives in tree/tab/place.

/** Field lists per kind. `id` fields form the ref's identity key, `data` fields
 *  ride along without identifying it. A trailing `?` marks an optional string. */
export const KINDS = {
  chat: { id: ['chatId'], data: [] },
  newChat: { id: ['draft?'], data: ['folder?', 'host?', 'model?'] },
  terminal: { id: ['chatId'], data: [], singleton: true },
  browser: { id: ['chatId'], data: [], singleton: true },
  file: { id: ['chatId', 'path'], data: [], dirtyAware: true },
  files: { id: ['chatId'], data: [] },
  hostFiles: { id: [], data: [], singleton: true },
  jobs: { id: [], data: [], singleton: true },
  job: { id: ['jobId'], data: [], dirtyAware: true },
  jobRuns: { id: ['jobId'], data: ['run?'] },
  jobPrompt: { id: ['jobId'], data: [] },
  jobSequence: { id: ['head'], data: [], dirtyAware: true },
  settings: { id: [], data: ['page?', 'host?'], singleton: true },
  pads: { id: [], data: [], singleton: true },
  pad: { id: ['padId'], data: [] },
  newPad: { id: ['chatId?'], data: [] },
  triage: { id: [], data: [], singleton: true },
  inbox: { id: [], data: [], singleton: true },
  waiting: { id: [], data: [], singleton: true },
  artifact: { id: ['chatId', 'artifactId'], data: [] },
  lifecycle: { id: ['section'], data: ['folder?', 'host?'] },
} as const satisfies Record<
  string,
  {
    id: readonly string[];
    data: readonly string[];
    singleton?: true;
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
  entries: Ref[];
  /** Index of the current entry. */
  at: number;
  /** One-shot jump target for a chat tab, cleared by the tab's content. */
  pendingSeq?: number;
  /** Never persisted. */
  dirty?: boolean;
}

export interface Group {
  type: 'group';
  id: string;
  tabs: Tab[];
  activeId: string | null;
}

export interface Split {
  type: 'split';
  id: string;
  dir: 'row' | 'column';
  /** `size` is the child's fraction of the split; all sizes sum to 1. */
  children: { node: Node; size: number }[];
}

export type Node = Group | Split;

export interface Layout {
  root: Node;
  focusedGroupId: string;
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
