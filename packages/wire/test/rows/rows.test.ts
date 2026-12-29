import { describe, expect, it } from 'vitest';
import type { SensitiveCard, WireEvent } from '../../src/index.js';
import { applyEvents, cutToWindow, emptyRows, pageAttempts, rowsOf } from '../../src/rows/index.js';
import {
  answered,
  call,
  delta,
  dequeued,
  failure,
  handoff,
  offline,
  permission,
  queued,
  reply,
  result,
  state as chatState,
  stopped,
  user,
} from './events.js';
import { FACTS, build, keys, kinds } from './harness.js';

describe('keys', () => {
  it('give a message the same key however it was loaded', () => {
    const live = build([user(1), reply(2), user(3), reply(4)]);
    const older = build([user(3), reply(4)], [user(1), reply(2)]);
    expect(keys(older.state)).toEqual(keys(live.state));
    expect(rowsOf(older.state)).toEqual(rowsOf(live.state));
  });

  it('leave rows already held untouched when an older page arrives', () => {
    const { state } = build([user(3), reply(4)]);
    const before = rowsOf(state);
    const applied = applyEvents(state, [user(1), reply(2)], FACTS);
    expect(applied.problems).toEqual([]);
    const after = rowsOf(applied.state);
    expect(after.slice(2)).toEqual(before);
    expect(after[2]).toBe(before[0]);
    expect(after[3]).toBe(before[1]);
    expect(applied.changed.sort()).toEqual(['m1', 'm2']);
  });

  it('give a streamed reply the key its final message keeps', () => {
    const { state } = build([user(1), delta(2, 'he')], [delta(2, 'llo')], [reply(2, 'hello')]);
    const [, r] = rowsOf(state);
    expect(r).toMatchObject({ key: 'm2', entry: { content: 'hello' } });
    expect(r).not.toHaveProperty('entry.streaming');
  });

  it('give a sent turn the localId as its key from queueing to the log', () => {
    const a = build([queued('L', 'hi')]);
    expect(keys(a.state)).toEqual(['L']);
    const b = applyEvents(a.state, [dequeued('L', 'running')], FACTS);
    const c = applyEvents(b.state, [user(5, 'hi', { localId: 'L' })], FACTS);
    expect(c.problems).toEqual([]);
    expect(keys(c.state)).toEqual(['L']);
    const [row] = rowsOf(c.state);
    expect(row).toMatchObject({ entry: { seq: 5, content: 'hi' } });
    expect(row).not.toMatchObject({ entry: { localId: 'L' } });
  });

  it('carry the card a queued turn answers until the host’s own message lands', () => {
    const answers = { decisionId: 'k1', picks: ['A'] };
    const a = build([{ ...queued('L', 'hi'), answers } as never]);
    expect(rowsOf(a.state)[0]).toMatchObject({ entry: { localId: 'L', answers } });
    const b = applyEvents(a.state, [user(5, '[Decision] x', { localId: 'L' })], FACTS);
    expect(rowsOf(b.state)[0]).not.toHaveProperty('entry.answers');
    expect(rowsOf(b.state)[0]).not.toHaveProperty('entry.localId');
  });

  it('draw a cancelled queued turn nowhere, and ignore its late announcement', () => {
    const { state } = build([queued('L', 'hi')], [dequeued('L', 'cancelled')], [queued('L', 'hi')]);
    expect(keys(state)).toEqual([]);
  });

  describe('a turn the chat refuses by name', () => {
    const refusal = (seq: number | undefined) =>
      failure(seq, 'That decision is already answered', 'decision_not_open', {
        rejectedLocalId: 'L',
      });
    const answers = { decisionId: 'k1' };

    it.each([undefined, 9])(
      'is that turn, not sent, with its reason, and no row of its own (seq %s)',
      (seq) => {
        const { state } = build([{ ...queued('L', 'hi'), answers } as never], [refusal(seq)]);
        expect(keys(state)).toEqual(['L']);
        expect(rowsOf(state)[0]).toMatchObject({
          entry: {
            localId: 'L',
            answers,
            queued: false,
            refused: { code: 'decision_not_open', message: 'That decision is already answered' },
          },
        });
      },
    );

    it('stays refused through a late queued or dequeued', () => {
      const { state } = build(
        [queued('L', 'hi')],
        [refusal(9)],
        [queued('L', 'hi')],
        [dequeued('L', 'running')],
      );
      expect(rowsOf(state)[0]).toMatchObject({ entry: { queued: false, refused: {} } });
    });

    it('is drawn nowhere once cancelled', () => {
      const { state } = build([queued('L', 'hi')], [refusal(9)], [dequeued('L', 'cancelled')]);
      expect(keys(state)).toEqual([]);
    });

    it('with no turn held is the chat’s own error, and the late announcement of that turn is ignored', () => {
      const { state } = build([refusal(9)], [queued('L', 'hi')]);
      expect(kinds(state)).toEqual(['entry']);
      expect(rowsOf(state)[0]).toMatchObject({ entry: { kind: 'error' } });
    });

    it('with no turn held marks no other turn as failed, whatever code the host gave', () => {
      const { state } = build(
        [user(1), reply(2)],
        [failure(9, 'That decision is already answered', 'sdk_error', { rejectedLocalId: 'L' })],
      );
      expect(JSON.stringify(rowsOf(state))).not.toContain('turnFailure');
      expect(rowsOf(state).at(-1)).toMatchObject({
        entry: { kind: 'error', content: 'That decision is already answered' },
      });
    });

    it('leaves a try-later refusal to the link', () => {
      const { state } = build(
        [queued('L', 'hi')],
        [failure(undefined, 'away', 'daemon_unavailable', { rejectedLocalId: 'L' })],
      );
      expect(rowsOf(state)[0]).not.toHaveProperty('entry.refused');
    });
  });

  it('key a second message at a replayed seq apart from the first', () => {
    const { state } = build([user(1, 'one'), user(1, 'two')]);
    expect(keys(state)).toEqual(['m1', 'm1.1']);
  });
});

