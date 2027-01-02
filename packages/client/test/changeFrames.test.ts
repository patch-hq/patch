import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TryLater } from '@patch/outbox';
import {
  answerEchoed,
  api,
  callStartRefused,
  forkEdit,
  changeFrames,
  changeKinds,
  changeNow,
  outbox,
  submitChange,
  usePresenceStore,
} from '../src/index.js';
import { stopBranch } from '../src/lib/sideThreadActions.js';
import { memory, toasts, wire } from './memory.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const signal = new AbortController().signal;
const stop = { type: 'chat.stop_request', chatId: 'c1' } as const;

beforeEach(() => {
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  wire.reset();
  toasts.reset();
  changeFrames.takesChanges(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  changeFrames.dropped();
  for (const e of outbox.list()) outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
});

describe('a frame sent as a change', () => {
  it('goes under its id and is done when the server says so', async () => {
    let done = false;
    const sent = changeFrames.send('ch1', stop, signal).then(() => (done = true));
    await settle();
    expect(wire.sent).toEqual([{ type: 'change', id: 'ch1', event: stop }]);
    expect(done).toBe(false);
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'done' });
    await sent;
    expect(done).toBe(true);
  });

  it('is refused with the server’s reason, and an answer for no change is ignored', async () => {
    const sent = changeFrames.send('ch1', stop, signal).catch((e: unknown) => e);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'other', outcome: 'done' });
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'refused', message: 'no' });
    expect(await sent).toEqual(new Error('no'));
  });

  it('waits for an answer no longer than the signal allows', async () => {
    const stopWaiting = new AbortController();
    const sent = changeFrames.send('ch1', stop, stopWaiting.signal).catch((e: unknown) => e);
    await settle();
    stopWaiting.abort(new Error('an hour'));
    expect(await sent).toEqual(new Error('an hour'));
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'done' });
  });

  it('is held for the link when the socket drops before the answer, and sent again with the same id', async () => {
    const sent = changeFrames.send('ch1', stop, signal).catch((e: unknown) => e);
    await settle();
    changeFrames.dropped();
    expect(await sent).toBeInstanceOf(TryLater);
  });

  it('is held when the socket cannot take it', async () => {
    wire.down = true;
    expect(await changeFrames.send('ch1', stop, signal).catch((e: unknown) => e)).toBeInstanceOf(
      TryLater,
    );
  });

  it('is done when the server says what it meant is no longer the case', async () => {
    const sent = changeFrames.send('ch1', stop, signal);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'stale' });
    await sent;
  });

  it('is held for its host when the server could not reach it, and sent again under the same id', async () => {
    const sent = changeFrames.send('ch1', stop, signal).catch((e: unknown) => e);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'later' });
    expect(await sent).toBeInstanceOf(TryLater);
    const again = changeFrames.send('ch1', stop, signal);
    await settle();
    expect(wire.sent.map((e) => (e as { id?: string }).id)).toEqual(['ch1', 'ch1']);
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'done' });
    await again;
  });

  it('sends a server that does not take changes the bare frame, without the turn it names', async () => {
    changeFrames.takesChanges(false);
    await changeFrames.send('ch1', { ...stop, turnId: 't1' }, signal);
    expect(wire.sent).toEqual([stop]);
  });

  it('goes bare to a server that does not take changes, and is done once sent', async () => {
    changeFrames.takesChanges(false);
    await changeFrames.send('ch1', stop, signal);
    expect(wire.sent).toEqual([stop]);
  });
});

describe('a stop, through the outbox', () => {
  it('sits in a lane of its own, and is taken off the outbox once the server has it', async () => {
    const kind = changeKinds['chat.stop'] as unknown as { lane(b: unknown): string };
    expect(kind.lane({ chatId: 'c1' })).not.toBe('c1');
    const id = await submitChange('chat.stop', { chatId: 'c1' });
    await settle();
    expect(wire.sent).toEqual([{ type: 'change', id, event: stop }]);
    expect(outbox.list().map((e) => e.localId)).toContain(id);
    changeFrames.result({ type: 'change.result', id, outcome: 'done' });
    await settle();
    expect(outbox.list().map((e) => e.localId)).not.toContain(id);
  });
});

vi.useRealTimers();

