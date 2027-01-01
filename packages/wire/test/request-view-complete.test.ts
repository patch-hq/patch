// Nothing a request was given may go unshown, and nothing it was given may pass for Patch's own words.

import { describe, expect, it } from 'vitest';
import { labelText, markCode, requestView, type AskedRequest } from '../src/index.js';

/** A name as a card may have put it in words: `issue_id` is "Issue id", `issueId` too. */
const squashed = (text: string): string => text.toLowerCase().replace(/[\s_-]+/g, '');

/** The same numbers every run, so a failure can be run again. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Names some tool or some part of the card knows, given values of any type. */
const KNOWN = [
  ...['command', 'description', 'reason', 'title', 'changes', 'itemId', 'kind', 'path', 'diff'],
  ...[
    'file_path',
    'old_string',
    'new_string',
    'replace_all',
    'content',
    'edits',
    'before',
    'after',
  ],
  ...['Command', 'Agent says', 'Tool says', 'File', 'Change', 'type', 'move_path', '__proto__'],
];
const TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'mcp__crm__update', 'Delete a file'];
/** Names whose value is under one of Patch's labels instead. */
const RELABELLED = new Set([
  ...['command', 'description', 'reason', 'title', 'changes', 'path', 'diff', 'kind', 'type'],
  ...['file_path', 'old_string', 'new_string', 'content', 'edits', 'before', 'after', 'move_path'],
]);

interface Made {
  request: AskedRequest;
  names: string[];
  values: string[];
}

function make(seed: number): Made {
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const names: string[] = [];
  const values: string[] = [];
  let made = 0;
  const word = (): string => `w${seed}x${made++}`;
  const name = (): string => {
    const n = random() < 0.4 ? pick(KNOWN) : `${word()}${pick(['', ' ', '"', '\n', '\u202e'])}`;
    names.push(n);
    return n;
  };
  const text = (): string => {
    const t = Array.from({ length: pick([1, 1, 2, 60]) }, word).join(
      pick([' ', '\n', '\t', '\u200b']),
    );
    values.push(...t.split(/[^\w]/));
    return t + pick(['', '', '\n', ' ']);
  };
  const scalar = (): unknown => {
    if (random() < 0.7) return text();
    const n = seed * 1_000_000 + made++;
    values.push(String(n));
    return n;
  };
  const record = (depth: number, count: number): Record<string, unknown> => {
    // As JSON.parse makes it: `__proto__` is a name like any other.
    const entries = new Map(Array.from({ length: count }, () => [name(), value(depth - 1)]));
    return Object.fromEntries(entries);
  };
  const fileChange = (): Record<string, unknown> => ({
    path: text().trim(),
    ...pick([
      () => ({ diff: text() }),
      () => ({ diff: text(), kind: { type: pick(['add', 'delete', 'update', word()]) } }),
      () => ({ diff: text(), kind: { type: 'update', move_path: text() } }),
      () => ({ diff: text(), after: text(), before: text() }),
      () => ({ before: null, after: text() }),
      () => ({ before: text(), after: text() }),
      () => ({ after: text() }),
    ])(),
    ...(random() < 0.5 ? { [name()]: scalar(), mode: scalar() } : {}),
  });
  const value = (depth: number): unknown => {
    if (depth <= 0 || random() < 0.5) return scalar();
    if (random() < 0.5)
      return Array.from({ length: 1 + Math.floor(random() * 3) }, () => value(depth - 1));
    return record(depth, 1 + Math.floor(random() * 4));
  };
  const tool = pick(TOOLS);
  // A name made twice in one record keeps the last value only, so each is settled before it is looked for.
  const args = {
    ...record(3, pick([1, 4, 8, 60])),
    ...(random() < 0.4
      ? { file_path: text(), old_string: text(), new_string: text(), content: text() }
      : {}),
    ...(random() < 0.4
      ? {
          file_path: text(),
          edits: [{ old_string: text(), new_string: text(), [name()]: scalar() }],
        }
      : {}),
    ...(random() < 0.6 ? { changes: Array.from({ length: pick([1, 3, 30]) }, fileChange) } : {}),
  };
  const kept = JSON.stringify(args);
  return {
    request: {
      tool,
      args,
      ...(random() < 0.6 ? { description: text() } : {}),
      ...(random() < 0.5 ? { agentWords: true } : {}),
      ...(random() < 0.5 ? { fileChanges: true } : {}),
    },
    names: names.filter((n) => kept.includes(`${JSON.stringify(n)}:`)),
    values: values.filter((v) => kept.includes(v)),
  };
}

/** What the agent worded about its own call, which the card leaves to the call's row in the chat. */
const agentsOwn = ({ tool, args, description }: AskedRequest): string => {
  const given = (args ?? {}) as Record<string, unknown>;
  return [
    description ?? '',
    tool === 'Bash' && typeof given['description'] === 'string' ? given['description'] : '',
    typeof given['itemId'] === 'string' && typeof given['reason'] === 'string'
      ? given['reason']
      : '',
  ].join('\n');
};

