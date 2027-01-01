// The card for an ordinary approval (spec/14 § Main chat panel — Permission prompts), as every app draws it: what the
// tool was given, one way for every tool, and all of it. It is text an agent or a tool chose, so an app draws it as
// plain text, with every hidden character marked.

import type { AccessCard } from './access/card.js';
import { ASK_USER_QUESTION, parseAskUserQuestion } from './ask-user-question.js';
import { unifiedLines, type DiffLine } from './diff-lines.js';
import { SCREEN_CONTROL_TOOL } from './screen-control.js';
import { markHidden, type Detail } from './sensitive/card.js';

export interface CardDetail {
  label: string;
  /** `label` is an argument's own name, which an agent or a tool chose, and not one of Patch's words. */
  given?: true;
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
  /** `args.changes` is the change to files the agent's program reported, and not an argument that looks like one. */
  fileChanges?: boolean | undefined;
  /** A request for agent access: its card. For Patch's own, the card holds all there is to show; for an agent's own tool it names the request and the arguments hold the rest. */
  access?: AccessCard | undefined;
}

export interface RequestView {
  tool: string;
  /** What the app or the provider says about the request; never the agent's words. */
  about?: string;
  details: readonly CardDetail[];
}

export const AGENT_SAYS = 'Agent says';
export const TOOL_SAYS = 'Tool says';

/** The label where its style cannot show whose word it is: an argument's own name is in quotes. */
export const labelText = ({ label, given }: CardDetail): string =>
  given && !label.startsWith('"') ? `"${label}"` : label;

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
  label,
  value: markCode(value),
  kind,
});

const pathOf = (label: string, path: string): CardDetail =>
  shown(label, path, path.length > 1000 ? 'quote' : 'path');

/** A value under one of Patch's labels. */
function valueOf(label: string, value: unknown): CardDetail {
  const text =
    typeof value === 'string' && value !== '' ? value : (JSON.stringify(value, null, 2) ?? '');
  return shown(label, text, boxed(text) ? 'quote' : 'text');
}

/** A tool an MCP server offers, as `mcp__<server>__<tool>` names it, in the words a person knows it by. */
export function connectedToolOf(
  tool: string,
): { server: string; action: string; name: string } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return undefined;
  const words = (name: string) => name.replace(/[_-]+/g, ' ').trim();
  const server = words(m[1]!);
  return {
    server: server.charAt(0).toUpperCase() + server.slice(1),
    action: words(m[2]!),
    name: m[1]!,
  };
}

/** Patch's own labels on a card, which an argument must not be read as. */
const OWN_LABELS = new Set([
  'Tool',
  'File',
  'New file',
  'Deleted file',
  'Moved to',
  'Page',
  'Input',
  'Command',
  'Change',
]);

/**
 * An argument by its own name, in words: `issue_id` is "Issue id". A name that is not a plain word, or that would
 * read as one of Patch's own labels, or as another argument, is as JSON writes it, so it is seen where it ends.
 */
