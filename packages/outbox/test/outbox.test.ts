import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttachmentRef, ChatInputEvent } from '@patch/wire';
import {
  HOLD_MS,
  NOT_CONFIRMED_IN_AN_HOUR,
  NOT_SENT_IN_AN_HOUR,
  Outbox,
  notSentReason,
  chatInputEvent,
  ensureDraftChat,
  phaseOf,
  type OutboxChange,
  type OutboxFile,
  type OutboxPorts,
  type OutboxTurn,
} from '../src/index.js';

const ref = (id: string): AttachmentRef => ({
  id,
  name: id,
  mimeType: 'image/png',
  kind: 'image',
});
const file = (key: string): OutboxFile => ({
  key,
  name: key,
  mimeType: 'image/png',
  kind: 'image',
  source: `file:///${key}`,
});
const turn = (chatId: string, text: string, files: OutboxFile[] = []): OutboxTurn => ({
  chatId,
  text,
  files,
  disabledTools: [],
});
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** An outbox over in-memory storage that survives being "killed" and recreated. */
function world(overrides: Partial<OutboxPorts> = {}) {
  const store = new Map<string, string>();
  const sent: ChatInputEvent[] = [];
  const uploads: string[] = [];
  const corrupted: string[] = [];
  const state = { linkUp: true, upload: (f: OutboxFile) => Promise.resolve(ref(f.key)) };
  const make = (): Outbox =>
    new Outbox({
      storage: {
        set: (k, v) => void store.set(k, v),
        delete: (k) => void store.delete(k),
        entries: (prefix) => [...store].filter(([k]) => k.startsWith(prefix)),
      },
      corrupt: (key) => void corrupted.push(key),
      promote: () => Promise.resolve({}),
      sendChange: () => Promise.resolve(),
      upload: (_e, f) => {
        uploads.push(f.key);
        return state.upload(f);
      },
      send: (event) => {
        if (!state.linkUp) throw new Error('not connected');
        sent.push(event);
      },
      ...overrides,
    });
  return { make, store, sent, uploads, corrupted, state };
}

afterEach(() => vi.useRealTimers());

