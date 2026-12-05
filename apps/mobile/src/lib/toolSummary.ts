// spec/15 ## Chat detail — mobile's tool rows follow web's rules (spec/14 ##
// Main chat panel): a one-line summary that says what the call is DOING, and a
// consecutive run of more than one call folded into a single row.
//
// The summary half is a deliberate mirror of `packages/web/src/lib/
// toolSummary.ts`; the two surfaces share no code of their own (same
// arrangement as `deliveryTracker.ts`) — only primitives out of `@patch/wire`,
// like `folderName` — so a rule changed there has to be changed here too.
// The grouping half mirrors the run-detection in web's `ChatRoute.tsx`, but is
// a pure function here because the mobile transcript is a FlatList and needs
// its rows as data.

import {
  folderName,
  isGroupableToolCall,
  sendToCall,
  todoCardItems,
  turnEndLine,
  type SnoozeRecord,
  type StoppedBy,
  type TurnEndCause,
} from '@patch/wire';

import type { ChatEventEntry, VoiceHandoffView } from '../stores/chatStore';

/** Longest description we'll put on a row before eliding — the row is one line. */
const MAX_DESCRIPTION = 60;
/** Commands are noisier per character than prose, so they get less room. */
const MAX_COMMAND = 40;

function clip(text: string, max: number): string {
  const line =
    text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? '';
  // Cut on code points: a code-unit slice can split an emoji's surrogate pair.
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line;
}

