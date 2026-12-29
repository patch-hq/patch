// The card for an ordinary approval (spec/14 § Main chat panel — Permission prompts), as every app draws it: what the
// tool was given, one way for every tool. All of it is text an agent or a tool chose, so an app draws it as plain
// text, with every hidden character marked.

import { markHidden, type Detail } from '@patch/wire';
import type { ChatEventEntry } from '../chat/types.js';
import { unifiedLines, type DiffLine } from './diffLines.js';

export interface CardDetail {
  label: string;
  value: string;
  /** `command` is a quote in the code font; `diff` one whose lines start with `+`, `-` or a space. */
  kind: Detail['kind'] | 'command' | 'diff';
}

export interface AskedRequest {
  tool: string | undefined;
  args?: unknown;
  description?: string | undefined;
  /** The description is the agent's own words. */
  agentWords?: boolean | undefined;
}

export interface RequestView {
  tool: string;
  /** What the app or the provider says about the request; never the agent's words. */
  about?: string;
  details: readonly CardDetail[];
}

/** A request in the transcript, as `requestView` takes it. */
export const askedOf = (entry: ChatEventEntry): AskedRequest => ({
  tool: entry.tool,
  args: entry.toolArgs,
  description: entry.permissionDescription,
  agentWords: entry.permissionAgentWords,
});

export const AGENT_SAYS = 'Agent says';
export const TOOL_SAYS = 'Tool says';

/** Longer than this is read in a box of its own. */
const MAX_LINE_CHARS = 200;
/** Past these, what is left of the arguments or files is one text. */
const MAX_ARGUMENTS = 40;
const MAX_FILES = 20;

type Args = Record<string, unknown>;

const isRecord = (v: unknown): v is Args =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const boxed = (value: string): boolean => value.length > MAX_LINE_CHARS || value.includes('\n');

/** Text as shown: hidden characters marked, and tabs kept, as they are part of code. */
export const markCode = (text: string): string => text.split('\t').map(markHidden).join('\t');

const shown = (label: string, value: string, kind: CardDetail['kind']): CardDetail => ({
  label: markHidden(label).replace(/\s+/g, ' '),
  value: markCode(value),
  kind,
});

const pathOf = (label: string, path: string): CardDetail =>
  shown(label, path, path.length > 1000 ? 'quote' : 'path');

function argument(name: string, value: unknown): CardDetail {
  const text =
    typeof value === 'string' && value !== '' ? value : (JSON.stringify(value, null, 2) ?? '');
  return shown(name, text, boxed(text) ? 'quote' : 'text');
}

const SIGN: Record<DiffLine['kind'], string> = { add: '+', del: '-', context: ' ' };
const diffText = (before: string, after: string): string =>
  unifiedLines(before, after)
    .map((l) => SIGN[l.kind] + l.text)
    .join('\n');

/** One file as an agent says it would change it. */
type FileChange = { path: string } & (
  | { diff: string; kind?: { type?: string; move_path?: string | null } }
  | { before: string | null; after: string }
);

const isFileChange = (v: unknown): v is FileChange =>
  isRecord(v) &&
  typeof v['path'] === 'string' &&
  (typeof v['diff'] === 'string' || typeof v['after'] === 'string');

/** Codex's diff of a new or deleted file is the file's text. */
function changeText(change: FileChange): [label: string, text: string] {
  if ('after' in change) {
    const { before, after } = change;
    return [before === null ? 'New file' : 'File', diffText(before ?? '', after)];
  }
  if (change.kind?.type === 'add') return ['New file', diffText('', change.diff)];
  if (change.kind?.type === 'delete') return ['Deleted file', diffText(change.diff, '')];
  return ['File', change.diff];
}

function fileChange(change: FileChange): CardDetail[] {
  const [label, text] = changeText(change);
  const movedTo = 'kind' in change ? change.kind?.move_path : undefined;
  return [
    pathOf(label, change.path),
    ...(movedTo ? [pathOf('Moved to', movedTo)] : []),
    ...(text === '' ? [] : [shown('Change', text, 'diff')]),
  ];
}

