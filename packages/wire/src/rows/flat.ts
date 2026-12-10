import { isTurnStart, type Entry } from './entry.js';
import { layout } from './layout.js';
import { emptyRows, envOf, type RowsState } from './state.js';
import type { ChatFacts } from './types.js';

const ASK_USER_QUESTION = 'AskUserQuestion';

/** An entry as a surface holds it in a flat timeline: a fixture or a cache may not have given it a place yet. */
export type FlatEntry = Omit<Entry, 'key' | 'rank' | 'attempt'> & { key?: string; rank?: number };

/** A flat entry once it has the place the rows give it. */
export type Placed<E extends FlatEntry> = E & Pick<Entry, 'key' | 'rank' | 'attempt'>;

const flats = new WeakMap<RowsState, Entry[]>();
const owners = new WeakMap<readonly FlatEntry[], RowsState>();

/**
 * The log's entries in order, tool results among them, then the sends waiting on
 * it: the flat timeline a surface holds. The same array for the same state, and
 * `rowsStateOf` hands the state back for it.
 */
export function entriesOf(state: RowsState): Entry[] {
  const held = flats.get(state);
  if (held) return held;
  const results = [...state.held.results.values()].sort((a, b) => a.rank - b.rank);
  const flat: Entry[] = [];
  let r = 0;
  for (const e of state.live) {
    while (r < results.length && results[r]!.rank < e.rank) flat.push(results[r++]!);
    flat.push(e);
  }
  flat.push(...results.slice(r), ...state.tail);
  flats.set(state, flat);
  owners.set(flat, state);
  return flat;
}

/** What identifies an entry for as long as it exists: the sender's localId, else the log's own number. */
function keyOf(e: FlatEntry): string {
  if (e.key !== undefined) return e.key;
  if (e.localId !== undefined) return e.localId;
  switch (e.kind) {
    case 'tool_call':
      return `t${e.callId}`;
    case 'tool_result':
      return `r${e.callId ?? e.seq}`;
    case 'permission':
      return `p${e.requestId}`;
    case 'artifact':
      return `a${e.artifactId}`;
    case 'error':
      return `e${e.seq}:${e.errorCode}:${e.content}`;
    case 'line':
      return `s${e.seq}`;
    default:
      return `${e.role === 'system' ? 's' : 'm'}${e.seq}`;
  }
}

/** The state of a timeline that was not built by `applyEvents`: a fixture, or one a surface edited by hand. */
function adopt(timeline: readonly FlatEntry[]): RowsState {
  const state = emptyRows();
  const { held } = state;
  const taken = new Set<string>();
  const placed = timeline.map((e): Entry => {
    let key = keyOf(e);
    for (let n = 1; taken.has(key); n++) key = `${keyOf(e)}.${n}`;
    taken.add(key);
    return { ...e, key, rank: e.seq };
  });
  // A result with no callId has no call to join: it stands as its own row.
  const live = placed.filter(
    (e) => (e.kind !== 'tool_result' || e.callId === undefined) && e.localId === undefined,
  );
  live.sort((a, b) => a.rank - b.rank);
  let turn: Entry | undefined;
  for (const [i, e] of live.entries()) {
    const attempts = turn?.attempts;
    if (e.attempt === undefined && attempts && attempts.length > 1 && !isTurnStart(e)) {
      live[i] = {
        ...e,
        attempt: attempts.reduce((owner, a, k) => (a.seq <= e.seq ? k : owner), 0),
      };
    }
    if (isTurnStart(e)) turn = e;
  }
  for (const e of placed) {
    if (e.kind === 'tool_result' && e.callId !== undefined && !held.results.has(e.callId)) {
      held.results.set(e.callId, e);
    }
  }
  const tail = placed.filter((e) => e.localId !== undefined);
  for (const e of [...live, ...tail]) {
    held.byKey.set(e.key, e);
    if (e.kind === 'error') held.errors.add(e.key);
    if (e.kind === 'permission' && e.tool === ASK_USER_QUESTION) held.askCards.push(e);
    if (e.streaming) held.streaming = e.key;
  }
  held.openTurn = turn?.key ?? null;
  const rows = layout(live, 0, live.length, envOf(held), []);
  return { ...state, live, tail, rows, held };
}

/** The state behind a flat timeline: the one `entriesOf` made it from, else one built from the entries. */
export function rowsStateOf(timeline: readonly FlatEntry[]): RowsState {
  const owner = owners.get(timeline);
  if (owner && owner.held.version === owner.version) return owner;
  const adopted = adopt(timeline);
  owners.set(timeline, adopted);
  return adopted;
}

/** A flat timeline once `edit` has changed the state behind it. */
export function editTimeline(
  timeline: readonly FlatEntry[],
  edit: (state: RowsState) => RowsState,
): Entry[] {
  return entriesOf(edit(rowsStateOf(timeline)));
}

/** What a chat's row says that its log does not, handed to the rows with every batch. */
export function factsOf(
  before: RowsState,
  row: Pick<ChatFacts, 'lastUpdated' | 'chatStatus' | 'snoozeRecords' | 'turnRetrying'> | undefined,
  activeBranchId: string | undefined,
): ChatFacts {
  return {
    ...before.facts,
    lastUpdated: row?.lastUpdated ?? 0,
    chatStatus: row?.chatStatus,
    snoozeRecords: row?.snoozeRecords,
    turnRetrying: row?.turnRetrying ?? before.facts.turnRetrying,
    activeBranchId,
  };
}