describe('every frame kind', () => {
  const cases = [
    ['chat.stop', { chatId: 'c1' }, { type: 'chat.stop_request', chatId: 'c1' }],
    [
      'chat.stop',
      { chatId: 'c1', branchId: 'b1' },
      { type: 'chat.stop_request', chatId: 'c1', branchId: 'b1' },
    ],
    [
      'chat.model',
      { chatId: 'c1', model: 'm' },
      { type: 'chat.model_request', chatId: 'c1', model: 'm' },
    ],
    [
      'chat.settings',
      { chatId: 'c1', permissionMode: 'plan' },
      { type: 'chat.settings', chatId: 'c1', permissionMode: 'plan' },
    ],
    [
      'chat.account',
      { chatId: 'c1', preferredAccountId: null },
      { type: 'chat.account_request', chatId: 'c1', preferredAccountId: null },
    ],
    ['chat.continue', { chatId: 'c1' }, { type: 'chat.continue_request', chatId: 'c1' }],
    [
      'chat.effort',
      { chatId: 'c1', effort: 'high' },
      { type: 'chat.effort_request', chatId: 'c1', effort: 'high' },
    ],
    [
      'chat.unqueue',
      { chatId: 'c1', localId: 'L1' },
      { type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' },
    ],
    [
      'chat.promote',
      { chatId: 'c1', localId: 'L1' },
      { type: 'chat.promote_request', chatId: 'c1', localId: 'L1' },
    ],
    [
      'chat.queueEdit',
      { chatId: 'c1', localId: 'L1', message: 'x' },
      { type: 'chat.edit_queued_request', chatId: 'c1', localId: 'L1', message: 'x' },
    ],
  ] as const;

  it.each(cases)(
    '%s sends its frame under the change id, and again the same',
    async (name, body, frame) => {
      const kind = changeKinds[name] as unknown as {
        lane(b: unknown): string;
        send(b: unknown, s: AbortSignal, id: string): Promise<void>;
      };
      expect(kind.lane(body)).toContain('c1');
      for (const id of ['a', 'a']) {
        const sent = kind.send(body, signal, id);
        await settle();
        changeFrames.result({ type: 'change.result', id, outcome: 'done' });
        await sent;
      }
      expect(wire.sent).toEqual([
        { type: 'change', id: 'a', event: frame },
        { type: 'change', id: 'a', event: frame },
      ]);
    },
  );
});

describe('a change nobody waits on', () => {
  it('says so when the device cannot store it', async () => {
    const store = vi.spyOn(outbox, 'submit').mockRejectedValueOnce(new Error('disk full'));
    changeNow('chat.continue', { chatId: 'c1' });
    await vi.waitFor(() => expect(toasts.errors).toHaveLength(1));
    store.mockRestore();
  });

  it('is said too for a branch stop', async () => {
    const store = vi.spyOn(outbox, 'submit').mockRejectedValueOnce(new Error('disk full'));
    stopBranch('c1', 'b1');
    await vi.waitFor(() => expect(toasts.errors).toHaveLength(1));
    store.mockRestore();
  });
});

describe('a change for a host that is away', () => {
  it('stays in the outbox, not failed, until the host is back, then goes again and is done', async () => {
    const id = await submitChange('chat.model', { chatId: 'c1', model: 'm' });
    await settle();
    expect(wire.sent).toHaveLength(1);
    changeFrames.result({ type: 'change.result', id, outcome: 'later' });
    await settle();
    const held = outbox.list().find((e) => e.localId === id);
    expect(held).toBeDefined();
    expect(held?.failure).toBeUndefined();
    expect(wire.sent).toHaveLength(1);
    outbox.hostReturned(() => true);
    await settle();
    expect(wire.sent).toHaveLength(2);
    expect(wire.sent[1]).toEqual(wire.sent[0]);
    changeFrames.result({ type: 'change.result', id, outcome: 'done' });
    await settle();
    expect(outbox.list().map((e) => e.localId)).not.toContain(id);
  });
});

describe('an answer to a permission card', () => {
  const answer = {
    type: 'chat.permission_response',
    chatId: 'c1',
    requestId: 'r1',
    approve: true,
  } as const;
  const held = () => outbox.list().filter((e) => e.kind === 'change' && e.name === 'chat.answer');

  it('is not done when the server has it, only when the host echoes it', async () => {
    await submitChange('chat.answer', answer);
    await settle();
    expect(wire.sent).toEqual([{ type: 'change', id: 'r1', event: answer }]);
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'done' });
    await settle();
    expect(held()).toHaveLength(1);
    answerEchoed('c1', 'r1');
    await settle();
    expect(held()).toHaveLength(0);
  });

  it('a deny has an id of its own, and the echo ends it whether or not it was waited on', async () => {
    await submitChange('chat.answer', { ...answer, approve: false });
    await settle();
    expect(wire.sent.map((e) => (e as { id?: string }).id)).toEqual(['r1/deny']);
    changeFrames.result({ type: 'change.result', id: 'r1/deny', outcome: 'later' });
    await settle();
    answerEchoed('c1', 'r1');
    await settle();
    expect(held()).toHaveLength(0);
  });

  it('pressed twice is one answer', async () => {
    await submitChange('chat.answer', answer);
    await submitChange('chat.answer', answer);
    await settle();
    expect(held()).toHaveLength(1);
  });

  it('goes again, under the same id, when the socket drops before the echo, and the host’s repeat echo ends it', async () => {
    await submitChange('chat.answer', answer);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'done' });
    changeFrames.dropped();
    await settle();
    outbox.reconnected();
    await settle();
    expect(wire.sent.map((e) => (e as { id?: string }).id)).toEqual(['r1', 'r1']);
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'done' });
    answerEchoed('c1', 'r1');
    await settle();
    expect(held()).toHaveLength(0);
  });

  it('goes again when its host returns before the echo, and settles once', async () => {
    await submitChange('chat.answer', answer);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'done' });
    await settle();
    // The host restarted with the answer unhandled: our socket is up and no echo comes.
    expect(wire.sent).toHaveLength(1);
    changeFrames.hostBack((chatId) => chatId === 'c1');
    await settle();
    expect(wire.sent.map((e) => (e as { id?: string }).id)).toEqual(['r1', 'r1']);
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'done' });
    answerEchoed('c1', 'r1');
    await settle();
    expect(held()).toHaveLength(0);
    expect(wire.sent).toHaveLength(2);
  });

  it('is not sent again for another host’s return', async () => {
    await submitChange('chat.answer', answer);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'done' });
    changeFrames.hostBack((chatId) => chatId === 'other');
    await settle();
    expect(wire.sent).toHaveLength(1);
  });

  it('is done by an echo that comes while it is parked for an away host, or after a reload', async () => {
    await submitChange('chat.answer', answer);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'r1', outcome: 'later' });
    await settle();
    expect(held()).toHaveLength(1);
    answerEchoed('c1', 'r1');
    await settle();
    expect(held()).toHaveLength(0);
  });
});