/** The files a request changes, and the arguments that say so. */
function changes(
  tool: string,
  args: Args,
  drawn: boolean,
): { rows: CardDetail[]; from: string[] } | null {
  const files = args['changes'];
  if (Array.isArray(files) && files.length > 0 && files.every(isFileChange)) {
    const rest = files.slice(MAX_FILES).flatMap(fileChange);
    return {
      rows: [
        ...files.slice(0, MAX_FILES).flatMap(fileChange),
        ...(rest.length === 0
          ? []
          : [
              shown(
                `${files.length - MAX_FILES} more files`,
                rest
                  .map((d) => (d.kind === 'diff' ? d.value : `${d.label}: ${d.value}`))
                  .join('\n'),
                'diff',
              ),
            ]),
      ],
      from: ['changes'],
    };
  }
  const { file_path: path, old_string: before, new_string: after, content, edits } = args;
  if (typeof path !== 'string') return null;
  const file = pathOf('File', path);
  const change = (from: string, to: string): CardDetail =>
    shown('Change', diffText(from, to), 'diff');
  if (tool === 'Edit' && typeof before === 'string' && typeof after === 'string') {
    return {
      rows: [file, ...(drawn ? [] : [change(before, after)])],
      from: [
        'file_path',
        'old_string',
        'new_string',
        ...(args['replace_all'] === true ? [] : ['replace_all']),
      ],
    };
  }
  if (tool === 'Write' && typeof content === 'string') {
    return {
      rows: [file, ...(drawn ? [] : [change('', content)])],
      from: ['file_path', 'content'],
    };
  }
  const isEdit = (e: unknown): e is { old_string: string; new_string: string } =>
    isRecord(e) && typeof e['old_string'] === 'string' && typeof e['new_string'] === 'string';
  if (tool === 'MultiEdit' && Array.isArray(edits) && edits.every(isEdit)) {
    return {
      rows: [file, ...edits.map((e) => change(e.old_string, e.new_string))],
      from: ['file_path', 'edits'],
    };
  }
  return null;
}

/**
 * What a request card says. `diffDrawn`: the app shows the change itself, on the file as it is now. `answered`: only
 * what ran is kept, and why the agent asked; the call's own row holds the rest.
 */
export function requestView(
  request: AskedRequest,
  { diffDrawn = false, answered = false } = {},
): RequestView {
  const tool = request.tool ?? 'Tool';
  const given = request.args;
  const args = isRecord(given) ? given : {};
  const changed = changes(tool, args, diffDrawn);
  const rows = changed?.rows ?? [];
  const left = { ...args };
  for (const name of changed?.from ?? []) delete left[name];

  const command = left['command'];
  if (typeof command === 'string' && command !== '') {
    rows.push(shown('Command', command, 'command'));
    delete left['command'];
  }

  const says: CardDetail[] = [];
  const agentSaid = (words: unknown): void => {
    if (typeof words === 'string' && words !== '') says.push(shown(AGENT_SAYS, words, 'quote'));
  };
  const about = request.description?.trim() ?? '';
  // A computer from before `agentWords` sends the agent's words as the description too.
  const said =
    request.agentWords === true ||
    (tool === 'Bash' && about === String(args['description'] ?? '').trim()) ||
    (typeof args['itemId'] === 'string' && about === String(args['reason'] ?? '').trim());
  if (said) {
    for (const name of ['reason', 'title']) {
      if (typeof left[name] === 'string' && left[name].trim() === about) delete left[name];
    }
  }
  const own = tool === 'Bash' ? left['description'] : undefined;
  if (typeof own === 'string') {
    agentSaid(own);
    delete left['description'];
  }
  if (said && !(typeof own === 'string' && own.trim() === about)) agentSaid(about);

  const names = Object.keys(left).filter((name) => left[name] !== undefined);
  rows.push(...names.slice(0, MAX_ARGUMENTS).map((name) => argument(name, left[name])));
  if (names.length > MAX_ARGUMENTS) {
    const more = names.slice(MAX_ARGUMENTS);
    rows.push(
      argument(`${more.length} more`, Object.fromEntries(more.map((name) => [name, left[name]]))),
    );
  }
  if (!isRecord(given) && given !== undefined && given !== null)
    rows.push(argument('Input', given));

  const plain =
    !said && about !== '' && about !== (typeof command === 'string' ? command.trim() : '');
  const fromTool = plain && tool.startsWith('mcp__');
  if (fromTool) says.push(shown(TOOL_SAYS, about, 'quote'));
  else if (plain && boxed(about)) says.push(shown('About', about, 'quote'));
  return {
    // An agent that names no tool gives its own words as the name.
    tool: said && about === tool ? 'Tool call' : markHidden(tool),
    ...(plain && !fromTool && !boxed(about) ? { about: markHidden(about) } : {}),
    details: [...rows, ...says].filter(
      (d) => !answered || d.kind === 'command' || d.label === AGENT_SAYS,
    ),
  };
}