describe('replay', () => {
  it('is idempotent', () => {
    const events = [user(1), call(2, 'a'), result(3, 'a'), reply(4), failure(5, 'x', 'foo')];
    const once = build(events);
    const twice = build(events, events);
    expect(rowsOf(twice.state)).toEqual(rowsOf(once.state));
  });

  it('is the same in any chunking', () => {
    const events = [user(1), call(2, 'a'), call(3, 'b'), result(4, 'a'), result(5, 'b'), reply(6)];
    const whole = build(events);
    const split = build(...events.map((e) => [e]));
    expect(rowsOf(split.state)).toEqual(rowsOf(whole.state));
  });

  it('refuses a state it has already moved on from', () => {
    const { state } = build([user(1)]);
    applyEvents(state, [reply(2)], FACTS);
    expect(() => applyEvents(state, [reply(3)], FACTS)).toThrow(/already applied/);
  });
});

describe('tool calls', () => {
  it('fold a lone call and its result into one row', () => {
    const { state } = build([call(1, 'a'), result(2, 'a')]);
    expect(rowsOf(state)).toMatchObject([{ kind: 'tool', key: 'ta', result: { callId: 'a' } }]);
  });

  it('fold a batch into one run, results found by callId', () => {
    const { state } = build([
      call(1, 'a'),
      call(2, 'b'),
      call(3, 'c'),
      result(4, 'a'),
      result(5, 'b'),
    ]);
    const [row] = rowsOf(state);
    expect(row).toMatchObject({ kind: 'toolRun', key: 'ta' });
    expect(
      row?.kind === 'toolRun' && row.calls.map((c) => [c.call.callId, c.result?.callId]),
    ).toEqual([
      ['a', 'a'],
      ['b', 'b'],
      ['c', undefined],
    ]);
  });

  it('redraw only the run a late result belongs to', () => {
    const { state } = build([
      call(1, 'a'),
      call(2, 'b'),
      reply(3),
      user(4),
      call(5, 'c'),
      call(6, 'd'),
    ]);
    const before = rowsOf(state);
    const applied = applyEvents(state, [result(7, 'b')], FACTS);
    expect(applied.changed).toEqual(['ta']);
    const after = rowsOf(applied.state);
    expect(after[1]).toBe(before[1]);
    expect(after[3]).toBe(before[3]);
  });

  it('keep a run its key when a second call turns a lone call into one', () => {
    const a = build([call(1, 'a'), result(2, 'a')]);
    const b = applyEvents(a.state, [call(3, 'b')], FACTS);
    expect(keys(b.state)).toEqual(['ta']);
    expect(kinds(b.state)).toEqual(['toolRun']);
  });

  it('keep a run its key when an older page extends it at the head', () => {
    const a = build([call(5, 'c'), call(6, 'd')]);
    const b = applyEvents(a.state, [call(3, 'a'), call(4, 'b')], FACTS);
    expect(b.problems).toEqual([]);
    expect(keys(b.state)).toEqual(['tc']);
    const [row] = rowsOf(b.state);
    expect(row?.kind === 'toolRun' && row.calls).toHaveLength(4);
  });

  it('keep a run its key as calls are appended', () => {
    const { state } = build([call(1, 'a'), call(2, 'b')], [call(3, 'c')], [call(4, 'd')]);
    expect(keys(state)).toEqual(['ta']);
  });

  it('end a run at a call that owns its row, and hand it its result however far off', () => {
    const view = (seq: number, id: string) => call(seq, id, 'view_file', { path: '/a' });
    const { state } = build([
      call(1, 'a'),
      call(2, 'b'),
      view(3, 'v'),
      call(4, 'c'),
      call(5, 'd'),
      reply(6),
      result(7, 'v', 'view_file'),
    ]);
    expect(rowsOf(state).map((r) => r.kind)).toEqual(['toolRun', 'tool', 'toolRun', 'entry']);
    expect(rowsOf(state)[1]).toMatchObject({ result: { callId: 'v' } });
  });

  it('merge the same message sent to several chats into one card', () => {
    const send = (seq: number, id: string, chatId: string) =>
      call(seq, id, 'patch_send_to', { chatId, message: 'hi' });
    const { state } = build([
      send(1, 'a', 'x'),
      send(2, 'b', 'y'),
      send(3, 'c', 'z'),
      result(4, 'a', 'patch_send_to'),
      result(5, 'b', 'patch_send_to', true),
      result(6, 'c', 'patch_send_to'),
    ]);
    expect(rowsOf(state)).toMatchObject([
      {
        kind: 'sentTo',
        key: 'ta',
        targets: [
          { chatId: 'y', failed: true },
          { chatId: 'z', failed: false },
        ],
      },
    ]);
  });

  it('not draw a call whose question is already shown by its card', () => {
    const { state } = build([
      permission(1, 'p', 'AskUserQuestion'),
      call(2, 'q', 'AskUserQuestion', {}),
      call(3, 'a'),
    ]);
    expect(rowsOf(state).map((r) => r.key)).toEqual(['pp', 'ta']);
  });

  it('hide a call when the card that covers it arrives after it', () => {
    const { state } = build(
      [call(2, 'q', 'AskUserQuestion', {})],
      [permission(1, 'p', 'AskUserQuestion')],
    );
    expect(rowsOf(state).map((r) => r.key)).toEqual(['pp']);
  });
});