function str(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

/**
 * A path-valued target reads as its FILENAME, never the absolute path.
 *
 * The row is one line and truncates at the TAIL, and every path from one chat's
 * folder shares the same long absolute prefix, so drawing the whole path spent
 * the row on the part that is identical on every row and cut the filename off —
 * the only part that differs (Todoist "can't see filename", 28 Aug 2026). A
 * collapsed run is tighter still: three summaries share that one line. The full
 * path is not lost, it is in the expanded args a tap away.
 *
 * Same rule (and the same primitive, `folderName`) as the folder pickers and
 * the chat-detail crumb: show the name, keep the path as secondary detail.
 */
function fileName(path: string): string {
  return folderName(path);
}

/** `Foo bar` from `foo_bar` — an MCP tool id read as words. */
function words(id: string): string {
  return id.replace(/_+/g, ' ').trim();
}

/**
 * The call as a plain-language "Doing x" phrase. Free text (a command, a
 * search) is quoted so it reads as a value; identifiers (paths, URLs, agent
 * names) are not. A tool with nothing to name still says what kind of thing it
 * is doing ("Reading a file"), never its bare id.
 */
function toolCallPhrase(
  tool: string,
  args: Record<string, unknown>,
  chatName: ((chatId: string) => string | undefined) | undefined,
  done: boolean,
): string {
  // A settled call says what happened ("Read poll.ts"); a running one what is
  // happening ("Reading poll.ts"). Same words either way, so the box does not
  // change shape when the call returns.
  const say = (past: string, present: string): string => (done ? past : present);
  switch (tool) {
    case 'Read': {
      const path = str(args, 'file_path');
      return path
        ? `${say('Read', 'Reading')} ${fileName(path)}`
        : `${say('Read', 'Reading')} a file`;
    }
    case 'Write': {
      const path = str(args, 'file_path');
      return path
        ? `${say('Wrote', 'Writing')} ${fileName(path)}`
        : `${say('Wrote', 'Writing')} a file`;
    }
    case 'Edit':
    case 'MultiEdit': {
      const path = str(args, 'file_path');
      return path
        ? `${say('Edited', 'Editing')} ${fileName(path)}`
        : `${say('Edited', 'Editing')} a file`;
    }
    case 'NotebookEdit': {
      const path = str(args, 'notebook_path') ?? str(args, 'file_path');
      return path
        ? `${say('Edited', 'Editing')} ${fileName(path)}`
        : `${say('Edited', 'Editing')} a notebook`;
    }
    case 'Glob': {
      const pattern = str(args, 'pattern');
      return pattern
        ? `${say('Found', 'Finding')} files matching ${pattern}`
        : `${say('Found', 'Finding')} files`;
    }
    case 'Grep': {
      const pattern = str(args, 'pattern');
      return pattern
        ? `${say('Searched', 'Searching')} for "${pattern}"`
        : `${say('Searched', 'Searching')} files`;
    }
    case 'Bash': {
      const command = str(args, 'command');
      return command
        ? `${say('Ran', 'Running')} "${clip(command, MAX_COMMAND)}"`
        : `${say('Ran', 'Running')} a command`;
    }
    case 'WebFetch': {
      const url = str(args, 'url');
      return url ? `${say('Fetched', 'Fetching')} ${url}` : `${say('Fetched', 'Fetching')} a page`;
    }
    case 'WebSearch': {
      const query = str(args, 'query');
      return query
        ? `${say('Searched', 'Searching')} the web for "${query}"`
        : `${say('Searched', 'Searching')} the web`;
    }
    case 'Task':
    case 'Agent': {
      const agent = str(args, 'subagent_type');
      return agent
        ? `${say('Ran', 'Running')} the ${agent} agent`
        : `${say('Ran', 'Running')} an agent`;
    }
    case 'Skill': {
      const skill = str(args, 'skill');
      return skill
        ? `${say('Used', 'Using')} the ${skill} skill`
        : `${say('Used', 'Using')} a skill`;
    }
    case 'TodoWrite':
      return say('Updated the todo list', 'Updating the todo list');
    case 'ToolSearch':
      return say('Loaded tools', 'Loading tools');
  }
  // A background agent row names the agent (its title, else the start of its
  // prompt), not the tool that started it: "Using patch agent" said nothing.
  if (/^(mcp__patch__)?patch_(agent|delegate)$/.test(tool)) {
    const label = str(args, 'title') ?? str(args, 'prompt');
    return label ? clip(label, MAX_DESCRIPTION) : say('Started an agent', 'Starting an agent');
  }
  if (/^(mcp__patch__)?patch_send_to$/.test(tool)) {
    const id = str(args, 'chatId');
    const name = id ? chatName?.(id) : undefined;
    return name ? `Sent to ${clip(name, MAX_DESCRIPTION)}` : 'Sent to another chat';
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  // The server is the box's source line, so the sentence names only the tool.
  const name = words(mcp ? mcp[2]! : tool);
  return `${say('Used', 'Using')} ${name}`;
}

/**
 * One plain-language line saying what the call is doing — "Reading poll.ts",
 * "Listing open PRs" — with no tool id in it. Tools that carry their own
 * `description` (Bash, Task) win over the phrase derived from the arguments —
 * the model already wrote the readable version of what it is up to.
 */
export function toolCallSummary(
  tool: string | undefined,
  rawArgs: unknown,
  chatName?: (chatId: string) => string | undefined,
  /** The call has returned: say what happened, not what is happening. */
  done = false,
): string {
  const args =
    typeof rawArgs === 'object' && rawArgs !== null ? (rawArgs as Record<string, unknown>) : {};
  const described = str(args, 'description');
  if (described) {
    const line = clip(described, MAX_DESCRIPTION);
    return line.charAt(0).toUpperCase() + line.slice(1);
  }
  return tool ? toolCallPhrase(tool, args, chatName, done) : done ? 'Used a tool' : 'Using a tool';
}

/**
 * A collapsed run's one line: a sentence saying what the batch DID, grouped by
 * kind of work in the order it first happened — "Ran 3 commands, read 2 files,
 * searched for 1 pattern" — rather than a bare count of calls. Counts, never
 * targets: which files and which commands is what expanding the run is for.
 */
export function toolRunNarrative(calls: { tool?: string | undefined }[]): string {
  const counts = new Map<string, number>();
  const phrase = new Map<string, (n: number) => string>();
  for (const call of calls) {
    const [key, say] = toolActivity(call.tool ?? 'tool');
    counts.set(key, (counts.get(key) ?? 0) + 1);
    phrase.set(key, say);
  }
  const clauses = [...counts].map(([key, n]) => phrase.get(key)!(n));
  const text = clauses.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function times(n: number): string {
  return n === 1 ? '' : ` ${n} times`;
}

/** The kind of work a call does, and how to say N of them. */
function toolActivity(tool: string): [string, (n: number) => string] {
  switch (tool) {
    case 'Read':
      return ['read', (n) => `read ${plural(n, 'file', 'files')}`];
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return ['write', (n) => `edited ${plural(n, 'file', 'files')}`];
    case 'Grep':
    case 'Glob':
      return ['search', (n) => `searched for ${plural(n, 'pattern', 'patterns')}`];
    case 'Bash':
      return ['bash', (n) => `ran ${plural(n, 'command', 'commands')}`];
    case 'WebFetch':
      return ['fetch', (n) => `fetched ${plural(n, 'page', 'pages')}`];
    case 'WebSearch':
      return ['websearch', (n) => `searched the web${times(n)}`];
    case 'Task':
    case 'Agent':
      return ['agent', (n) => `ran ${plural(n, 'agent', 'agents')}`];
    case 'Skill':
      return ['skill', (n) => `used ${plural(n, 'skill', 'skills')}`];
    case 'TodoWrite':
      return ['todo', () => 'updated the todo list'];
    case 'ToolSearch':
      return ['toolsearch', () => 'loaded tools'];
  }
  // An MCP tool reads as its server — "called playwright 4 times" — since a run
  // driving one server usually spreads across several of its tools.
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const name = mcp ? (mcp[1] === 'patch' ? mcp[2]! : mcp[1]!) : tool;
  return [`call:${name}`, (n) => `called ${name}${times(n)}`];
}

function isViewFileCall(entry: ChatEventEntry): boolean {
  return (
    entry.tool === 'view_file' ||
    entry.tool === 'mcp__patch__view_file' ||
    // A `link_file` row is the file card, so it takes its result too.
    entry.tool === 'link_file' ||
    entry.tool === 'mcp__patch__link_file' ||
    // A background agent start keeps its own row, result included.
    entry.tool === 'patch_agent' ||
    entry.tool === 'mcp__patch__patch_agent' ||
    entry.tool === 'patch_delegate' ||
    entry.tool === 'mcp__patch__patch_delegate' ||
    // A plan card takes its own result too, so the result is not a second row.
    (entry.tool === 'TodoWrite' && todoCardItems(entry.toolArgs) !== null) ||
    // So does a "Sent to" card: a refused send says so on the card.
    sendToCall(entry.tool, entry.toolArgs) !== null
  );
}

/** A transcript row: either one timeline entry, or a folded run of tool entries. */
export type TimelineRow =
  | {
      kind: 'entry';
      key: string;
      entry: ChatEventEntry;
      result?: ChatEventEntry;
      /** Where the voice hand-off this entry is stands (spec/15 § Chat detail — hand-off rows). */
      handoff?: VoiceHandoffView;
      /** spec/04 § Forking — whether an edit or a side thread here would fork. */
      branchPoint?: { edit: boolean; side: boolean };
      /** The same message also went to these chats: one "Sent to" card names them all. */
      sendTargets?: { chatId: string; failed: boolean }[];
    }
  | { kind: 'group'; key: string; entries: ChatEventEntry[] }
  /** Where a snooze began (spec/04 § Snooze → Back): a permanent divider, not a message. */
  | { kind: 'snooze'; key: string; record: SnoozeRecord }
  /** Where a turn ended by a person's act (spec/15 § Chat detail): "Stopped" — drawn from the server's cause. */
  | {
      kind: 'turnEnd';
      key: string;
      text: string;
      turnId: string;
      cause: TurnEndCause;
      stoppedBy?: StoppedBy;
    };

/** The first message seq a row stands for, or `null` for a row that is not a message. */
export function rowFirstSeq(row: TimelineRow): number | null {
  if (row.kind === 'snooze' || row.kind === 'turnEnd') return null;
  return row.kind === 'group' ? (row.entries[0]?.seq ?? null) : row.entry.seq;
}

/**
 * Put each snooze's divider before the first row that comes after the log
 * position the snooze began at; one that began after everything drawn closes
 * the transcript. Chronological in, chronological out.
 */
export function insertSnoozeDividers(
  rows: TimelineRow[],
  records: readonly SnoozeRecord[] | undefined,
): TimelineRow[] {
  if (!records || records.length === 0) return rows;
  const out: TimelineRow[] = [];
  const placed = new Set<number>();
  const place = (seq: number | null): void => {
    records.forEach((record, i) => {
      if (placed.has(i) || (seq !== null && seq <= record.startSeq)) return;
      placed.add(i);
      out.push({ kind: 'snooze', key: `snooze-${record.startedAt}`, record });
    });
  };
  for (const row of rows) {
    place(rowFirstSeq(row));
    out.push(row);
  }
  place(null);
  return out;
}

/**
 * Can this entry be folded into a run? A file-edit call renders its own inline
 * diff, a `Monitor` call names the watcher it armed and a `view_file` is the
 * file itself, so each keeps its own row (`@patch/wire`'s `isGroupableToolCall`).
 */
function isGroupable(entry: ChatEventEntry): boolean {
  if (entry.kind === 'tool_result') return true;
  if (entry.kind !== 'tool_call') return false;
  // Shared with web and with the host that summarises each run.
  return isGroupableToolCall(entry.tool, entry.toolArgs);
}

/**
 * This call's own result, if it is the very next entry and shares its
 * `callId` — what a lone call's result looks like. A BATCH does not: the
 * agent emits every call and then every result, so a run of more than one
 * call folds into a `group` row above instead (mirrors web's `pairedResult`,
 * `packages/web/src/routes/ChatRoute.tsx`).
 */
export function pairedResult(timeline: ChatEventEntry[], i: number): ChatEventEntry | undefined {
  const call = timeline[i];
  const next = timeline[i + 1];
  if (!call || !next || next.kind !== 'tool_result') return undefined;
  if (!call.callId || call.callId !== next.callId) return undefined;
  return next;
}

/**
 * Fold each maximal consecutive run of groupable tool entries making MORE than
 * one call into a single row. Keys carry the entry's real index so they stay
 * unique when two entries share a seq (an optimistic entry and its echo). A
 * run of exactly one call folds its own result into the same row instead (the user,
 * via screenshot: a lone call still rendered as two rows — "tool call appears
 * twice", the bug web already fixed) rather than leaving that result to be
 * emitted as its own row on the next iteration.
 */
export function groupToolRuns(timeline: ChatEventEntry[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  // Each `view_file` call paired with its OWN result (matched by `callId`, not
  // by adjacency: a batch puts the call and its result several entries apart),
  // and the indices of the results those pairs use up. Its row IS the file, so
  // it has to take its result; and that result must not be drawn again.
  const viewFileResult = new Map<number, ChatEventEntry>();
  const usedByViewFile = new Set<number>();
  for (let k = 0; k < timeline.length; k++) {
    const call = timeline[k];
    if (!call || call.kind !== 'tool_call' || !isViewFileCall(call) || !call.callId) continue;
    const j = timeline.findIndex(
      (e, at) => at > k && e.kind === 'tool_result' && e.callId === call.callId,
    );
    const found = j === -1 ? undefined : timeline[j];
    if (!found) continue;
    viewFileResult.set(k, found);
    usedByViewFile.add(j);
  }
  // The same message sent to several chats is one card naming them all. Only
  // sends separated by nothing but other sends' calls and results merge (a
  // parallel batch); the followers' calls are skipped, their results are
  // already in `usedByViewFile`.
  const mergedSends = new Set<number>();
  const sendTargets = new Map<number, { chatId: string; failed: boolean }[]>();
  for (let k = 0; k < timeline.length; k++) {
    const first = timeline[k];
    if (!first || mergedSends.has(k) || !viewFileResult.has(k)) continue;
    const head = first.kind === 'tool_call' ? sendToCall(first.tool, first.toolArgs) : null;
    if (!head) continue;
    const others: { chatId: string; failed: boolean }[] = [];
    for (let j = k + 1; j < timeline.length; j++) {
      const e = timeline[j];
      if (!e) break;
      if (e.kind === 'tool_result') continue;
      const t = e.kind === 'tool_call' ? sendToCall(e.tool, e.toolArgs) : null;
      if (!t || t.message !== head.message || !viewFileResult.has(j)) break;
      if (t.chatId !== head.chatId && !others.some((o) => o.chatId === t.chatId)) {
        others.push({ chatId: t.chatId, failed: viewFileResult.get(j)?.toolIsError === true });
      }
      mergedSends.add(j);
    }
    if (others.length > 0) sendTargets.set(k, others);
  }
  let i = 0;
  while (i < timeline.length) {
    const entry = timeline[i];
    if (!entry) break;
    if (usedByViewFile.has(i) || mergedSends.has(i)) {
      i++;
      continue;
    }
    if (isGroupable(entry)) {
      let end = i;
      let calls = 0;
      for (let j = i; j < timeline.length; j++) {
        const next = timeline[j];
        if (!next || !isGroupable(next)) break;
        if (next.kind === 'tool_call') calls++;
        end = j + 1;
      }
      if (calls > 1) {
        rows.push({
          kind: 'group',
          key: `g-${entry.seq}-${i}`,
          entries: timeline.slice(i, end).filter((_, o) => !usedByViewFile.has(i + o)),
        });
        i = end;
        continue;
      }
      if (entry.kind === 'tool_call') {
        const result = pairedResult(timeline, i);
        if (result) {
          rows.push({ kind: 'entry', key: `${entry.seq}-${i}`, entry, result });
          i += 2;
          continue;
        }
      }
    }
    const fileResult = viewFileResult.get(i);
    if (fileResult) {
      const targets = sendTargets.get(i);
      rows.push({
        kind: 'entry',
        key: `${entry.seq}-${i}`,
        entry,
        result: fileResult,
        ...(targets ? { sendTargets: targets } : {}),
      });
      i++;
      continue;
    }
    rows.push({
      kind: 'entry',
      key: `${entry.seq}-${i}`,
      entry,
    });
    i++;
  }
  return rows;
}

/**
 * Put each stopped or interrupted turn's line after the row holding the entry the turn ended on (by
 * the server's `turnId`, noted when it said so); one with no place in the list closes the transcript.
 * A turn whose cause has no line of its own (completed, failed, cut off) adds nothing.
 */
export function insertTurnEnds(
  rows: TimelineRow[],
  marks: ReadonlyArray<{
    turnId: string;
    cause: TurnEndCause;
    stoppedBy?: StoppedBy;
    anchor: { seq: number; localId?: string } | null;
  }>,
): TimelineRow[] {
  if (marks.length === 0) return rows;
  const holds = (r: TimelineRow, a: { seq: number; localId?: string }): boolean => {
    if (r.kind === 'snooze' || r.kind === 'turnEnd') return false;
    const entries = r.kind === 'group' ? r.entries : [r.entry];
    return entries.some((e) =>
      a.localId !== undefined ? e.localId === a.localId : e.seq === a.seq,
    );
  };
  const after = new Map<number, TimelineRow[]>();
  const tail: TimelineRow[] = [];
  for (const m of marks) {
    const text = turnEndLine(m);
    if (text === null) continue;
    const row: TimelineRow = {
      kind: 'turnEnd',
      key: `turn-end-${m.turnId}`,
      text,
      turnId: m.turnId,
      cause: m.cause,
      ...(m.stoppedBy !== undefined ? { stoppedBy: m.stoppedBy } : {}),
    };
    const at = m.anchor ? rows.findIndex((r) => holds(r, m.anchor!)) : -1;
    if (at < 0) tail.push(row);
    else after.set(at, [...(after.get(at) ?? []), row]);
  }
  const out: TimelineRow[] = [];
  rows.forEach((r, i) => {
    out.push(r, ...(after.get(i) ?? []));
  });
  return [...out, ...tail];
}
