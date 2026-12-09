// spec/15 ## Chat detail — mobile's tool rows follow web's rules: a summary
// that says what the call is doing, and consecutive runs collapsed to one row.
// src/lib/toolSummary.ts is a deliberate mirror of the web module, so these
// mirror the web tests too — a rule that changes on one surface has to change
// on both.

import { describe, it, expect } from 'vitest';
import { groupToolRuns, pairedResult } from '../src/lib/toolSummary';
import type { ChatEventEntry } from '../src/stores/chatStore';

const call = (seq: number, tool: string, toolArgs?: unknown, callId?: string): ChatEventEntry =>
  ({ seq, kind: 'tool_call', tool, toolArgs, callId, at: seq }) as ChatEventEntry;
const result = (seq: number, tool: string, callId?: string): ChatEventEntry =>
  ({ seq, kind: 'tool_result', tool, toolResult: { ok: true }, callId, at: seq }) as ChatEventEntry;
const message = (seq: number): ChatEventEntry =>
  ({ seq, kind: 'message', role: 'assistant', content: 'hi', at: seq }) as ChatEventEntry;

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