describe('errors and notices', () => {
  it('draw a repeated error once', () => {
    const { state } = build([
      failure(1, 'boom', 'x'),
      failure(2, 'boom', 'x'),
      failure(3, 'other', 'x'),
    ]);
    expect(keys(state)).toEqual(['e1:x:boom', 'e3:x:other']);
  });

  it('group consecutive lines into one row that grows, keeping its key', () => {
    const a = build([offline(1, 'Mac', 10, 20)]);
    const b = applyEvents(a.state, [offline(2, 'Mac', 30, 40)], FACTS);
    expect(keys(b.state)).toEqual(keys(a.state));
    expect(rowsOf(b.state)).toMatchObject([
      {
        kind: 'lines',
        entries: [
          { line: { type: 'host_offline', from: 10 } },
          { line: { type: 'host_offline', to: 40 } },
        ],
      },
    ]);
  });

  it('draw no row for a goal nudge turn, and keep it in the transcript', () => {
    const nudge = user(2, 'keep going', {
      origin: 'machine',
      goalTrigger: { kind: 'continue', reason: 'r' },
      line: { type: 'trigger', source: 'goal', detail: 'r', step: 'continue', body: 'keep going' },
    });
    const { state } = build([user(1), nudge, reply(3)]);
    expect(kinds(state)).toEqual(['entry', 'entry']);
  });

  it('still draw an old goal nudge turn, which has no step', () => {
    const old = user(2, 'keep going', {
      origin: 'machine',
      goalTrigger: { reason: 'r' },
      line: { type: 'trigger', source: 'goal', detail: 'r', body: 'keep going' },
    });
    expect(kinds(build([user(1), old, reply(3)]).state)).toEqual(['entry', 'entry', 'entry']);
  });

  it('keep a message between two lines from joining them', () => {
    const { state } = build([offline(1, 'Mac', 10, 20), user(2), offline(3, 'Mac', 30, 40)]);
    expect(kinds(state)).toEqual(['lines', 'entry', 'lines']);
  });

  it('keep an out-of-band error where it arrived', () => {
    const { state } = build(
      [user(1), failure(undefined, 'no folder', 'folder_not_found')],
      [reply(2)],
    );
    expect(rowsOf(state).map((r) => r.kind === 'entry' && r.entry.kind)).toEqual([
      'message',
      'error',
      'message',
    ]);
  });

  it('mark a turn failure on the turn and keep it when the chat runs again', () => {
    const a = build([user(1), failure(2, 'bad', 'sdk_error', { causeSeq: 1 })]);
    expect(rowsOf(a.state)).toMatchObject([
      { entry: { turnFailure: { code: 'sdk_error', message: 'bad' } } },
      { entry: { kind: 'error', turnSeq: 1, turnFailure: { code: 'sdk_error', message: 'bad' } } },
    ]);
    const b = applyEvents(a.state, [chatState(1, { state: 'running' })], FACTS);
    expect(rowsOf(b.state)).toMatchObject([
      { entry: { turnFailure: { code: 'sdk_error', message: 'bad' } } },
      { entry: { kind: 'error', turnSeq: 1 } },
    ]);
  });

  it('put a turn failure after everything the turn drew', () => {
    const { state } = build([
      user(1),
      reply(2),
      call(3, 'a'),
      result(4, 'a'),
      failure(5, '', 'turn_stopped', { causeSeq: 1 }),
    ]);
    const rows = rowsOf(state);
    const last = rows[rows.length - 1]!;
    expect(last).toMatchObject({ entry: { kind: 'error', errorCode: 'turn_stopped', turnSeq: 1 } });
    expect(rows.slice(0, -1).every((r) => r.rank < last.rank)).toBe(true);
    expect(rows.filter((r) => r.kind === 'entry' && r.entry.kind === 'error')).toHaveLength(1);
  });

  it("keep an earlier attempt's failure on that attempt, after what it drew", () => {
    const a = build([user(1), reply(2), failure(3, 'bad', 'sdk_error', { causeSeq: 1 })]);
    const b = applyEvents(a.state, [user(4, 'u1', { retryOfSeq: 1 }), reply(5)], FACTS);
    const rows = rowsOf(b.state);
    const fail = rows.find((r) => r.kind === 'entry' && r.entry.kind === 'error')!;
    expect(fail).toMatchObject({ attempt: 0, entry: { turnSeq: 1 } });
    const first = pageAttempts(rows, new Map([[1, 0]]));
    expect(first[first.length - 1]).toBe(fail);
    expect(pageAttempts(rows, new Map([[1, 1]])).includes(fail)).toBe(false);
  });

  it('carry the provider text on the failure, and move it to the attempt when the turn is retried', () => {
    const provider = { name: 'claude', status: 529, type: 'overloaded_error', text: 'Overloaded' };
    const a = build([
      user(1),
      failure(2, '', 'sdk_error', {
        causeSeq: 1,
        error: { code: 'sdk_error', message: '', provider },
      }),
    ]);
    expect(rowsOf(a.state)).toMatchObject([
      { entry: { turnFailure: { provider } } },
      { entry: { kind: 'error', turnFailure: { provider } } },
    ]);
    const b = applyEvents(a.state, [user(3, 'u1', { retryOfSeq: 1 })], FACTS);
    expect(rowsOf(b.state)[0]).not.toHaveProperty('entry.turnFailure');
    expect(rowsOf(b.state)).toMatchObject([
      { entry: { attempts: [{ seq: 1, failure: { provider } }, { seq: 3 }], pageable: true } },
      { entry: { kind: 'error', turnFailure: { provider } }, attempt: 0 },
    ]);
  });

  it('draw nothing for a try-later error, so an old log that holds one folds as without it', () => {
    const a = build([user(1), failure(2, 'host gone', 'daemon_unavailable'), reply(3)]);
    expect(keys(a.state)).toEqual(['m1', 'm3']);
  });

  it('hide the agent messages a hand-off row shows, even if they came first', () => {
    const { state } = build([user(1), reply(2)], [handoff(3, 1, [2])]);
    expect(keys(state)).toEqual(['m1']);
  });
});