describe('outbox', () => {
  it('stores a turn before enqueue returns, sends it, and removes it on ack', async () => {
    const w = world();
    const box = w.make();
    const changes: OutboxChange[] = [];
    box.subscribe((c) => changes.push(c));
    const localId = await box.enqueue(turn('c1', 'hello'));
    expect(w.store.has(`outbox/c1/${localId}`)).toBe(true);
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['hello']);
    box.ack('c1', localId);
    await settle();
    expect(w.store.size).toBe(0);
    expect(changes.at(-1)).toEqual({ type: 'remove', lane: 'c1', localId, delivered: true });
  });

  it('ignores a duplicate or unknown ack', async () => {
    const w = world();
    const box = w.make();
    const localId = await box.enqueue(turn('c1', 'a'));
    await settle();
    box.ack('c1', localId);
    box.ack('c1', localId);
    box.ack('c1', 'nope');
    expect(box.get('c1', localId)).toBeUndefined();
  });

  it('sends one turn per chat at a time, in order, and lanes are independent', async () => {
    const w = world();
    const box = w.make();
    const a = await box.enqueue(turn('c1', 'first'));
    await box.enqueue(turn('c1', 'second'));
    await box.enqueue(turn('c2', 'other'));
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['first', 'other']);
    box.ack('c1', a);
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['first', 'other', 'second']);
  });

  it('a slow upload holds back the turns behind it, an earlier-finishing one does not jump the queue', async () => {
    const w = world();
    let finish!: () => void;
    w.state.upload = (f) => new Promise((r) => (finish = () => r(ref(f.key))));
    const box = w.make();
    await box.enqueue(turn('c1', 'with image', [file('i1')]));
    await box.enqueue(turn('c1', 'text only'));
    await settle();
    expect(w.sent).toEqual([]);
    finish();
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['with image']);
    expect(w.sent[0]!.attachments).toEqual([ref('i1')]);
  });

  it('a failed upload holds the turns behind it until it is sent again', async () => {
    const w = world();
    w.state.upload = () => Promise.reject(new Error('boom'));
    const box = w.make();
    const changes: OutboxChange[] = [];
    box.subscribe((c) => changes.push(c));
    const bad = await box.enqueue(turn('c1', 'bad', [file('i1')]));
    await box.enqueue(turn('c1', 'good'));
    await settle();
    expect(w.sent).toEqual([]);
    expect(box.get('c1', bad)!.failure).toEqual({ stage: 'upload', message: 'boom' });
    expect(changes.filter((c) => c.type === 'failed')).toHaveLength(1);
    expect(phaseOf(box.get('c1', bad)!)).toBe('notSent');
    w.state.upload = (f) => Promise.resolve(ref(f.key));
    box.retry('c1', bad);
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['bad']);
    box.ack('c1', w.sent[0]!.localId);
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['bad', 'good']);
  });

  /** An upload held until its signal ends it, as one waiting for an offline host is. */
  const heldUpload: OutboxPorts['upload'] = (_e, _f, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );

  it('ends a held upload when its turn is discarded, and draws nothing for it after', async () => {
    let ended = false;
    const w = world({
      upload: (e, f, signal) => {
        signal.addEventListener('abort', () => (ended = true));
        return heldUpload(e, f, signal);
      },
    });
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'pic', [file('a')]));
    box.discard('c1', id);
    const after: string[] = [];
    box.subscribe((change) => after.push(change.type));
    await settle();
    expect(ended).toBe(true);
    expect(after).toEqual([]);
    expect(box.list()).toEqual([]);
  });

  it('a held upload ends with its turn’s hour, and Send again starts it over', async () => {
    vi.useFakeTimers();
    const w = world({ upload: heldUpload });
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'pic', [file('a')]));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(notSentReason(box.get('c1', id)!)).toBe(NOT_SENT_IN_AN_HOUR);
    box.retry('c1', id);
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    expect(box.get('c1', id)!.failure).toBeUndefined();
    box.discard('c1', id);
  });

  it('a file that lands after its turn was discarded brings nothing back', async () => {
    const w = world();
    let land!: () => void;
    w.state.upload = (f) => new Promise((r) => (land = () => r(ref(f.key))));
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'pic', [file('a')]));
    box.discard('c1', id);
    land();
    await settle();
    expect(w.sent).toEqual([]);
    expect(box.list()).toEqual([]);
  });

  it('Send again after the hour, with an upload still under way, starts over rather than failing', async () => {
    vi.useFakeTimers();
    const w = world();
    let fail!: () => void;
    w.state.upload = () => new Promise((_r, reject) => (fail = () => reject(new Error('gone'))));
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'pic', [file('a')]));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    box.retry('c1', id);
    w.state.upload = (f) => Promise.resolve(ref(f.key));
    fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sent).toHaveLength(1);
    expect(box.get('c1', id)!.failure).toBeUndefined();
  });

  it('uploads a turn’s files in parallel and keeps the refs that landed when one fails', async () => {
    const w = world();
    w.state.upload = (f) =>
      f.key === 'bad' ? Promise.reject(new Error('no')) : Promise.resolve(ref(f.key));
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x', [file('ok'), file('bad')]));
    await settle();
    const e = box.turn('c1', id)!;
    expect(e.files.map((f) => f.ref?.id)).toEqual(['ok', undefined]);
    w.state.upload = (f) => Promise.resolve(ref(f.key));
    box.retry('c1', id);
    await settle();
    expect(w.uploads).toEqual(['ok', 'bad', 'bad']);
  });

  it('promotes draft files once, before uploading what the draft did not have', async () => {
    const promote = vi.fn(() => Promise.resolve({ a: ref('promoted-a') }));
    const w = world({ promote });
    const box = w.make();
    await box.enqueue({ ...turn('c1', 'x', [file('a'), file('b')]), draftId: 'd1' });
    await settle();
    expect(promote).toHaveBeenCalledTimes(1);
    expect(w.uploads).toEqual(['b']);
    expect(w.sent[0]!.attachments!.map((r) => r.id)).toEqual(['promoted-a', 'b']);
  });

  it('a failed promote fails the turn; retry promotes again', async () => {
    let ok = false;
    const promote = vi.fn(() => (ok ? Promise.resolve({}) : Promise.reject(new Error('down'))));
    const w = world({ promote });
    const box = w.make();
    const id = await box.enqueue({ ...turn('c1', 'x', [file('a')]), draftId: 'd1' });
    await settle();
    expect(box.get('c1', id)!.failure?.stage).toBe('upload');
    ok = true;
    box.retry('c1', id);
    await settle();
    expect(promote).toHaveBeenCalledTimes(2);
    expect(w.sent).toHaveLength(1);
  });

  it('waits for the link, and however many times it drops it sends again and never calls the turn failed', async () => {
    const w = world();
    w.state.linkUp = false;
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x'));
    await settle();
    expect(w.sent).toEqual([]);
    w.state.linkUp = true;
    for (let i = 0; i < 6; i++) box.reconnected();
    expect(w.sent).toHaveLength(6);
    expect(w.sent.every((e) => e.localId === id)).toBe(true);
    expect(box.get('c1', id)!.failure).toBeUndefined();
  });

  it('a turn in flight is not held, and a returning host does not send it again', async () => {
    const w = world();
    const box = w.make();
    await box.enqueue(turn('c1', 'hi'));
    await settle();
    expect(w.sent).toHaveLength(1);
    expect(box.stats(true).waiting).toBe(0);
    box.hostReturned(() => true);
    expect(w.sent).toHaveLength(1);
  });

  it('a turn the host could not take yet is held until that host returns', async () => {
    const w = world();
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'hi'));
    await settle();
    box.tryLater('c1', 'someone-else');
    expect(box.stats(true).waiting).toBe(0);
    box.tryLater('c1', id);
    expect(box.stats(true).waiting).toBe(1);
    expect(box.get('c1', id)!.handedAt).toBeUndefined();
    box.hostReturned((lane) => lane === 'other');
    expect(w.sent).toHaveLength(1);
    box.hostReturned((lane) => lane === 'c1');
    expect(w.sent).toHaveLength(2);
    expect(box.stats(true).waiting).toBe(0);
  });

  it('a refusal names the turn it refuses: that turn is not sent, with its reason, and nothing else is touched', async () => {
    const w = world();
    const box = w.make();
    const changes: OutboxChange[] = [];
    box.subscribe((c) => changes.push(c));
    const a = await box.enqueue(turn('c1', 'a'));
    const b = await box.enqueue(turn('c1', 'b'));
    await settle();
    expect(box.refuse('c1', 'unrelated', 'No', 'raw')).toBe(false);
    expect(box.refuse('other', a, 'No', 'raw')).toBe(false);
    expect(box.get('c1', a)!.failure).toBeUndefined();
    expect(box.refuse('c1', a, 'Folder not found', 'folder_not_found: /x')).toBe(true);
    expect(box.get('c1', a)!.failure).toEqual({
      stage: 'send',
      message: 'Folder not found',
      detail: 'folder_not_found: /x',
      refused: true,
    });
    expect(changes.some((c) => c.type === 'remove' && c.delivered)).toBe(false);
    expect(phaseOf(box.get('c1', a)!)).toBe('notSent');
    expect(box.get('c1', b)).toBeDefined();
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['a']);
  });

  it('a turn handed to a dead socket is not sent at its hour, and says it was not confirmed', async () => {
    const w = world();
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x'));
    await settle();
    const entry = box.get('c1', id)!;
    expect(entry.handedAt).toBeTypeOf('number');
    expect(phaseOf(entry, Date.now() + HOLD_MS + 1)).toBe('notSent');
    expect(notSentReason(entry, Date.now() + HOLD_MS + 1)).toBe(NOT_CONFIRMED_IN_AN_HOUR);
  });

  it('a turn that never left the phone says it was not sent at its hour', async () => {
    const w = world();
    w.state.linkUp = false;
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x'));
    await settle();
    expect(notSentReason(box.get('c1', id)!, Date.now() + HOLD_MS + 1)).toBe(NOT_SENT_IN_AN_HOUR);
  });

  it('sending again an unconfirmed turn sends the same id, however often it is pressed', async () => {
    const w = world();
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x'));
    await settle();
    box.retry('c1', id);
    box.retry('c1', id);
    box.retry('c1', id);
    expect(w.sent.map((e) => e.localId)).toEqual([id, id, id, id]);
    expect(box.list()).toHaveLength(1);
    box.ack('c1', id);
    box.retry('c1', id);
    expect(w.sent).toHaveLength(4);
  });

  it('a turn stored under an id its caller derived is stored once, however often it is pressed', async () => {
    const w = world();
    const box = w.make();
    const first = await box.enqueue(turn('c1', 'x'), 'retry-4-1');
    const again = await box.enqueue(turn('c1', 'x'), 'retry-4-1');
    expect([first, again]).toEqual(['retry-4-1', 'retry-4-1']);
    await settle();
    expect(box.list()).toHaveLength(1);
    expect(w.sent.map((e) => e.localId)).toEqual(['retry-4-1', 'retry-4-1']);
  });

  it('sending again after the hour sends the same id with a new hour', async () => {
    vi.useFakeTimers();
    const w = world();
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x'));
    await vi.advanceTimersByTimeAsync(HOLD_MS + 1000);
    expect(phaseOf(box.get('c1', id)!)).toBe('notSent');
    box.retry('c1', id);
    expect(phaseOf(box.get('c1', id)!)).toBe('sending');
    expect(w.sent.map((e) => e.localId)).toEqual([id, id]);
  });

  it('keeps what an earlier version stored, so an update does not lose unsent messages', async () => {
    const w = world();
    w.store.set(
      'outbox/c1/m-my1cge1t-0-fu3p',
      `{"chatId":"c1","text":"hello","files":[],"disabledTools":["Bash"],"kind":"turn","localId":"m-my1cge1t-0-fu3p","at":${Date.now() * 1000},"promoted":true,"attempts":2,"failure":{"stage":"send","message":"not acknowledged"}}`,
    );
    const box = w.make();
    await box.resume();
    await settle();
    expect(w.sent.map((e) => [e.localId, e.message, e.disabledTools])).toEqual([
      ['m-my1cge1t-0-fu3p', 'hello', ['Bash']],
    ]);
    box.ack('c1', 'm-my1cge1t-0-fu3p');
    await settle();
    expect(w.store.size).toBe(0);
  });

  it('holds a turn until released, and discard withdraws it', async () => {
    const w = world();
    const box = w.make();
    const held = await box.enqueue({ ...turn('c1', 'held'), held: true });
    await box.enqueue(turn('c1', 'behind'));
    await settle();
    expect(phaseOf(box.get('c1', held)!)).toBe('held');
    expect(w.sent).toEqual([]);
    box.release('c1', held);
    box.release('c1', 'nope');
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['held']);
    const gone = await box.enqueue({ ...turn('c2', 'no'), held: true });
    box.discard('c2', gone);
    box.discard('c2', gone);
    await settle();
    expect(w.store.has(`outbox/c2/${gone}`)).toBe(false);
  });

  it('a blocked turn survives a restart with its files and sends anyway on retry', async () => {
    const w = world();
    const killed = w.make();
    const id = await killed.enqueue({ ...turn('c1', 'blocked', [file('i1')]), held: true });
    await settle();
    const box = w.make();
    await box.resume();
    box.block('c1', id, 'a hook said no');
    await settle();
    const blocked = box.turn('c1', id)!;
    expect(phaseOf(blocked)).toBe('notSent');
    expect(blocked.files.map((f) => f.key)).toEqual(['i1']);
    expect(w.sent).toEqual([]);
    const again = w.make();
    await again.resume();
    expect(phaseOf(again.get('c1', id)!)).toBe('notSent');
    again.retry('c1', id);
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['blocked']);
  });

  it('a stored value that cannot be read is reported by key and does not stop the others resuming', async () => {
    const w = world();
    const killed = w.make();
    w.state.linkUp = false;
    await killed.enqueue(turn('c1', 'good'));
    await settle();
    w.store.set('outbox/c1/m-garbage', '{"chatId":"c1","text":');
    w.state.linkUp = true;
    const box = w.make();
    await box.resume();
    await settle();
    expect(w.corrupted).toEqual(['outbox/c1/m-garbage']);
    expect(w.sent.map((e) => e.message)).toEqual(['good']);
    expect(w.store.has('outbox/c1/m-garbage')).toBe(true);
  });

  it('a failed turn gets another go after a restart', async () => {
    const w = world();
    w.state.upload = () => Promise.reject(new Error('disk full'));
    const first = w.make();
    const id = await first.enqueue(turn('c1', 'one', [file('i1')]));
    await settle();
    expect(phaseOf(first.get('c1', id)!)).toBe('notSent');
    w.state.upload = (f) => Promise.resolve(ref(f.key));
    const second = w.make();
    await second.resume();
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['one']);
  });

  it('a refused turn is not sent by a restart, only by the person', async () => {
    const w = world();
    const first = w.make();
    const id = await first.enqueue(turn('c1', 'no'));
    await settle();
    first.refuse('c1', id, 'Folder not found');
    await settle();
    const second = w.make();
    await second.resume();
    await settle();
    expect(phaseOf(second.get('c1', id)!)).toBe('notSent');
    expect(w.sent.map((e) => e.localId)).toEqual([id]);
    second.retry('c1', id);
    await settle();
    expect(w.sent.map((e) => e.localId)).toEqual([id, id]);
  });

  it('survives a kill mid-upload: the new outbox uploads and sends what was stored', async () => {
    const w = world();
    w.state.upload = () => new Promise(() => {});
    const killed = w.make();
    await killed.enqueue(turn('c1', 'one', [file('i1')]));
    await killed.enqueue(turn('c1', 'two'));
    await settle();
    expect(w.sent).toEqual([]);

    w.state.upload = (f) => Promise.resolve(ref(f.key));
    const revived = w.make();
    await revived.resume();
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['one']);
    revived.ack('c1', w.sent[0]!.localId);
    await settle();
    expect(w.sent.map((e) => e.message)).toEqual(['one', 'two']);
  });

  it('survives a kill mid-send: the new outbox sends the unacked turn again with the same localId', async () => {
    const w = world();
    const killed = w.make();
    const id = await killed.enqueue(turn('c1', 'one', [file('i1')]));
    await settle();
    const revived = w.make();
    await revived.resume();
    await settle();
    expect(w.sent.map((e) => e.localId)).toEqual([id, id]);
    expect(w.uploads).toEqual(['i1']);
    revived.ack('c1', id);
    await settle();
    expect(w.store.size).toBe(0);
  });

  it('keeps a failed turn failed across a restart', async () => {
    const w = world();
    w.state.upload = () => Promise.reject(new Error('boom'));
    const killed = w.make();
    const id = await killed.enqueue(turn('c1', 'x', [file('i1')]));
    await settle();
    const revived = w.make();
    await revived.resume();
    await settle();
    expect(revived.get('c1', id)!.failure).toBeDefined();
    expect(w.sent).toEqual([]);
  });

  it('rejects, and leaves nothing behind, when storage fails', async () => {
    const w = world({
      storage: {
        set: () => Promise.reject(new Error('disk full')),
        delete: () => undefined,
        entries: () => [],
      },
    });
    const box = w.make();
    const changes: OutboxChange[] = [];
    box.subscribe((c) => changes.push(c));
    await expect(box.enqueue(turn('c1', 'x'))).rejects.toThrow('disk full');
    expect(changes.at(-1)).toMatchObject({ type: 'remove', delivered: false });
    expect(w.sent).toEqual([]);
  });

  it('releases what the surface kept for an entry once it leaves', async () => {
    const release = vi.fn();
    const w = world({ release });
    const box = w.make();
    const id = await box.enqueue(turn('c1', 'x'));
    await settle();
    box.ack('c1', id);
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('sends an empty OFF set only when the person changed it here', async () => {
    const box = world().make();
    const kept = await box.enqueue(turn('c1', 'x'));
    const cleared = await box.enqueue({
      ...turn('c1', 'y'),
      disabledTools: [],
      toolsChanged: true,
    });
    expect(chatInputEvent(box.turn('c1', kept)!)).not.toHaveProperty('disabledTools');
    expect(chatInputEvent(box.turn('c1', cleared)!).disabledTools).toEqual([]);
  });

  it('builds the wire event from the entry', async () => {
    const w = world();
    const box = w.make();
    const id = await box.enqueue({
      ...turn('c1', 'x'),
      disabledTools: ['Bash'],
      retryOfSeq: 4,
      afterTurn: true,
    });
    expect(chatInputEvent(box.turn('c1', id)!)).toEqual({
      type: 'chat.input',
      chatId: 'c1',
      message: 'x',
      localId: id,
      disabledTools: ['Bash'],
      retryOfSeq: 4,
      afterTurn: true,
    });
  });

  it('keeps the card a turn answers through storage and sends it, and sends nothing for a turn that answers none', async () => {
    const w = world();
    const box = w.make();
    const answers = { decisionId: 'k1', picks: ['A'] };
    const id = await box.enqueue({ ...turn('c1', 'because'), answers });
    expect(chatInputEvent(box.turn('c1', id)!)).toMatchObject({ message: 'because', answers });
    const plain = await box.enqueue(turn('c1', 'hello'));
    expect(chatInputEvent(box.turn('c1', plain)!)).not.toHaveProperty('answers');
    const resumed = w.make();
    await resumed.resume();
    expect(chatInputEvent(resumed.turn('c1', id)!).answers).toEqual(answers);
  });

  it('keeps a restricted run’s words marked through storage, and sends them so', async () => {
    const w = world();
    const id = await w.make().enqueue({ ...turn('c1', 'Yes'), restricted: true });
    const resumed = w.make();
    await resumed.resume();
    expect(chatInputEvent(resumed.turn('c1', id)!)).toMatchObject({ restricted: true });
  });

  it('says on the wire that an MCP app wrote the turn', async () => {
    const box = world().make();
    const fromApp = { server: 'weather', tool: 'forecast' };
    const id = await box.enqueue({ ...turn('c1', 'x'), fromApp });
    expect(chatInputEvent(box.turn('c1', id)!)).toMatchObject({ message: 'x', fromApp });
  });
});