describe('a command for a call', () => {
  const end = { type: 'call.command', requestId: 'end-1', op: 'end', callId: 'k1' } as const;

  it('is done when the server hands it on', async () => {
    await submitChange('call.command', end);
    await settle();
    expect(wire.sent).toEqual([{ type: 'change', id: 'end-1', event: end }]);
    changeFrames.result({ type: 'change.result', id: 'end-1', outcome: 'done' });
    await settle();
    expect(outbox.list()).toHaveLength(0);
  });

  it('is not held for an away host: it says so and is gone', async () => {
    await submitChange('call.command', end);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'end-1', outcome: 'later' });
    await settle();
    expect(toasts.errors).toHaveLength(1);
    expect(outbox.list()).toHaveLength(0);
  });
});

describe('a call started on a chat still being made', () => {
  const spawn = { chatId: 'n1', hostId: 'h1', folder: '/f' };
  const start = () =>
    submitChange('call.command', {
      type: 'call.command',
      requestId: 'start-1',
      op: 'start',
      chatId: 'n1',
      askedAt: Date.now(),
    });
  const spawning = () => {
    let made!: () => void;
    let refused!: (e: Error) => void;
    vi.spyOn(api, 'createChat').mockReturnValue(
      new Promise((resolve, reject) => {
        made = () => resolve({ chatId: 'n1', folder: '/f', status: 'pending' });
        refused = reject;
      }),
    );
    return { made: () => made(), refused: (e: Error) => refused(e) };
  };
  const starts = () => wire.sent.filter((e) => (e as { id?: string }).id === 'start-1');

  it('goes only once the chat is made', async () => {
    const chat = spawning();
    await submitChange('chat.spawn', spawn);
    await start();
    await settle();
    expect(starts()).toHaveLength(0);
    chat.made();
    await settle();
    expect(starts()).toHaveLength(1);
  });

  it('is not sent when the chat is refused: the chat says why, and the call stops waiting', async () => {
    const chat = spawning();
    const stopped = vi.fn();
    const off = callStartRefused.subscribe(stopped);
    await submitChange('chat.spawn', spawn);
    await start();
    chat.refused(new Error('no'));
    await settle();
    off();
    expect(starts()).toHaveLength(0);
    expect(toasts.errors).toHaveLength(0);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(outbox.list().map((e) => e.kind === 'change' && e.name)).toEqual(['chat.spawn']);
  });

  it('is not sent when it was hung up before the chat was made', async () => {
    const chat = spawning();
    await submitChange('chat.spawn', spawn);
    await start();
    await settle();
    outbox.discard('call/n1', 'start-1');
    chat.made();
    await settle();
    expect(starts()).toHaveLength(0);
    expect(toasts.errors).toHaveLength(0);
  });
});

