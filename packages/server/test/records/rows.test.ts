import { describe, expect, it } from 'vitest';
import { BLOB_THRESHOLD_BYTES, toRow, type Row } from '../../src/record-rows.js';

const event = (over: Record<string, unknown>) => ({
  type: 'chat.message',
  chatId: 'c',
  role: 'user',
  content: 'hi',
  seq: 3,
  createdAt: 50,
  ...over,
});

describe('toRow', () => {
  it('keeps an entry as an event, without the provider id, branch or routing', () => {
    const row = toRow(
      event({ nativeRef: { id: 'n', sessionId: 's' }, branchId: 'b1', forSurfaceId: 'x' }),
      'c',
    ) as Extract<Row, { kind: 'event' }>;
    expect(row).toMatchObject({
      kind: 'event',
      seq: 3,
      branch: 'b1',
      ts: 50,
      type: 'chat.message',
    });
    expect(row.ref).toEqual({ id: 'n', sessionId: 's' });
    expect(JSON.parse(row.body)).toEqual({
      type: 'chat.message',
      chatId: 'c',
      role: 'user',
      content: 'hi',
      seq: 3,
      createdAt: 50,
    });
  });

  it('stamps an entry with its createdAt, and with nothing when it has none', () => {
    expect(toRow(event({ createdAt: undefined, at: 77 }), 'c')).toMatchObject({ ts: null });
    expect(toRow(event({ createdAt: 12 }), 'c')).toMatchObject({ ts: 12 });
  });

  it('puts an entry that names no branch on the root', () => {
    expect(toRow(event({}), 'c')).toMatchObject({ branch: '', ref: null });
  });

  it("turns a big tool result into a reference to a blob, in today's shape", () => {
    const result = [{ type: 'text', text: 'x'.repeat(BLOB_THRESHOLD_BYTES) }];
    const row = toRow(event({ type: 'chat.tool_result', callId: 'k', result }), 'c') as Extract<
      Row,
      { kind: 'event' }
    >;
    const ref = (JSON.parse(row.body) as { result: Record<string, unknown> }).result;
    expect(ref).toEqual({
      $blob: row.blob!.sha,
      bytes: Buffer.byteLength(JSON.stringify(result)),
      mime: 'application/json',
      preview: 'x'.repeat(200),
    });
    expect(row.blob!.json).toBe(JSON.stringify(result));
  });

  it('leaves a result under the threshold, and one that is already a reference, inline', () => {
    const small = toRow(
      event({ type: 'chat.tool_result', callId: 'k', result: 'ok' }),
      'c',
    ) as Extract<Row, { kind: 'event' }>;
    expect(small.blob).toBeNull();
    const ref = { $blob: 'a'.repeat(64), bytes: 9, mime: 'application/json', preview: 'p' };
    const kept = toRow(
      event({ type: 'chat.tool_result', callId: 'k', result: ref }),
      'c',
    ) as Extract<Row, { kind: 'event' }>;
    expect(kept.blob).toBeNull();
    expect(JSON.parse(kept.body).result).toEqual(ref);
  });

  it('reads the side records of a jsonl file', () => {
    const turn = { type: 'chat.turn_started', chatId: 'c', turnId: 't', seq: 2, at: 9 };
    const request = {
      type: 'chat.permission_request',
      chatId: 'c',
      requestId: 'r',
      seq: 4,
      request: { tool: 'AskUserQuestion' },
    };
    const response = { type: 'chat.permission_response', chatId: 'c', requestId: 'r' };
    expect(toRow({ turn }, 'c')).toEqual({ kind: 'turn', chatId: 'c', boundary: turn });
    expect(toRow({ question: request, branchId: 'b' }, 'c')).toMatchObject({
      kind: 'question',
      branchId: 'b',
    });
    expect(toRow({ answer: response }, 'c')).toMatchObject({ kind: 'answer' });
    expect(toRow({ reach: 12 }, 'c')).toEqual({ kind: 'reach', chatId: 'c', seq: 12 });
    expect(toRow({ parent: 'p' }, 'c')).toEqual({ kind: 'parent', chatId: 'c', parent: 'p' });
  });

  it('takes live permission events: a question is kept, any other request is not', () => {
    const ask = (tool: string) => ({
      type: 'chat.permission_request',
      chatId: 'c',
      requestId: 'r',
      seq: 4,
      request: { tool },
    });
    expect(toRow({ ...ask('AskUserQuestion'), branchId: 'live' }, 'c')).toMatchObject({
      kind: 'question',
      branchId: 'live',
    });
    expect(() => toRow(ask('AskUserQuestion'), 'c')).toThrow('names no branch');
    expect(toRow(ask('Bash'), 'c')).toBeNull();
    expect(
      toRow({ type: 'chat.permission_response', chatId: 'c', requestId: 'r' }, 'c'),
    ).toMatchObject({ kind: 'answer' });
  });

  it('says how far a host reaches for a live summary, and drops what carries no seq or is not history', () => {
    const live = { type: 'chat.tool_run_summary', chatId: 'c', callIds: ['a'], live: true, seq: 8 };
    expect(toRow(live, 'c')).toEqual({ kind: 'reach', chatId: 'c', seq: 8 });
    expect(toRow(event({ seq: undefined }), 'c')).toBeNull();
    expect(toRow(event({ seq: -1 }), 'c')).toBeNull();
    expect(toRow({ type: 'chat.delta', chatId: 'c', seq: 1 }, 'c')).toBeNull();
    expect(toRow({ turn: { type: 'chat.delta' } }, 'c')).toBeNull();
  });
});
