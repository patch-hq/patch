// spec/15 ## Chat detail — mobile's tool rows follow web's rules: a summary
// that says what the call is doing, and consecutive runs collapsed to one row.
// src/lib/toolSummary.ts is a deliberate mirror of the web module, so these
// mirror the web tests too — a rule that changes on one surface has to change
// on both.

import { describe, it, expect } from 'vitest';
import { toolSource } from '@patch/wire';
import {
  toolCallSummary,
  toolRunNarrative,
  groupToolRuns,
  pairedResult,
} from '../src/lib/toolSummary';
import type { ChatEventEntry } from '../src/stores/chatStore';

const call = (seq: number, tool: string, toolArgs?: unknown, callId?: string): ChatEventEntry =>
  ({ seq, kind: 'tool_call', tool, toolArgs, callId, at: seq }) as ChatEventEntry;
const result = (seq: number, tool: string, callId?: string): ChatEventEntry =>
  ({ seq, kind: 'tool_result', tool, toolResult: { ok: true }, callId, at: seq }) as ChatEventEntry;
const message = (seq: number): ChatEventEntry =>
  ({ seq, kind: 'message', role: 'assistant', content: 'hi', at: seq }) as ChatEventEntry;

// Todoist 9 Oct 2026: tool rows show "Bash" + the description in code font; the
// user wants a plain list of "Doing x". No tool id may lead the row.
describe('toolCallSummary — plain language, no tool id', () => {
  it('never starts a row with the tool id', () => {
    const calls: [string, Record<string, unknown>][] = [
      ['Bash', { command: 'ls', description: 'List the files' }],
      ['Bash', { command: 'ls' }],
      ['Read', { file_path: 'a.ts' }],
      ['Grep', { pattern: 'x' }],
      ['Glob', { pattern: '*.ts' }],
      ['WebFetch', { url: 'https://e.com' }],
      ['WebSearch', { query: 'q' }],
      ['Task', { subagent_type: 'Explore' }],
      ['Skill', { skill: 'plant' }],
      ['TodoWrite', {}],
      ['mcp__playwright__browser_click', {}],
    ];
    for (const [tool, args] of calls) {
      const text = toolCallSummary(tool, args);
      expect(text.startsWith(`${tool} `), text).toBe(false);
      expect(text).toMatch(/^[A-Z]/);
    }
    expect(toolCallSummary('Bash', { description: 'list the files' })).toBe('List the files');
    expect(toolCallSummary('mcp__playwright__browser_click', {})).toBe('Using browser click');
  });
});

describe('toolCallSummary', () => {
  it("prefers the call's own description over the raw argument", () => {
    expect(toolCallSummary('Bash', { command: 'pnpm test', description: 'Run the suite' })).toBe(
      'Run the suite',
    );
  });

  it('falls back to what the call acted on', () => {
    expect(toolCallSummary('Read', { file_path: 'src/poll.ts' })).toBe('Reading poll.ts');
    expect(toolCallSummary('Grep', { pattern: 'timeout' })).toBe('Searching for "timeout"');
    expect(toolCallSummary('Bash', { command: 'pnpm test' })).toBe('Running "pnpm test"');
    expect(toolCallSummary('Task', { subagent_type: 'Explore' })).toBe('Running the Explore agent');
  });

  it('still says what it is doing when there is nothing to name', () => {
    expect(toolCallSummary('TodoWrite', { todos: [] })).toBe('Updating the todo list');
    expect(toolCallSummary('Bash', undefined)).toBe('Running a command');
    expect(toolCallSummary(undefined, {})).toBe('Using a tool');
  });

  it('ignores a blank or non-string description, and keeps the row to one line', () => {
    expect(toolCallSummary('Bash', { command: 'pnpm test', description: '  ' })).toBe(
      'Running "pnpm test"',
    );
    expect(toolCallSummary('Bash', { description: 'a'.repeat(90) })).toMatch(/…$/);
  });
});