describe('ensureDraftChat', () => {
  it('creates the chat once for concurrent callers and commits it', async () => {
    const create = vi.fn((_localId: string) => Promise.resolve('chat-1'));
    const commit = vi.fn();
    const draft = { committed: undefined, create, commit };
    const [a, b] = await Promise.all([ensureDraftChat('d1', draft), ensureDraftChat('d1', draft)]);
    expect([a, b]).toEqual(['chat-1', 'chat-1']);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('d1');
    expect(commit).toHaveBeenCalledWith('chat-1');
  });

  it('returns the chat a draft already committed without creating one', async () => {
    const create = vi.fn();
    expect(await ensureDraftChat('d2', { committed: 'chat-2', create, commit: vi.fn() })).toBe(
      'chat-2',
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('lets the next caller try again after a failed creation', async () => {
    const create = vi
      .fn<(localId: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('chat-3');
    const draft = { committed: undefined, create, commit: vi.fn() };
    await expect(ensureDraftChat('d3', draft)).rejects.toThrow('offline');
    expect(await ensureDraftChat('d3', draft)).toBe('chat-3');
  });
});

// What an older build left in storage, in the shape it was stored in on main: `attempts` counted the times the
// entry was handed to the link (there is no `handedAt`), and nothing else is different.
describe('entries stored by the build before this one', () => {
  const NOW = 1_700_000_000_000;
  const stored = (over: object) =>
    JSON.stringify({ localId: 'old', at: NOW * 1000, attempts: 0, ...over });
  const oldTurn = (over: object = {}) =>
    stored({
      kind: 'turn',
      chatId: 'c1',
      text: 'hello',
      files: [],
      disabledTools: [],
      promoted: false,
      ...over,
    });
  const oldChange = (over: object = {}) =>
    stored({
      kind: 'change',
      name: 'chat.pin',
      lane: 'c1',
      body: { chatId: 'c1', pinned: true },
      ...over,
    });

  it('are resumed and sent: a turn never handed over, a turn handed over, and a change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW + 60_000);
    const sentChanges: string[] = [];
    const w = world({
      sendChange: (e) => {
        sentChanges.push(e.localId);
        return Promise.resolve();
      },
    });
    w.store.set('outbox/c1/t0', oldTurn({ localId: 't0', attempts: 0 }));
    w.store.set('outbox/c2/t1', oldTurn({ localId: 't1', chatId: 'c2', attempts: 3 }));
    w.store.set('outbox/c3/k1', oldChange({ localId: 'k1', lane: 'c3', attempts: 2 }));
    const box = w.make();
    await box.resume();
    await settle();
    expect(w.corrupted).toEqual([]);
    expect(w.sent.map((e) => e.localId).sort()).toEqual(['t0', 't1']);
    expect(sentChanges).toEqual(['k1']);
    expect(box.list().every((e) => e.failure === undefined)).toBe(true);
  });

  it('are not sent again past their hour, and say so; one handed over reads as not sent, as nothing records it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW + HOLD_MS + 60_000);
    const w = world();
    w.store.set('outbox/c1/t0', oldTurn({ localId: 't0', attempts: 0 }));
    w.store.set('outbox/c2/t1', oldTurn({ localId: 't1', chatId: 'c2', attempts: 3 }));
    const box = w.make();
    await box.resume();
    await settle();
    expect(w.sent).toEqual([]);
    expect(box.list().map((e) => [e.localId, phaseOf(e), notSentReason(e)])).toEqual([
      ['t0', 'notSent', NOT_SENT_IN_AN_HOUR],
      ['t1', 'notSent', NOT_SENT_IN_AN_HOUR],
    ]);
  });
});

describe('discarding a change that is being sent', () => {
  it('ends its send and frees its place, so changes behind it are not held up', async () => {
    const aborted: string[] = [];
    const sentIds: string[] = [];
    const w = world({
      sendChange: (e, signal) => {
        sentIds.push(e.localId);
        return new Promise<void>((_ok, fail) =>
          signal.addEventListener('abort', () => {
            aborted.push(e.localId);
            fail(new Error('ended'));
          }),
        );
      },
    });
    const box = w.make();
    const ids: string[] = [];
    // More than the outbox sends at once, each waiting on an answer that never comes.
    for (let n = 0; n < 7; n += 1)
      ids.push(await box.submit({ name: 'x', lane: `l${n}`, body: {}, localId: `k${n}` }));
    await settle();
    expect(aborted).toEqual([]);
    box.discard('l0', 'k0');
    await settle();
    expect(aborted).toEqual(['k0']);
    // The seventh, which was waiting for a place, now goes.
    box.discard('l1', 'k1');
    await settle();
    expect(aborted).toEqual(['k0', 'k1']);
    expect(sentIds).toContain('k6');
  });
});
