import { describe, expect, it, vi } from 'vitest';
import { Admission, type AdmissionHost } from '../src/chat/admission.js';
import type { SendInputOptions } from '../src/sendOptions.js';
import type { ChatState } from '../src/chatState.js';

function setup(over: Partial<Record<string, unknown>> = {}) {
  const emitted: unknown[] = [];
  const wire: unknown[] = [];
  const state = {
    statusSummary: null,
    statusKind: null,
    declaredStatus: null,
    turnSummary: 'old',
  } as unknown as ChatState;
  const host = {
    opts: { hostId: 'h1', emit: (e: unknown) => wire.push(e) },
    chatLog: { localIds: () => ['L-old'] },
    chatState: new Map(),
    metaStore: { read: () => undefined, update: vi.fn() },
    events: {
      branchIdFor: () => 'b0',
      emit: (e: unknown) => emitted.push(e),
    },
    logger: { info: vi.fn(), warn: vi.fn() },
    now: () => 1,
    emitState: vi.fn(),
    recovery: { parkedOnCredit: () => false, accept: vi.fn(), endRetries: vi.fn() },
    parks: { newTry: vi.fn() },
    delegates: { isDelegate: () => false },
    lifecycle: { userTurnAccepted: vi.fn() },
    hostFacts: { emit: vi.fn(() => emitted.push('facts')) },
    turnControl: { releaseForMessage: () => 0 },
    pump: { pumping: new Set<string>(), runningTurn: new Map(), sendInput: async () => {} },
    startup: { awaitingRecovery: new Set<string>() },
    pending: { holdQueue: vi.fn() },
    ...over,
  } as unknown as AdmissionHost;
  return { admission: new Admission(host), host, emitted, wire, state };
}

const req = (o: Partial<SendInputOptions> = {}): SendInputOptions =>
  ({ chatId: 'c1', message: 'hi', localId: 'L1', ...o }) as SendInputOptions;

describe('admission', () => {
  it('accepts a new message: facts first, then the ack', () => {
    const { admission, emitted, state } = setup();
    expect(admission.admit(req(), state)).toBe(true);
    expect(emitted).toEqual(['facts', { type: 'chat.input_ack', chatId: 'c1', localId: 'L1' }]);
    expect(state.turnSummary).toBeNull();
  });

  it('re-acks a repeat of a held id without running it', () => {
    const { admission, emitted, state } = setup();
    expect(admission.admit(req({ localId: 'L-old' }), state)).toBe(false);
    expect(emitted).toEqual([{ type: 'chat.input_ack', chatId: 'c1', localId: 'L-old' }]);
  });

  it('forgets what it has seen when a chat leaves', () => {
    const { admission, state } = setup();
    admission.admit(req(), state);
    expect(admission.admit(req(), state)).toBe(false);
    admission.forget('c1');
    expect(admission.admit(req(), state)).toBe(true);
  });

  it('does not run an owed turn that is already running', () => {
    const { admission, state } = setup({
      pump: { pumping: new Set(), runningTurn: new Map([['c1', { localId: 'L1', message: 'x' }]]) },
    });
    expect(admission.admit(req({ own: true }), state)).toBe(false);
  });

  it('sends a message back to the queue while the chat is busy, once', () => {
    const { admission, host, wire } = setup({ pump: { pumping: new Set(['c1']) } });
    expect(admission.sendBack(req())).toBe('sent');
    expect(wire).toHaveLength(1);
    expect(admission.sentBack.has('c1')).toBe(true);
    expect(host.pending.holdQueue).toHaveBeenCalledWith('c1');
    expect(admission.sendBack(req({ localId: 'L-old' }))).toBe(false);
  });

  it('submitInput resolves once the message is accepted, not when its turn ends', async () => {
    const { admission, host, state } = setup();
    let finish!: () => void;
    const turn = new Promise<void>((r) => (finish = r));
    (host.pump as { sendInput: unknown }).sendInput = async (r: SendInputOptions) => {
      admission.admit(r, state);
      await turn;
    };
    await admission.submitInput(req());
    finish();
  });
});