// The bug this rule exists for (Todoist "can't see filename", 28 Aug 2026 — the
// report came from THIS screen): the row is a `<Text numberOfLines={1}>` at
// 12px mono, so it truncates at the TAIL, and every path from one chat's folder
// shares the same ~40-char absolute prefix. Rendering the whole path spent the
// row on the part that is identical on every row and cut off the filename — the
// only part that differs. Worse in a collapsed run, which joins three summaries
// onto that one line. So a path-valued target is its FILENAME; the full path is
// still one tap away in the expanded args. Mirrors the web test of the same name.
describe('toolCallSummary — path targets read as the filename (spec/15 § Chat detail)', () => {
  const LONG = '/home/claude-dev/projects/portfolio/docs/google-cloud.md';
  const VERB: Record<string, string> = {
    Read: 'Reading',
    Write: 'Writing',
    Edit: 'Editing',
    MultiEdit: 'Editing',
  };

  it('shows the filename, not the long absolute path, for every path-valued tool', () => {
    for (const tool of ['Read', 'Write', 'Edit', 'MultiEdit']) {
      expect(toolCallSummary(tool, { file_path: LONG })).toBe(`${VERB[tool]} google-cloud.md`);
    }
    expect(toolCallSummary('NotebookEdit', { notebook_path: LONG })).toBe(
      'Editing google-cloud.md',
    );
  });

  it('keeps the filename visible on a deep path (the original bug)', () => {
    const summary = toolCallSummary('Write', { file_path: LONG });
    expect(summary).toContain('google-cloud.md');
    expect(summary).not.toContain('/home/claude-dev');
    expect(summary.length).toBeLessThan(30);
  });

  it('two files in one folder no longer read as the same truncated row', () => {
    const a = toolCallSummary('Edit', { file_path: LONG });
    const b = toolCallSummary('Edit', {
      file_path: '/home/claude-dev/projects/portfolio/docs/real-container-testing.md',
    });
    expect(a).not.toBe(b);
  });

  // A collapsed run is the tightest case: three summaries on one line. With
  // filenames the whole run still fits and says what it did.
  it('a folded run of three file calls fits on one line', () => {
    const labels = [
      toolCallSummary('Read', { file_path: LONG }),
      toolCallSummary('Edit', { file_path: '/home/claude-dev/projects/portfolio/CONTEXT.md' }),
      toolCallSummary('Write', { file_path: '/home/claude-dev/projects/portfolio/deploy.md' }),
    ];
    expect(labels.join(', ')).toBe(
      'Reading google-cloud.md, Editing CONTEXT.md, Writing deploy.md',
    );
  });

  it('leaves a bare filename alone — there is no directory to drop', () => {
    expect(toolCallSummary('Read', { file_path: 'poll.ts' })).toBe('Reading poll.ts');
    expect(toolCallSummary('NotebookEdit', { notebook_path: 'run.ipynb' })).toBe(
      'Editing run.ipynb',
    );
  });

  it('handles a path with no filename rather than going blank', () => {
    expect(toolCallSummary('Read', { file_path: '/' })).toBe('Reading /');
    expect(toolCallSummary('Read', { file_path: '/home/claude-dev/projects/' })).toBe(
      'Reading projects',
    );
  });

  it("NotebookEdit still falls back to file_path when there's no notebook_path", () => {
    expect(toolCallSummary('NotebookEdit', { file_path: '/home/tom/nb/run.ipynb' })).toBe(
      'Editing run.ipynb',
    );
    expect(
      toolCallSummary('NotebookEdit', {
        notebook_path: '   ',
        file_path: '/home/tom/nb/run.ipynb',
      }),
    ).toBe('Editing run.ipynb');
  });

  it('leaves non-path targets untouched — a Glob pattern is not a path', () => {
    expect(toolCallSummary('Glob', { pattern: 'src/**/*.ts' })).toBe(
      'Finding files matching src/**/*.ts',
    );
    expect(toolCallSummary('WebFetch', { url: 'https://example.com/a/b.html' })).toBe(
      'Fetching https://example.com/a/b.html',
    );
  });
});