describe('re-sent turns', () => {
  const resent = [
    user(1, 'do it'),
    reply(2, 'first try'),
    user(3, 'do it', { retryOfSeq: 1 }),
    reply(4, 'second try'),
  ];

  it('fold a re-send onto the bubble as another attempt and tag each reply with its attempt', () => {
    const { state } = build(resent);
    const rows = rowsOf(state);
    expect(rows).toMatchObject([
      { entry: { attempts: [{ seq: 1 }, { seq: 3 }], pageable: true } },
      { key: 'm2', attempt: 0 },
      { key: 'm4', attempt: 1 },
    ]);
  });

  it('shows the newest attempt unless the pager is parked on another', () => {
    const rows = rowsOf(build(resent).state);
    expect(pageAttempts(rows, new Map()).map((r) => r.key)).toEqual(['m1', 'm4']);
    expect(pageAttempts(rows, new Map([[1, 0]])).map((r) => r.key)).toEqual(['m1', 'm2']);
    expect(pageAttempts(rows, new Map([[1, 9]])).map((r) => r.key)).toEqual(['m1', 'm4']);
    const plain = rowsOf(build([user(1), reply(2)]).state);
    expect(pageAttempts(plain, new Map())).toBe(plain);
  });
});

describe('dividers and turn ends', () => {
  it("place a snooze's start line after the position it began at and its return line after the one it came back at", () => {
    const applied = applyEvents(build([user(1), reply(2), user(5), user(7)]).state, [], {
      lastUpdated: 0,
      snoozeRecords: [
        {
          setId: 's',
          startSeq: 2,
          startedAt: 9,
          until: 20,
          endedAt: 20,
          endSeq: 5,
          endCause: 'time',
          outcome: { kind: 'none' },
          backCleared: false,
        },
      ],
    });
    expect(rowsOf(applied.state).map((r) => r.key)).toEqual([
      'm1',
      'm2',
      'snooze-start-9',
      'm5',
      'snooze-return-9',
      'm7',
    ]);
  });

  it('place a stop line after the row it ended on, and not move it as more arrives', () => {
    const a = build([user(1), reply(2)], [stopped('t1')], [user(3)]);
    expect(rowsOf(a.state).map((r) => r.key)).toEqual(['m1', 'm2', 'turn-end-t1', 'm3']);
  });

  it('draw a status-stated end that anchors nowhere at the end', () => {
    const lastEnd = { turnId: 't9', cause: 'stopped', stoppedBy: 'user' };
    const a = applyEvents(emptyRows(), [chatState(1, { state: 'idle', lastEnd })], {
      lastUpdated: 0,
    });
    const b = applyEvents(a.state, [user(1)], FACTS);
    expect(rowsOf(b.state).map((r) => r.key)).toEqual(['m1', 'turn-end-t9']);
  });
});