describe('an edit that forks the chat', () => {
  const edit = (message: string) =>
    ({ type: 'chat.fork_request', chatId: 'c1', seq: 4, message }) as const;
  const forks = () => outbox.list().filter((e) => e.kind === 'change' && e.name === 'chat.fork');
  const sentForks = () => wire.sent.filter((e) => (e as { type: string }).type === 'change');

  it('pressed twice while the first still waits is the one fork', async () => {
    forkEdit(edit('again'));
    forkEdit(edit('again'));
    await settle();
    expect(forks()).toHaveLength(1);
    expect(sentForks()).toHaveLength(1);
  });

  it('the same edit once the first has landed is a second fork, under a fresh id', async () => {
    forkEdit(edit('again'));
    await settle();
    const first = (wire.sent[0] as { id: string }).id;
    changeFrames.result({ type: 'change.result', id: first, outcome: 'done' });
    await settle();
    expect(forks()).toHaveLength(0);
    forkEdit(edit('again'));
    await settle();
    const second = (wire.sent[1] as { id: string }).id;
    expect(second).not.toBe(first);
    expect(wire.sent).toHaveLength(2);
  });

  it('is not mistaken for another kind of change waiting', async () => {
    await submitChange('chat.model', { chatId: 'c1', model: 'm' });
    forkEdit(edit('x'));
    await settle();
    expect(forks()).toHaveLength(1);
  });

  it('a different edit while one waits is its own fork', async () => {
    forkEdit(edit('a'));
    forkEdit(edit('b'));
    await settle();
    expect(forks()).toHaveLength(2);
  });
});

describe('the lane of an answer or a call command', () => {
  it('is the chat’s when it names one, and its own when it does not', () => {
    const lane = (name: 'chat.answer' | 'call.command', body: object) =>
      (changeKinds[name] as unknown as { lane(b: unknown): string }).lane(body);
    expect(lane('chat.answer', { chatId: 'c1', requestId: 'r' })).toBe('c1/answer/r');
    expect(lane('chat.answer', { requestId: 'r' })).toBe('chat/answer/r');
    expect(lane('call.command', { callId: 'k', chatId: 'c', requestId: 'q' })).toBe('call/k');
    expect(lane('call.command', { chatId: 'c', requestId: 'q' })).toBe('call/c');
    expect(lane('call.command', { requestId: 'q' })).toBe('call/q');
  });

  it('an answer that names no chat is sent, and goes again for any host’s return', async () => {
    await submitChange('chat.answer', {
      type: 'chat.permission_response',
      requestId: 'nochat',
      approve: true,
    });
    await settle();
    changeFrames.result({ type: 'change.result', id: 'nochat', outcome: 'done' });
    changeFrames.hostBack(() => true);
    await settle();
    expect(wire.sent).toHaveLength(2);
  });

  it('a call command that ends in the caller’s own abort is not told as a failure', async () => {
    const stop = new AbortController();
    const sent = changeKinds['call.command'].send(
      { type: 'call.command', requestId: 'q', op: 'end', callId: 'k' },
      stop.signal,
      'q',
    );
    await settle();
    stop.abort(new Error('hold ended'));
    await expect(sent).rejects.toThrow('hold ended');
    expect(toasts.errors).toHaveLength(0);
  });

  it('a call command refused for a reason other than the host being away is told as a failure', async () => {
    const sent = changeKinds['call.command'].send(
      { type: 'call.command', requestId: 'q2', op: 'end', callId: 'k' },
      new AbortController().signal,
      'q2',
    );
    await settle();
    changeFrames.result({ type: 'change.result', id: 'q2', outcome: 'refused', message: 'no' });
    await sent;
    expect(toasts.errors).toHaveLength(1);
  });
});