describe('groupToolRuns', () => {
  it('folds a consecutive run of more than one call into a single row', () => {
    const rows = groupToolRuns([
      message(0),
      call(1, 'Grep', { pattern: 'timeout' }),
      result(2, 'Grep'),
      call(3, 'Read', { file_path: 'src/poll.ts' }),
      result(4, 'Read'),
      message(5),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['entry', 'group', 'entry']);
    const group = rows[1];
    if (group?.kind !== 'group') throw new Error('expected a group row');
    expect(group.entries).toHaveLength(4);
  });

  it('gives a batched view_file its own result, matched by callId, and does not redraw that result', () => {
    const rows = groupToolRuns([
      call(1, 'mcp__patch__view_file', { path: 'a' }, 'a'),
      call(2, 'Read', { file_path: 'x' }, 'b'),
      result(3, 'mcp__patch__view_file', 'a'),
      result(4, 'Read', 'b'),
    ]);
    const file = rows.find((r) => r.kind === 'entry' && r.entry.callId === 'a');
    if (file?.kind !== 'entry') throw new Error('expected the file row');
    expect(file.result?.callId).toBe('a');
    // The file's result is not drawn a second time as a row of its own.
    const drawn = rows.flatMap((r) => (r.kind === 'group' ? r.entries : [r.entry]));
    expect(drawn.filter((e) => e.kind === 'tool_result' && e.callId === 'a')).toHaveLength(0);
    // The other call and its result still show.
    expect(drawn.some((e) => e.callId === 'b' && e.kind === 'tool_call')).toBe(true);
    expect(drawn.some((e) => e.callId === 'b' && e.kind === 'tool_result')).toBe(true);
  });

  it('keeps a patch_agent start as its own top-level row between grouped calls', () => {
    const rows = groupToolRuns([
      call(1, 'Read', { file_path: 'x' }, 'a'),
      result(2, 'Read', 'a'),
      call(3, 'mcp__patch__patch_agent', { prompt: 'go' }, 'g'),
      call(4, 'Bash', { command: 'ls' }, 'b'),
      result(5, 'mcp__patch__patch_agent', 'g'),
      result(6, 'Bash', 'b'),
    ]);
    const agent = rows.find((r) => r.kind === 'entry' && r.entry.callId === 'g');
    if (agent?.kind !== 'entry') throw new Error('expected the agent row');
    expect(agent.result?.callId).toBe('g');
    for (const r of rows) {
      if (r.kind === 'group') expect(r.entries.some((e) => e.callId === 'g')).toBe(false);
    }
  });

  it('leaves a lone call as its own row — one call is not a run', () => {
    const rows = groupToolRuns([call(0, 'Read', { file_path: 'a.ts' }), result(1, 'Read')]);
    expect(rows.map((r) => r.kind)).toEqual(['entry', 'entry']);
  });

  it('keeps file-edit calls out of a run: each carries its own inline diff', () => {
    const rows = groupToolRuns([
      call(0, 'Grep', { pattern: 'x' }),
      result(1, 'Grep'),
      call(2, 'Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' }),
      result(3, 'Edit'),
      call(4, 'Bash', { command: 'pnpm test' }),
      result(5, 'Bash'),
      call(6, 'Read', { file_path: 'a.ts' }),
    ]);
    // Grep alone (one call is not a run) → its call and result rows; the edit
    // call → its own row; then the Bash + Read run folds. The edit's RESULT
    // joins that run rather than trailing the edit — same as web, where a
    // result is always groupable and the run is maximal.
    expect(rows.map((r) => r.kind)).toEqual(['entry', 'entry', 'entry', 'group']);
    const editRow = rows[2];
    if (editRow?.kind !== 'entry') throw new Error('expected the edit to keep its own row');
    expect(editRow.entry.tool).toBe('Edit');
  });

  it('gives every row a stable, unique key even when seqs repeat', () => {
    const rows = groupToolRuns([message(0), message(0), call(1, 'Read'), result(1, 'Read')]);
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

// The bug this exists for: a lone tool call rendered as TWO rows — the call,
// then a separate "↳ <tool> done" row — where web already folds a call and
// its own result into one row (via screenshot: "tool call appears
// twice", the same report that fixed web). Matched on callId, same as web's
// `pairedResult`.
describe('groupToolRuns — a lone call folds its own result into one row', () => {
  it('folds a call and its matching-callId result into a single entry row', () => {
    const rows = groupToolRuns([
      call(0, 'Read', { file_path: 'a.ts' }, 'call-1'),
      result(1, 'Read', 'call-1'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['entry']);
    const row = rows[0];
    if (row?.kind !== 'entry') throw new Error('expected an entry row');
    expect(row.entry.tool).toBe('Read');
    expect(row.result?.tool).toBe('Read');
    expect(row.result?.kind).toBe('tool_result');
  });

  it('does not fold when the adjacent result belongs to a different call', () => {
    const rows = groupToolRuns([
      call(0, 'Read', { file_path: 'a.ts' }, 'call-1'),
      result(1, 'Read', 'call-2'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['entry', 'entry']);
    const row = rows[0];
    if (row?.kind !== 'entry') throw new Error('expected an entry row');
    expect(row.result).toBeUndefined();
  });

  it('does not fold when neither entry carries a callId', () => {
    const rows = groupToolRuns([call(0, 'Read', { file_path: 'a.ts' }), result(1, 'Read')]);
    expect(rows.map((r) => r.kind)).toEqual(['entry', 'entry']);
  });

  it('leaves a batch of calls-then-results ungrouped for pairing — that run of >1 folds into a group instead', () => {
    // [call a, call b, result a, result b] — no call is adjacent to its own
    // result, so this is a run of two calls and folds into a `group` row
    // exactly as it did before pairing existed.
    const rows = groupToolRuns([
      call(0, 'Grep', { pattern: 'x' }, 'call-a'),
      call(1, 'Glob', { pattern: 'y' }, 'call-b'),
      result(2, 'Grep', 'call-a'),
      result(3, 'Glob', 'call-b'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['group']);
  });
});

describe('pairedResult', () => {
  it('returns the matching result at i + 1', () => {
    const timeline = [call(0, 'Read', {}, 'x'), result(1, 'Read', 'x')];
    expect(pairedResult(timeline, 0)).toBe(timeline[1]);
  });

  it('returns undefined with no next entry, a non-result next entry, or a mismatched callId', () => {
    expect(pairedResult([call(0, 'Read', {}, 'x')], 0)).toBeUndefined();
    expect(pairedResult([call(0, 'Read', {}, 'x'), message(1)], 0)).toBeUndefined();
    expect(pairedResult([call(0, 'Read', {}, 'x'), result(1, 'Read', 'y')], 0)).toBeUndefined();
  });
});

// Mirror of web's toolRunNarrative tests — the two files must agree.
describe('toolRunNarrative', () => {
  it('says what the batch did, by kind of work in first-seen order', () => {
    expect(
      toolRunNarrative([{ tool: 'Bash' }, { tool: 'Read' }, { tool: 'Bash' }, { tool: 'Glob' }]),
    ).toBe('Ran 2 commands, read 1 file, searched for 1 pattern');
  });

  it('reads an MCP tool as its server', () => {
    expect(
      toolRunNarrative([
        { tool: 'mcp__playwright__browser_navigate' },
        { tool: 'mcp__playwright__browser_snapshot' },
      ]),
    ).toBe('Called playwright 2 times');
  });
});

describe('groupToolRuns — view_file takes its own result', () => {
  it('folds a view_file call and its result into one entry row', () => {
    const rows = groupToolRuns([
      call(0, 'mcp__patch__view_file', { file_path: 'a.png' }, 'c1'),
      result(1, 'mcp__patch__view_file', 'c1'),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'entry' });
    expect((rows[0] as { result?: unknown }).result).toBeDefined();
  });
});

describe('groupToolRuns — link_file keeps its own row among other calls', () => {
  it('does not fold a link_file between Bash calls into the run', () => {
    const rows = groupToolRuns([
      call(0, 'Bash', { command: 'ls' }, 'b1'),
      call(1, 'mcp__patch__link_file', { file_path: '/a' }, 'l1'),
      call(2, 'Bash', { command: 'pwd' }, 'b2'),
      result(3, 'Bash', 'b1'),
      result(4, 'mcp__patch__link_file', 'l1'),
      result(5, 'Bash', 'b2'),
    ]);
    const link = rows.find(
      (r) => r.kind === 'entry' && r.entry.tool === 'mcp__patch__link_file',
    ) as { result?: unknown } | undefined;
    expect(link).toBeDefined();
    expect(link?.result).toBeDefined();
  });
});

describe('toolCallSummary — description that does not start on its first line', () => {
  it('summarises the first non-empty line when the description opens with a newline', () => {
    expect(toolCallSummary('Bash', { description: '\nRun the tests' })).toBe('Run the tests');
  });

  it('cuts a long description on a code point, never through half of an emoji', () => {
    const out = toolCallSummary('Bash', { description: `${'A'.repeat(58)}😀${'b'.repeat(10)}` });
    expect(out).toBe(`${'A'.repeat(58)}😀…`);
  });
});

describe('toolCallSummary — background agents name themselves', () => {
  it('shows the agent title, not the tool id', () => {
    expect(
      toolCallSummary('mcp__patch__patch_agent', {
        title: 'Build A: server record complete',
        prompt: 'x',
      }),
    ).toBe('Build A: server record complete');
  });
});

describe('agent message rows', () => {
  it('keeps a patch_send_to and its result on one row, out of any run', () => {
    const rows = groupToolRuns([
      { seq: 1, kind: 'tool_call', tool: 'Bash', callId: 'a', toolArgs: { command: 'ls' }, at: 1 },
      {
        seq: 2,
        kind: 'tool_call',
        tool: 'mcp__patch__patch_send_to',
        callId: 'b',
        toolArgs: { chatId: 'c2', message: 'hi' },
        at: 2,
      },
      { seq: 3, kind: 'tool_result', tool: 'Bash', callId: 'a', toolResult: '', at: 3 },
      {
        seq: 4,
        kind: 'tool_result',
        tool: 'mcp__patch__patch_send_to',
        callId: 'b',
        toolResult: {},
        at: 4,
      },
    ] as ChatEventEntry[]);
    const send = rows.find((r) => r.kind === 'entry' && r.entry.callId === 'b');
    expect(send && send.kind === 'entry' ? send.result?.seq : null).toBe(4);
    expect(rows.filter((r) => r.kind === 'entry' && r.entry.seq === 4)).toHaveLength(0);
  });
  it('merges one message sent to several chats into a single row naming each', () => {
    const call = (seq: number, callId: string, chatId: string): ChatEventEntry =>
      ({
        seq,
        kind: 'tool_call',
        tool: 'mcp__patch__patch_send_to',
        callId,
        toolArgs: { chatId, message: 'Run the batch' },
        at: seq,
      }) as ChatEventEntry;
    const result = (seq: number, callId: string): ChatEventEntry =>
      ({
        seq,
        kind: 'tool_result',
        tool: 'mcp__patch__patch_send_to',
        callId,
        at: seq,
      }) as ChatEventEntry;
    const rows = groupToolRuns([
      call(1, 'a', 'c-a'),
      call(2, 'b', 'c-b'),
      call(3, 'c', 'c-c'),
      result(4, 'a'),
      result(5, 'b'),
      result(6, 'c'),
    ]);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.kind === 'entry' ? row.sendTargets?.map((t) => t.chatId) : null).toEqual([
      'c-b',
      'c-c',
    ]);
  });
});

// Tool-box redesign: a settled call says what happened, a running one what is
// happening (mirrors web's tense test).
describe('toolCallSummary — tense', () => {
  it('reads past tense once the call has returned', () => {
    const args = { file_path: '/a/b/poll.ts' };
    expect(toolCallSummary('Read', args)).toBe('Reading poll.ts');
    expect(toolCallSummary('Read', args, undefined, true)).toBe('Read poll.ts');
    expect(toolCallSummary('Edit', args, undefined, true)).toBe('Edited poll.ts');
    expect(toolCallSummary('mcp__todoist__add_task', {}, undefined, true)).toBe('Used add task');
  });
  it("names a voice call's opening entry, and shows its own tools by name", () => {
    expect(toolCallSummary('mcp__voice__what_it_was_told', {}, undefined, true)).toBe(
      'What it was told',
    );
    expect(toolSource('mcp__voice__find_chats')).toBe('Voice');
  });
});