describe('window', () => {
  it('drops whole rows from the head, keeps an open question, and reports what left', () => {
    const { state } = build([
      permission(1, 'p'),
      user(2),
      reply(3),
      call(4, 'a'),
      call(5, 'b'),
      user(6),
      reply(7),
    ]);
    const cut = cutToWindow(state, 3);
    expect(cut.state.rows.map((r) => r.key)).toEqual(['pp', 'ta', 'm6', 'm7']);
    expect(cut.droppedBelow).toBe(3);
    expect(cutToWindow(cut.state, 10).state).toBe(cut.state);
    const next = applyEvents(cut.state, [reply(8)], FACTS);
    expect(next.problems).toEqual([]);
    const resolved = applyEvents(next.state, [answered('p')], FACTS);
    expect(rowsOf(resolved.state)[0]).toMatchObject({ entry: { permissionResolved: 'approve' } });
  });
});

describe('scale', () => {
  it('touches a bounded number of rows however long the chat is', () => {
    const history: ReturnType<typeof user>[] = [];
    for (let i = 0; i < 20000; i++)
      history.push(i % 4 === 0 ? user(i * 3) : call(i * 3, `c${i}`), result(i * 3 + 1, `c${i}`));
    let applied = applyEvents(emptyRows(), history, FACTS);
    expect(applied.problems).toEqual([]);
    const append = applyEvents(applied.state, [reply(70000), call(70001, 'tail')], FACTS);
    expect(append.changed.length).toBeLessThanOrEqual(3);
    const late = applyEvents(append.state, [result(70002, 'tail')], FACTS);
    expect(late.changed).toEqual(['ttail']);
    const older = applyEvents(emptyRows(), history.slice(1000), FACTS);
    const prepend = applyEvents(older.state, history.slice(0, 1000), FACTS);
    expect(prepend.changed.length).toBeLessThan(1000);
    applied = prepend;
  });
});

