import { describe, expect, it } from 'vitest';
import type { WireEvent } from '../../src/index.js';
import { describeLine } from '../../src/rows/describeLine.js';
import {
  inboundChip,
  inboundItems,
  inboundNames,
  inboundOf,
  inboundSource,
  inboundSummary,
  rowsOf,
  type EntryRow,
} from '../../src/rows/index.js';
import { reply, user } from './events.js';
import { build, kinds } from './harness.js';

// spec/14 § Messages not from you — a message from another chat or from Patch is one collapsed row
// that says where it came from; the notes that arrived with it fold inside it.

const machine = (seq: number, content: string): WireEvent => ({
  type: 'chat.message',
  chatId: 'c1',
  role: 'user',
  content,
  seq,
  origin: 'machine',
});

const note = (seq: number, label: string, text: string): WireEvent => ({
  type: 'chat.note',
  chatId: 'c1',
  seq,
  label,
  text,
});

describe('inboundOf', () => {
  it('reads another chat’s send as "From" that chat', () => {
    const i = inboundOf({
      kind: 'message',
      role: 'user',
      content: '[from Release notes; chat 01X] Ready.\nMore detail.',
    });
    expect(i).toMatchObject({ kind: 'from', chatId: '01X', title: 'Release notes' });
    expect(inboundSummary(i!)).toBe('Ready.');
    expect(inboundSource(i!)).toBe('From: Release notes');
  });

  it('reads a turn Patch started as "Automatic" with what it is', () => {
    const wake = inboundOf({
      kind: 'message',
      role: 'user',
      content: '[wake] x',
      line: { type: 'trigger', source: 'wake', detail: 'check CI', body: '[wake] check CI' },
    });
    expect(wake).toMatchObject({ kind: 'automatic', what: 'Scheduled wake', detail: 'check CI' });
    expect(inboundSource(wake!)).toBe('Scheduled wake');
    const generic = inboundOf({
      line: { type: 'trigger', source: 'automated', detail: 'x', body: 'x' },
    });
    expect(inboundSource(generic!)).toBeNull();
  });

  it('leaves the person’s own messages, and what they started with a control, alone', () => {
    expect(inboundOf({ kind: 'message', role: 'user', content: 'hello' })).toBeNull();
    for (const source of ['pad', 'user_done', 'user_rejected'] as const) {
      expect(inboundOf({ line: { type: 'trigger', source, body: 'b' } })).toBeNull();
    }
    expect(
      inboundOf({ kind: 'message', role: 'assistant', content: '[from chat 01X] hi' }),
    ).toBeNull();
  });
});

describe('a batch of finished chats', () => {
  const batch = (): WireEvent[] => [
    user(1, 'what is going on?'),
    reply(2),
    note(3, 'Finished · Fix the build', 'Chat: a\n\nLast reply:\nThe build is green.'),
    note(4, 'Finished · Tidy the docs', 'Chat: b\n\nLast reply:\nDocs tidied.'),
    machine(5, '2 chats finished in the last 30 min.'),
  ];

  it('is one row holding its notes, not a line per chat and then the message', () => {
    const { state } = build(batch());
    expect(kinds(state)).toEqual(['entry', 'entry', 'entry']);
    const row = rowsOf(state)[2] as EntryRow;
    expect(row.entry.seq).toBe(5);
    expect(row.notes?.map((n) => n.seq)).toEqual([3, 4]);
    expect(row.rank).toBe(3);
    const items = inboundItems(row.notes!);
    expect(items.map((i) => i.label)).toEqual(['Fix the build', 'Tidy the docs']);
    expect(inboundNames(items)).toBe('Fix the build and Tidy the docs');
  });

  it('draws the same whether it arrived at once or a piece at a time', () => {
    const whole = build(batch());
    const pieces = build(...batch().map((e) => [e]));
    expect(rowsOf(pieces.state)).toEqual(rowsOf(whole.state));
  });

  it('stays one row when more arrives after it, a piece at a time', () => {
    const events = [...batch(), reply(6), user(7, 'next'), reply(8)];
    const whole = build(events);
    const pieces = build(...events.map((e) => [e]));
    expect(kinds(pieces.state)).toEqual(['entry', 'entry', 'entry', 'entry', 'entry', 'entry']);
    expect(rowsOf(pieces.state)).toEqual(rowsOf(whole.state));
  });

  it('leaves notes in front of the person’s own message where they were', () => {
    const { state } = build([note(1, 'Task list', 'one'), user(2, 'go on')]);
    expect(kinds(state)).toEqual(['lines', 'entry']);
    expect((rowsOf(state)[1] as EntryRow).notes).toBeUndefined();
  });

  it('takes only the notes right before it, leaving other lines in their row', () => {
    const { state } = build([
      {
        type: 'chat.message',
        chatId: 'c1',
        role: 'system',
        content: 'something Patch said',
        seq: 1,
      },
      note(2, 'Finished · Fix the build', 'Last reply:\nGreen.'),
      machine(3, '1 chat finished in the last 30 min.'),
    ]);
    expect(kinds(state)).toEqual(['lines', 'entry']);
    expect((rowsOf(state)[1] as EntryRow).notes?.map((n) => n.seq)).toEqual([2]);
  });
});