const argument = (
  name: string,
  value: unknown,
  taken: ReadonlySet<string> = new Set(),
): CardDetail => {
  const plain = /^[A-Za-z][A-Za-z0-9]*([_-][A-Za-z0-9]+)*$/.test(name);
  const words = plain
    ? name
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
    : '';
  const readable = words.charAt(0).toUpperCase() + words.slice(1);
  const reads = plain && !OWN_LABELS.has(readable) && !taken.has(readable);
  const label = reads ? readable : /^[^\s"]+$/.test(name) ? name : JSON.stringify(name);
  return { ...valueOf(markHidden(label), value), given: true };
};

/** What of a record is not drawn some other way. */
const others = (record: Args, drawn: readonly string[]): CardDetail[] =>
  Object.keys(record)
    .filter((key) => !drawn.includes(key) && record[key] !== undefined)
    .map((key) => argument(key, record[key]));

/** Where only one of two texts ends its last line, that is a change too. */
const unended = (text: string, other: string): string =>
  text !== '' && !text.endsWith('\n') && other.endsWith('\n')
    ? `${text}\n\\ No newline at end`
    : text;

const SIGN: Record<DiffLine['kind'], string> = { add: '+', del: '-', context: ' ' };
const diffText = (before: string, after: string): string =>
  unifiedLines(unended(before, after), unended(after, before))
    .map((l) => SIGN[l.kind] + l.text)
    .join('\n');

const changeRow = (text: string): CardDetail[] => (text === '' ? [] : [shown('', text, 'diff')]);

const UNIFIED = /^(--- .*\n\+\+\+ .*\n)?@@ -\d/;

/** A new or deleted file comes as its text, or as a diff already. */
function wholeFile(type: 'add' | 'delete', text: string): string {
  if (UNIFIED.test(text)) return text;
  if (type === 'delete') return diffText(text, '');
  const lines = text.replace(/\n$/, '').split('\n');
  return lines.every((line) => line.startsWith('+')) ? lines.join('\n') : diffText('', text);
}

const FILE_LABEL = { add: 'New file', delete: 'Deleted file', update: 'File' };

interface CodexKind {
  type: keyof typeof FILE_LABEL;
  move_path?: string | null;
}

/** All of `kind` is something the card can say. */
const isCodexKind = (kind: unknown): kind is CodexKind =>
  isRecord(kind) &&
  Object.keys(kind).every((key) => key === 'type' || key === 'move_path') &&
  typeof kind['type'] === 'string' &&
  Object.hasOwn(FILE_LABEL, kind['type']) &&
  kind['move_path'] !== '' &&
  ['string', 'undefined'].includes(typeof (kind['move_path'] ?? undefined));

/** One file as the agent's program reported it; null when it is in neither of the shapes known. */
function fileRows(file: unknown): CardDetail[] | null {
  if (!isRecord(file) || typeof file['path'] !== 'string') return null;
  const { path, diff, kind, before, after } = file;
  // Codex.
  if (typeof diff === 'string') {
    const known = isCodexKind(kind) ? kind : undefined;
    const type = known?.type ?? 'update';
    return [
      pathOf(FILE_LABEL[type], path),
      ...(known?.move_path ? [pathOf('Moved to', known.move_path)] : []),
      ...changeRow(type === 'update' ? diff : wholeFile(type, diff)),
      ...others(file, ['path', 'diff', ...(known ? ['kind'] : [])]),
    ];
  }
  // ACP.
  if (typeof after === 'string' && (before === null || typeof before === 'string')) {
    return [
      pathOf(before === null ? 'New file' : 'File', path),
      ...changeRow(diffText(before ?? '', after)),
      ...others(file, ['path', 'before', 'after']),
    ];
  }
  return null;
}

/** Every file reported, or null when one of them is in no shape known: then they are listed as they came. */
function reportedFiles(files: unknown): CardDetail[] | null {
  if (!Array.isArray(files) || files.length === 0) return null;
  const rows = files.map(fileRows);
  if (!rows.every((r) => r !== null)) return null;
  const rest = rows.slice(MAX_FILES).flat();
  const listed = rows.slice(0, MAX_FILES).flat();
  if (rest.length === 0) return listed;
  const text = rest
    .map((d) => (d.kind === 'diff' ? d.value : `${labelText(d)}: ${d.value}`))
    .join('\n');
  return [...listed, shown(`${files.length - MAX_FILES} more files`, text, 'diff')];
}

/** The files a request changes, and the arguments that say so. */
function changes(
  { tool, fileChanges }: AskedRequest,
  args: Args,
  drawn: boolean,
): { rows: CardDetail[]; from: string[] } | null {
  const reported = fileChanges === true ? reportedFiles(args['changes']) : null;
  if (reported) return { rows: reported, from: ['changes'] };
  const { file_path: path, old_string: before, new_string: after, content, edits } = args;
  if (typeof path !== 'string') return null;
  const file = pathOf('File', path);
  if (tool === 'Edit' && typeof before === 'string' && typeof after === 'string') {
    return {
      rows: [file, ...(drawn ? [] : changeRow(diffText(before, after)))],
      from: [
        'file_path',
        'old_string',
        'new_string',
        ...(args['replace_all'] === false ? ['replace_all'] : []),
      ],
    };
  }
  if (tool === 'Write' && typeof content === 'string' && content !== '') {
    return {
      rows: [file, ...(drawn ? [] : changeRow(diffText('', content)))],
      from: ['file_path', 'content'],
    };
  }
  const isEdit = (e: unknown): e is Args & { old_string: string; new_string: string } =>
    isRecord(e) && typeof e['old_string'] === 'string' && typeof e['new_string'] === 'string';
  if (tool === 'MultiEdit' && Array.isArray(edits) && edits.length > 0 && edits.every(isEdit)) {
    return {
      rows: [
        file,
        ...edits.flatMap((e) => [
          ...changeRow(diffText(e.old_string, e.new_string)),
          ...others(e, ['old_string', 'new_string']),
        ]),
      ],
      from: ['file_path', 'edits'],
    };
  }
  return null;
}

/** All that `AskUserQuestion` takes. */
const QUESTION_ARGS = new Set(['questions', 'answers', 'annotations', 'metadata']);

/**
 * The card a request is drawn on. The `screen` and `question` cards do not list what a tool was given, and an agent
 * may word its tool's name, so a request by such a name that says anything more is drawn as any other. A question that
 * cannot be read stays one: its card offers only Cancel.
 */
export function requestCard(request: AskedRequest): 'screen' | 'question' | 'request' {
  const { tool, args, description, agentWords } = request;
  const given = isRecord(args) ? Object.keys(args) : [];
  if (agentWords) return 'request';
  // Patch always says whose screen it is; an agent that names no words of its own gives none.
  if (tool === SCREEN_CONTROL_TOOL && description && given.length === 0) return 'screen';
  if (tool !== ASK_USER_QUESTION) return 'request';
  const whole = given.every((name) => QUESTION_ARGS.has(name));
  return whole || parseAskUserQuestion(args) === null ? 'question' : 'request';
}

/**
 * What a request card says, the one function every app draws it from: a request of Patch's own is its card's
 * details, and an agent's own tool is what it was given. `diffDrawn`: the app shows the change itself, on the file as it is now. `answered`: only
 * what ran is kept, and why the agent asked; the call's own row holds the rest.
 */
export function requestView(
  request: AskedRequest,
  { diffDrawn = false, answered = false } = {},
): RequestView {
  const { access } = request;
  if (access !== undefined && access.group !== 'files') {
    return { tool: access.title, details: answered ? [] : access.details };
  }
  const view = toolView(request, { diffDrawn, answered });
  return access === undefined ? view : { ...view, tool: access.title };
}

function toolView(
  request: AskedRequest,
  { diffDrawn, answered }: { diffDrawn: boolean; answered: boolean },
): RequestView {
  const tool = request.tool ?? 'Tool';
  const given = request.args;
  const args = isRecord(given) ? given : {};
  const changed = changes(request, args, diffDrawn);
  const rows = changed?.rows ?? [];
  const left = { ...args };
  for (const name of changed?.from ?? []) delete left[name];

  // To an MCP server's tool a command is whatever that tool makes of it.
  const command = tool.startsWith('mcp__') ? undefined : left['command'];
  if (typeof command === 'string' && command !== '') {
    rows.push(shown('', command, 'command'));
    delete left['command'];
  }

  const says: CardDetail[] = [];
  const about = request.description?.trim() ?? '';
  // What the agent worded is not on the card: the call's own row in the chat shows it. A computer from before
  // `agentWords` sends the agent's words as the description too.
  const said =
    request.agentWords === true ||
    (tool === 'Bash' && about === String(args['description'] ?? '').trim()) ||
    (typeof args['itemId'] === 'string' && about === String(args['reason'] ?? '').trim());
  if (tool === 'Bash' && typeof left['description'] === 'string') delete left['description'];
  if (said && typeof args['itemId'] === 'string' && typeof left['reason'] === 'string')
    delete left['reason'];

  const connected = connectedToolOf(tool);
  if (connected) rows.unshift(shown('Tool', `${connected.server}: ${connected.action}`, 'text'));

  const names = Object.keys(left).filter((name) => left[name] !== undefined);
  const taken = new Set(rows.map((r) => r.label));
  rows.push(
    ...names.slice(0, MAX_ARGUMENTS).map((name) => {
      const row = argument(name, left[name], taken);
      taken.add(row.label);
      return row;
    }),
  );
  if (names.length > MAX_ARGUMENTS) {
    const more = names.slice(MAX_ARGUMENTS);
    rows.push(
      valueOf(`${more.length} more`, Object.fromEntries(more.map((name) => [name, left[name]]))),
    );
  }
  if (!isRecord(given) && given !== undefined && given !== null) rows.push(valueOf('Input', given));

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
      (d) => !answered || d.kind === 'command' || (d.label === AGENT_SAYS && !d.given),
    ),
  };
}