describe('what an event adds to an entry', () => {
  it('marks the entry a later frame says is branchable', () => {
    const { state } = build([user(1)], [reply(2, 'hi', { branchable: true })]);
    expect(rowsOf(state)[1]).toMatchObject({ entry: { branchable: true } });
  });

  it('counts the calls made before a message that reached the agent mid-turn', () => {
    const { state } = build([
      user(1),
      call(2, 'a'),
      call(3, 'b'),
      user(4, 'wait', { midTurn: true }),
    ]);
    expect(rowsOf(state)[2]).toMatchObject({ entry: { midTurn: true } });
  });

  it('keeps a sensitive action’s card on its row', () => {
    const sensitive: SensitiveCard = {
      actionId: 'chat.stop',
      area: 'other-chats',
      title: 'T',
      details: [],
      canAlways: true,
    };
    const { state } = build([permission(1, 'p', 'T', {}, sensitive)]);
    expect(rowsOf(state)[0]).toMatchObject({ entry: { permissionSensitive: sensitive } });
  });

  it('keeps that a request’s description is the agent’s own words', () => {
    const asked = permission(1, 'p') as Extract<WireEvent, { type: 'chat.permission_request' }>;
    const { state } = build([{ ...asked, request: { ...asked.request, agentWords: true } }]);
    expect(rowsOf(state)[0]).toMatchObject({ entry: { permissionAgentWords: true } });
  });

  it('keeps the approval a person gave when an interrupt then denies it', () => {
    const { state } = build([permission(1, 'p')], [answered('p')], [answered('p', false)]);
    expect(rowsOf(state)[0]).toMatchObject({
      entry: { permissionResolved: 'approve', permissionCancelled: true },
    });
  });

  it('replaces an artifact card in place when it is republished and says which url', () => {
    const artifact = (seq: number, title: string) =>
      ({
        type: 'chat.artifact',
        chatId: 'c1',
        seq,
        artifactId: 'a',
        title,
        url: '/a',
        path: '/a',
      }) as never;
    const first = build([user(1), artifact(2, 'one')]);
    const again = applyEvents(first.state, [reply(3), artifact(4, 'two')], FACTS);
    expect(again.republished).toEqual(['/a']);
    expect(rowsOf(again.state).map((r) => r.key)).toEqual(['m1', 'aa', 'm3']);
    expect(rowsOf(again.state)[1]).toMatchObject({ entry: { artifactTitle: 'two' } });
  });

  it('strips the voice tag and marks the turn as spoken', () => {
    const { state } = build([user(1, '[voice • web] hello')]);
    expect(rowsOf(state)[0]).toMatchObject({ entry: { content: 'hello', voice: true } });
  });

  it('keeps a compaction notice as its own row', () => {
    const { state } = build([
      user(1),
      {
        type: 'chat.message',
        chatId: 'c1',
        seq: 2,
        role: 'system',
        content: 'c',
        compaction: { trigger: 'auto', preTokens: 9 },
        line: { type: 'compaction', trigger: 'auto', preTokens: 9 },
      } as never,
    ]);
    expect(rowsOf(state)[1]).toMatchObject({
      kind: 'lines',
      entries: [{ line: { type: 'compaction', preTokens: 9 } }],
    });
  });
});