describe('inboundNames', () => {
  it('names two, three, and then counts the rest', () => {
    const items = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ label: `C${i}`, text: '' }));
    expect(inboundNames(items(1))).toBe('C0');
    expect(inboundNames(items(3))).toBe('C0, C1 and C2');
    expect(inboundNames(items(8))).toBe('C0, C1 and 6 more');
  });
});

describe('a subscription delivery', () => {
  const event = {
    payload: { app: 'Royal Mail', text: 'Out for delivery' },
    headers: {},
    webhook: { id: 'a_phone', name: 'Phone' },
  };
  const content = `Work on your own.\n\nDelivery updates\n\nTrigger event:\n\`\`\`json\n${JSON.stringify(event, null, 2)}\n\`\`\``;
  const delivery = {
    line: {
      type: 'trigger' as const,
      source: 'job' as const,
      detail: 'Work on your own.',
      webhook: { sender: 'Phone', line: 'Delivery updates' },
      body: content,
    },
  };

  it('is an Automatic webhook row naming the sender, with the subscription line as its summary', () => {
    const i = inboundOf(delivery);
    expect(i).toMatchObject({ kind: 'automatic', webhook: true, what: 'Phone webhook' });
    expect(inboundChip(i!)).toBe('Automatic');
    expect(inboundSummary(i!)).toBe('Delivery updates');
  });

  it('opens to the request payload and nothing else', () => {
    const i = inboundOf(delivery);
    expect(i?.kind === 'automatic' && JSON.parse(i.body)).toEqual(event.payload);
  });

  it('is still the delivery once the chat has unsubscribed: the line says what it was', () => {
    // Nothing else is passed in: the row never looks at the chat's subscriptions.
    expect(inboundOf(delivery)).toMatchObject({
      what: 'Phone webhook',
      detail: 'Delivery updates',
    });
  });

  it('keeps a body that is not whole JSON as it came', () => {
    const cut = {
      line: { ...delivery.line, body: 'x\n\nTrigger event:\n```json\n{"payload": {"a"' },
    };
    expect(inboundOf(cut)).toMatchObject({ body: '{"payload": {"a"' });
  });

  it('is described as the same row on a surface that draws the line', () => {
    expect(
      describeLine(delivery.line, { clock: String, reset: String, approval: String }),
    ).toMatchObject({
      icon: 'eye',
      label: 'Phone webhook',
      detail: 'Delivery updates',
    });
  });

  it('leaves a plain job fire as it was', () => {
    const i = inboundOf({ line: { type: 'trigger', source: 'job', detail: 'x', body: content } });
    expect(i).toMatchObject({ kind: 'automatic', what: 'Job fired' });
    expect(i).not.toHaveProperty('webhook');
  });
});
