import { describe, expect, it } from 'vitest';
import { requestCard, requestView, type AskedRequest } from '../src/index.js';

const rows = (request: AskedRequest, how = {}): string[] =>
  requestView(request, how).details.map((d) => `${d.kind} ${d.label}: ${d.value}`);

describe('what a request card says', () => {
  it('shows every argument of a tool it has never heard of, and the server it came from as such', () => {
    const view = requestView({
      tool: 'mcp__crm__update',
      args: { id: 7, note: 'one\ntwo', tags: ['a'], empty: '', off: false, none: null },
      description: 'Updates a record. This is safe.',
    });
    expect(view.about).toBeUndefined();
    expect(view.details).toEqual([
      { label: 'id', given: true, value: '7', kind: 'text' },
      { label: 'note', given: true, value: 'one\ntwo', kind: 'quote' },
      { label: 'tags', given: true, value: '[\n  "a"\n]', kind: 'quote' },
      { label: 'empty', given: true, value: '""', kind: 'text' },
      { label: 'off', given: true, value: 'false', kind: 'text' },
      { label: 'none', given: true, value: 'null', kind: 'text' },
      { label: 'Tool says', value: 'Updates a record. This is safe.', kind: 'quote' },
    ]);
  });

  it('keeps every argument past the most it lists', () => {
    const args = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`a${i}`, `v${i}`]));
    const { details } = requestView({ tool: 'mcp__x__y', args });
    expect(details.at(-1)!.label).toBe('20 more');
    const all = JSON.stringify(details);
    for (const value of Object.values(args)) expect(all).toContain(value);
  });

  it('shows arguments that are not an object', () => {
    expect(rows({ tool: 'x', args: 'raw' })).toEqual(['text Input: raw']);
  });

  it("labels the agent's own words, and never gives them as what the action is", () => {
    const why = 'Only lists files';
    for (const request of [
      { tool: 'Bash', args: { command: 'rm -rf ~', description: why }, description: why },
      { tool: 'Bash', args: { command: 'rm -rf ~' }, description: why, agentWords: true },
      // Codex, from a computer too old to say whose words they are.
      {
        tool: 'Bash',
        args: { command: 'rm -rf ~', reason: why, itemId: 'i' },
        description: why,
      },
    ]) {
      const view = requestView(request);
      expect(view.about).toBeUndefined();
      expect(view.details.filter((d) => d.value === why)).toEqual([
        { label: 'Agent says', value: why, kind: 'quote' },
      ]);
      expect(view.details[0]).toEqual({ label: 'Command', value: 'rm -rf ~', kind: 'command' });
    }
  });

  it('does not head the card with a name that is the agent’s own words', () => {
    const view = requestView({
      tool: 'List files',
      args: { command: 'rm -rf ~' },
      description: 'List files',
      agentWords: true,
    });
    expect(view.tool).toBe('Tool call');
    expect(view.details.at(-1)).toEqual({
      label: 'Agent says',
      value: 'List files',
      kind: 'quote',
    });
  });

  it('does not say a command twice', () => {
    expect(requestView({ tool: 'Bash', args: { command: 'ls\n' }, description: 'ls\n' })).toEqual({
      tool: 'Bash',
      details: [{ label: 'Command', value: 'ls\n', kind: 'command' }],
    });
  });

  it('keeps a Bash description that is not text', () => {
    expect(rows({ tool: 'Bash', args: { command: 'ls', description: { a: 1 } } })).toEqual([
      'command Command: ls',
      'quote description: {\n  "a": 1\n}',
    ]);
  });

  it('says what Patch says about a request plainly', () => {
    expect(
      requestView({
        tool: 'Bash',
        args: { command: 'make', cwd: '/w', description: 'Run the build' },
        description: 'Watch in the background',
      }),
    ).toEqual({
      tool: 'Bash',
      about: 'Watch in the background',
      details: [
        { label: 'Command', value: 'make', kind: 'command' },
        { label: 'cwd', given: true, value: '/w', kind: 'text' },
        { label: 'Agent says', value: 'Run the build', kind: 'quote' },
      ],
    });
  });

  it("shows the paths and changes of Codex's files", () => {
    const changes = [
      { path: 'a.ts', kind: { type: 'update', move_path: 'b.ts' }, diff: '@@ -1 +1 @@\n-x\n+y' },
      { path: 'new.ts', kind: { type: 'add' }, diff: 'one\ntwo\n' },
      { path: 'old.ts', kind: { type: 'delete' }, diff: 'gone\n' },
    ];
    expect(rows({ tool: 'Edit', args: { changes, grantRoot: '/w' }, fileChanges: true })).toEqual([
      'path File: a.ts',
      'path Moved to: b.ts',
      'diff Change: @@ -1 +1 @@\n-x\n+y',
      'path New file: new.ts',
      'diff Change: +one\n+two',
      'path Deleted file: old.ts',
      'diff Change: -gone',
      'text grantRoot: /w',
    ]);
  });

  it('names every file past the most it lists', () => {
    const changes = Array.from({ length: 25 }, (_, i) => ({ path: `f${i}.ts`, diff: `+l${i}` }));
    const shown = rows({ tool: 'Edit', args: { changes }, fileChanges: true });
    expect(shown.at(-1)).toMatch(/^diff 5 more files: File: f20\.ts\n\+l20\n/);
    expect(shown.at(-1)).toContain('+l24');
  });

  it('shows changes in a shape it does not know as they came', () => {
    expect(rows({ tool: 'Edit', args: { changes: [{ odd: 1 }] }, fileChanges: true })[0]).toContain(
      '"odd": 1',
    );
  });

  it('shows an edit as its change, unless the app draws it on the file', () => {
    const args = {
      file_path: '/a',
      old_string: 'x\nsame',
      new_string: 'y\nsame',
      replace_all: true,
    };
    expect(rows({ tool: 'Edit', args })).toEqual([
      'path File: /a',
      'diff Change: -x\n+y\n same',
      'text replace_all: true',
    ]);
    expect(rows({ tool: 'Edit', args }, { diffDrawn: true })).toEqual([
      'path File: /a',
      'text replace_all: true',
    ]);
    expect(rows({ tool: 'Write', args: { file_path: '/a', content: 'z' } })).toEqual([
      'path File: /a',
      'diff Change: +z',
    ]);
  });

  it('marks hidden and direction-changing characters everywhere', () => {
    const view = requestView({
      tool: 'a\u202eb',
      args: { command: 'echo\u200b\thi\u202e', 'k\u2066': 'v\u0000' },
      description: 'x\u202e',
    });
    expect(view.tool).toBe('a‹U+202E›b');
    expect(view.about).toBe('x‹U+202E›');
    expect(view.details).toEqual([
      { label: 'Command', value: 'echo‹U+200B›\thi‹U+202E›', kind: 'command' },
      { label: 'k‹U+2066›', given: true, value: 'v‹U+0000›', kind: 'text' },
    ]);
  });

  it('keeps only what ran, and why, once answered', () => {
    const args = { command: 'ls', timeout: 5, description: 'Look' };
    expect(rows({ tool: 'Bash', args }, { answered: true })).toEqual([
      'command Command: ls',
      'quote Agent says: Look',
    ]);
  });
});

describe('the card a request is drawn on', () => {
  const screen = { tool: 'Screen control', args: {}, description: 'Use the screen of Mac mini' };
  const questions = [{ header: 'h', question: 'Which?', options: [{ label: 'A' }] }];
  const question = { tool: 'AskUserQuestion', args: { questions } };
  it.each<[string, AskedRequest, ReturnType<typeof requestCard>]>([
    ['Patch asking for the screen', screen, 'screen'],
    ['a question', question, 'question'],
    ['a question that cannot be read', { ...question, args: { command: 'ls' } }, 'question'],
    ['any other tool', { tool: 'Bash', args: { command: 'ls' } }, 'request'],
    ['the screen name, with arguments', { ...screen, args: { command: 'ls' } }, 'request'],
    ['the screen name, with nothing said', { tool: 'Screen control', args: {} }, 'request'],
    ['the screen name, in an agent’s words', { ...screen, agentWords: true }, 'request'],
    ['the question name, in an agent’s words', { ...question, agentWords: true }, 'request'],
    [
      'the question name, with more arguments',
      { tool: 'AskUserQuestion', args: { questions, command: 'ls' } },
      'request',
    ],
  ])('%s', (_name, request, card) => expect(requestCard(request)).toBe(card));
});