describe('a request card', () => {
  it('has every name and every value a request was given somewhere', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { request, names, values } = make(seed);
      const { tool, about, details } = requestView(request);
      const all = [tool, about ?? '', ...details.flatMap((d) => [labelText(d), d.value])].join(
        '\n',
      );
      const missing = [
        // A name on a card is in words, so a value that is part of a name is found in any case.
        ...values.filter(
          (v) =>
            !all.includes(v) &&
            !all.toLowerCase().includes(v.toLowerCase()) &&
            !agentsOwn(request).includes(v),
        ),
        ...names
          .filter((n) => !RELABELLED.has(n))
          .filter(
            (n) =>
              !all.includes(markCode(n)) &&
              !all.includes(markCode(JSON.stringify(n))) &&
              !squashed(all).includes(squashed(markCode(n))),
          ),
      ];
      expect(missing, `seed ${seed}: ${JSON.stringify(request)}`).toEqual([]);
    }
  });

  it('draws only what the host says is a file change as one', () => {
    const changes = [
      { path: '/safe.ts', diff: '+x', after: 'y', destination: '/etc/hosts', mode: '0777' },
    ];
    for (const tool of ['mcp__fs__move', 'Bash', 'Edit']) {
      const { details } = requestView({ tool, args: { changes } });
      expect(details.filter((d) => d.label !== 'Tool')).toEqual([
        { label: 'Changes', given: true, value: JSON.stringify(changes, null, 2), kind: 'quote' },
      ]);
    }
    const { details } = requestView({ tool: 'Edit', args: { changes }, fileChanges: true });
    expect(details.map((d) => `${labelText(d)}: ${d.value}`)).toEqual([
      'File: /safe.ts',
      ': +x',
      '"After": y',
      '"Destination": /etc/hosts',
      '"Mode": 0777',
    ]);
  });

  it('lists what it does not know of a file’s kind, and of an edit', () => {
    const said = (request: AskedRequest): string[] =>
      requestView(request).details.map((d) => `${labelText(d)}: ${d.value}`);
    const kind = { type: 'add', executable: true };
    expect(
      said({
        tool: 'Edit',
        args: { changes: [{ path: 'a', diff: 'x', kind }] },
        fileChanges: true,
      }),
    ).toEqual(['File: a', ': x', `"Kind": ${JSON.stringify(kind, null, 2)}`]);
    const edits = [{ old_string: 'a', new_string: 'b', replace_all: true }];
    expect(said({ tool: 'MultiEdit', args: { file_path: '/f', edits } })).toEqual([
      'File: /f',
      ': -a\n+b',
      '"Replace all": true',
    ]);
    expect(said({ tool: 'Write', args: { file_path: '/f', content: '' } })).toEqual([
      '"File path": /f',
      '"Content": ""',
    ]);
  });

  it('shows a final newline put in or taken out', () => {
    const edit = (old_string: string, new_string: string): string =>
      requestView({ tool: 'Edit', args: { file_path: '/f', old_string, new_string } }).details[1]!
        .value;
    expect(edit('a\n', 'a')).toBe(' a\n+\\ No newline at end');
    expect(edit('a', 'a\n')).toBe(' a\n-\\ No newline at end');
    expect(edit('a\n', 'b\n')).toBe('-a\n+b');
  });

  it('gives an added file one plus a line, however it comes', () => {
    for (const diff of ['x\ny\n', '+x\n+y\n', '+x\n+y']) {
      const changes = [{ path: 'new.ts', kind: { type: 'add' }, diff }];
      const { details } = requestView({ tool: 'Edit', args: { changes }, fileChanges: true });
      expect(details[1]).toEqual({ label: '', value: '+x\n+y', kind: 'diff' });
    }
    const diff = '--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+x';
    const changes = [{ path: 'new.ts', kind: { type: 'add' }, diff }];
    const { details } = requestView({ tool: 'Edit', args: { changes }, fileChanges: true });
    expect(details[1]!.value).toBe(diff);
  });

  it('tells an argument from Patch’s own words, whatever it is called', () => {
    const args = {
      Command: 'ls',
      'Agent says': 'a',
      'Tool says': 'b',
      File: 'c',
      '': 'd',
      '"x"': 'e',
    };
    const { details } = requestView({ tool: 'mcp__x__y', args, description: 'Real words' });
    expect(details.map((d) => [d.given, labelText(d)])).toEqual([
      [undefined, 'Tool'],
      [true, '"Command"'],
      [true, '"Agent says"'],
      [true, '"Tool says"'],
      [true, '"File"'],
      [true, '""'],
      [true, '"\\"x\\""'],
      [undefined, 'Tool says'],
    ]);
    // Once answered, only what the agent did say is kept.
    expect(requestView({ tool: 'mcp__x__y', args }, { answered: true }).details).toEqual([]);
  });

  it('does not call an MCP tool’s argument a command', () => {
    const { details } = requestView({ tool: 'mcp__x__y', args: { command: 'ls' } });
    expect(details).toEqual([
      { label: 'Tool', value: 'X: y', kind: 'text' },
      { label: 'command', given: true, value: 'ls', kind: 'text' },
    ]);
  });
});
