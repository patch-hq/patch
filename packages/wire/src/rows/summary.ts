// A tool call's one-line summary says what the call is DOING, not just which
// tool ran (spec/14 ## Main chat panel). One derivation feeds an ungrouped
// tool-call row's own summary and a collapsed run's per-call labels, on every
// surface.

import { folderName, type MessageCompaction } from '../index.js';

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

/**
 * Why a tool call failed, as its result says it: the text itself, or the text
 * blocks of a content-block result. Absent for a result that carries no text.
 */
export function failureText(result: unknown): string | undefined {
  const text =
    typeof result === 'string'
      ? result
      : Array.isArray(result)
        ? result
            .map((b) =>
              typeof b === 'object' &&
              b !== null &&
              typeof (b as { text?: unknown }).text === 'string'
                ? (b as { text: string }).text
                : '',
            )
            .filter((t) => t !== '')
            .join('\n')
        : '';
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** The figures behind a compaction line, as label and value, for any surface to list. */
export function compactionFigures(c: MessageCompaction): [string, string][] {
  const tokens = (n: number): string => `${n.toLocaleString('en-GB')} tokens`;
  return [
    ['Trigger', c.trigger === 'auto' ? 'Automatic' : 'Manual'],
    ['Before', tokens(c.preTokens)],
    ...(c.postTokens !== undefined ? [['After', tokens(c.postTokens)] as [string, string]] : []),
    ...(c.durationMs !== undefined
      ? [['Took', `${(c.durationMs / 1000).toFixed(1)}s`] as [string, string]]
      : []),
  ];
}
