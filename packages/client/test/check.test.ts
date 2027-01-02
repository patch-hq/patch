import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHALLENGE_LIFE_MS,
  CHECK_HEADER,
  CHECK_PROTOCOL,
  type CheckChallenge,
  type CheckState,
} from '@patch/wire';
import {
  answerRequest,
  cardShown,
  type OpenRequest,
  askToBeAllowed,
  changeFrames,
  outbox,
  CheckStopped,
  configureClient,
  deviceRequested,
  deviceResolved,
  proveAnswer,
  withdrawAsk,
  request,
  setDeviceChecker,
  useCheckStore,
  usePresenceStore,
  type CheckerStatus,
  type DeviceChecker,
} from '../src/index.js';
import { platformBase, wire } from './memory.js';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

const challenge = (id = 'c1', expiresAt = Date.now() + 60_000): CheckChallenge => ({
  id,
  message: `patch-check 1\nchallenge ${id}`,
  expiresAt,
  webauthn: { challenge: 'x', userId: 'u', userName: 'n' },
});

const state = (over: Partial<CheckState> = {}): CheckState => ({
  protocol: CHECK_PROTOCOL,
  required: true,
  setUp: true,
  broken: false,
  enrolled: true,
  devices: [{ surfaceId: 'other', kind: 'p256', label: 'Mac', addedAt: 1 }],
  requests: [],
  ...over,
});

let server: { state: CheckState; challenges: CheckChallenge[]; onChallenge?: () => CheckChallenge };
let fetchMock: ReturnType<typeof vi.fn>;
let prove: ReturnType<typeof vi.fn>;
let status: CheckerStatus;

const urls = (): string[] => fetchMock.mock.calls.map((c) => new URL(String(c[0])).pathname);

beforeEach(() => {
  configureClient({ ...platformBase });
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  changeFrames.takesChanges(true);
  usePresenceStore.getState().setServerProtocol(CHECK_PROTOCOL);
  useCheckStore.setState({ server: null, requests: [], answering: {}, join: null, notice: null });
  status = 'ready';
  prove = vi.fn(async (c: CheckChallenge) => ({
    id: c.id,
    kind: 'p256' as const,
    signature: 'sig',
  }));
  const checker: DeviceChecker = { kind: 'p256', status: async () => status, prove };
  setDeviceChecker(checker);
  server = { state: state(), challenges: [] };
  fetchMock = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/api/check/state') return json(server.state);
    if (path === '/api/check/challenge') return json({ required: true, ...challenge() });
    return json({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  changeFrames.dropped();
  for (const e of outbox.list()) outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
  setDeviceChecker(null);
  vi.unstubAllGlobals();
});

describe('proving an answer', () => {
  it('asks for the challenge, has the platform prove it, and hands back the proof', async () => {
    const got = await proveAnswer('r1', 'approve', 'Create a job');
    expect(got).toEqual({ ok: true, proof: { id: 'c1', kind: 'p256', signature: 'sig' } });
    expect(prove).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }),
      'Create a job',
      false,
    );
    const body = JSON.parse(
      String(fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/challenge'))![1].body),
    );
    expect(body).toEqual({ for: 'answer', requestId: 'r1', decision: 'approve' });
  });

  it('sets the first device up as it proves', async () => {
    server.state = state({ setUp: false, enrolled: false });
    await proveAnswer('r1', 'approve', 'x');
    expect(prove.mock.calls[0]![2]).toBe(true);
  });

  it('sends a plain answer to a server below the check, asking nothing', async () => {
    usePresenceStore.getState().setServerProtocol(CHECK_PROTOCOL - 1);
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a plain answer when the check is not required', async () => {
    server.state = state({ required: false });
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: true });
    expect(urls()).toEqual(['/api/check/state']);
    expect(prove).not.toHaveBeenCalled();
  });

  it('says a request that is over is over, and asks for no fingerprint', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === '/api/check/state'
        ? json(server.state)
        : json({ error: 'not_found', message: 'x' }, 404),
    );
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'ended' });
    expect(prove).not.toHaveBeenCalled();
  });

  it('reports a cancelled check as cancelled, with no proof', async () => {
    prove.mockResolvedValueOnce('cancelled');
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'cancelled' });
  });

  it.each([
    ['five minutes fast', -5 * 60_000],
    ['five minutes slow', 5 * 60_000],
  ])('is not judged against the server’s clock: a device %s still proves', async (_name, skew) => {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === '/api/check/state'
        ? json(server.state)
        : json({ required: true, ...challenge('skew', Date.now() + skew) }),
    );
    expect(await proveAnswer('r1', 'approve', 'x')).toMatchObject({ ok: true });
  });

  it('does not send a proof made more than a challenge lives after it arrived', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    prove.mockImplementationOnce(async (c: CheckChallenge) => {
      vi.setSystemTime(Date.now() + CHALLENGE_LIFE_MS);
      return { id: c.id, kind: 'p256' as const, signature: 's' };
    });
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'expired' });
    vi.useRealTimers();
  });

  it('waits for the greeting that names the server, and asks nothing of one that is older', async () => {
    usePresenceStore.setState({ serverProtocol: null });
    const proving = proveAnswer('r1', 'approve', 'x');
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
    usePresenceStore.getState().setServerProtocol(CHECK_PROTOCOL - 1);
    expect(await proving).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is told by an app that cannot check to update, without a prompt', async () => {
    setDeviceChecker(null);
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'update' });
    expect(urls()).toEqual(['/api/check/state']);
  });

  it.each([
    ['locked', 'locked'],
    ['unsupported', 'cannot-check'],
    ['no-lock', 'no-lock'],
    ['no-policy', 'no-policy'],
  ] as const)('stops before any challenge when the device is %s', async (s, stop) => {
    status = s;
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop });
    expect(urls()).toEqual(['/api/check/state']);
  });

  it('stops a device that is not in the list, and one the server cannot read', async () => {
    server.state = state({ enrolled: false });
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'unknown-device' });
    server.state = state({ broken: true });
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'unreadable' });
    expect(prove).not.toHaveBeenCalled();
  });

  it('says how to start again when no device is left to allow this one, and asks nobody', async () => {
    server.state = state({ enrolled: false, devices: [] });
    expect(await proveAnswer('r1', 'approve', 'x')).toEqual({ ok: false, stop: 'nobody-left' });
    expect(await askToBeAllowed()).toBe('nobody-left');
    expect(useCheckStore.getState().join).toBeNull();
    expect(prove).not.toHaveBeenCalled();
    expect(urls()).not.toContain('/api/check/requests');
  });

  it('keeps two cards apart: each is asked its own challenge and proved on its own', async () => {
    let n = 0;
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === '/api/check/state'
        ? json(server.state)
        : json({ required: true, ...challenge(`c${++n}`) }),
    );
    prove.mockImplementationOnce(async () => 'cancelled');
    const [a, b] = await Promise.all([
      proveAnswer('r1', 'approve', 'one'),
      proveAnswer('r2', 'approve', 'two'),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const asked = fetchMock.mock.calls
      .filter((c) => String(c[0]).endsWith('/challenge'))
      .map((c) => JSON.parse(String(c[1].body)).requestId);
    expect(asked.sort()).toEqual(['r1', 'r2']);
  });
});

describe('a checked call', () => {
  const refusal = (c: CheckChallenge) =>
    json({ error: 'check_required', message: 'x', challenge: c }, 403);

  it('is sent again, identical, with the proof in the header, and the prompt shown once', async () => {
    const calls: { headers: Headers; body: unknown }[] = [];
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/api/check/state') return json(server.state);
      calls.push({ headers: init.headers as Headers, body: init.body });
      return calls.length === 1 ? refusal(challenge('r')) : json({ done: true });
    });
    await expect(request('/api/devices', { method: 'POST', body: { a: 1 } })).resolves.toEqual({
      done: true,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.get(CHECK_HEADER)).toBeNull();
    expect(calls[1]!.body).toBe(calls[0]!.body);
    expect(
      JSON.parse(Buffer.from(calls[1]!.headers.get(CHECK_HEADER)!, 'base64url').toString()),
    ).toEqual({
      id: 'r',
      kind: 'p256',
      signature: 'sig',
    });
    expect(prove).toHaveBeenCalledTimes(1);
    expect(prove.mock.calls[0]![1]).toBe('Make a device token');
  });

  it('is not sent again when the check is cancelled', async () => {
    prove.mockResolvedValueOnce('cancelled');
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === '/api/check/state' ? json(server.state) : refusal(challenge()),
    );
    const failure = await request('/api/devices', { method: 'POST' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(CheckStopped);
    expect((failure as CheckStopped).stop).toBe('cancelled');
    expect(urls().filter((p) => p === '/api/devices')).toHaveLength(1);
  });

  it('says a proof the server refused did not hold, and does not prompt again by itself', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/api/check/state') return json(server.state);
      return fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/devices')).length === 1
        ? refusal(challenge())
        : json({ error: 'check_failed', message: 'Not approved: the check did not hold.' }, 403);
    });
    const failure = await request('/api/devices', { method: 'POST' }).catch((e: unknown) => e);
    expect((failure as CheckStopped).stop).toBe('failed');
    expect(prove).toHaveBeenCalledTimes(1);
    expect(urls().filter((p) => p === '/api/devices')).toHaveLength(2);
  });

  it('is told an old desktop app must update, and a passkey is never used instead', async () => {
    setDeviceChecker(null);
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === '/api/check/state' ? json(server.state) : refusal(challenge()),
    );
    const failure = await request('/api/devices', { method: 'POST' }).catch((e: unknown) => e);
    expect((failure as CheckStopped).stop).toBe('update');
  });

  it('starts asking to be allowed when the server does not know this device', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/api/check/state') return json(server.state);
      if (path === '/api/check/challenge') return json({ required: true, ...challenge('j') });
      if (path === '/api/check/requests') return json({ id: 'q1', expiresAt: Date.now() + 1000 });
      return json({ error: 'check_unknown_device', message: 'x' }, 403);
    });
    const failure = await request('/api/devices', { method: 'POST' }).catch((e: unknown) => e);
    expect((failure as CheckStopped).stop).toBe('unknown-device');
    await vi.waitFor(() =>
      expect(useCheckStore.getState().join).toEqual({
        phase: 'waiting',
        id: 'q1',
      }),
    );
  });
});

describe('asking to be allowed', () => {
  it('can be withdrawn: the request is denied by this device, and no word comes back as a denial', async () => {
    useCheckStore.setState({ join: { phase: 'waiting', id: 'q1' } });
    await withdrawAsk();
    expect(useCheckStore.getState().join).toBeNull();
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(new URL(String(url)).pathname).toBe('/api/check/requests/q1/deny');
    expect(init.method).toBe('POST');
    deviceResolved('q1', 'denied');
    expect(useCheckStore.getState().notice).toBeNull();
  });

  it('is withdrawn when the request is already gone', async () => {
    useCheckStore.setState({ join: { phase: 'waiting', id: 'q1' } });
    fetchMock.mockResolvedValueOnce(json({ error: 'not_found', message: 'x' }, 404));
    await expect(withdrawAsk()).resolves.toBeUndefined();
  });

  it('shows what became of the ask, and the others see a request come and go', () => {
    useCheckStore.setState({ join: { phase: 'waiting', id: 'q1' } });
    deviceRequested({ id: 'q2', label: 'Pixel', kind: 'p256', expiresAt: 5 });
    expect(useCheckStore.getState().requests.map((r) => r.id)).toEqual(['q2']);
    deviceResolved('q2', 'denied');
    expect(useCheckStore.getState().requests).toEqual([]);
    expect(useCheckStore.getState().join).not.toBeNull();
    deviceResolved('q1', 'allowed');
    expect(useCheckStore.getState().join).toBeNull();
    expect(useCheckStore.getState().notice).toBe('Allowed. Approve again.');
  });
});

describe('answering a card', () => {
  // Shown long ago, so a press counts.
  const card = (requestId: string): OpenRequest => {
    cardShown(requestId, 0);
    return {
      requestId,
      chatId: 'c1',
      group: 'patch',
      title: 'Create a job',
      details: [],
      buttons: { allow: 'Allow once', deny: 'Deny' },
      levels: [],
      screen: false,
      folderTrust: false,
    };
  };
  const answers = () =>
    wire.sent
      .flatMap((e) => (e.type === 'change' ? [e.event] : []))
      .filter((e) => e.type === 'chat.permission_response');

  it('leaves the card waiting when the check is cancelled, and sends nothing', async () => {
    prove.mockResolvedValueOnce('cancelled');
    await answerRequest(card('r1'), { allow: true });
    expect(useCheckStore.getState().answering['r1']).toBe('cancelled');
    expect(answers()).toEqual([]);
  });

  it('sends the proof with the answer', async () => {
    await answerRequest(card('r1'), { allow: true });
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      requestId: 'r1',
      approve: true,
      check: { id: 'c1', signature: 'sig' },
    });
    expect(useCheckStore.getState().answering['r1']).toBe('sent');
  });

  it('never asks for a check to deny', async () => {
    await answerRequest(card('r1'), { allow: false });
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(answers()[0]).not.toHaveProperty('check');
  });

  it('keeps two cards apart: one cancelled does not stop the other', async () => {
    prove.mockImplementationOnce(async () => 'cancelled');
    await Promise.all([
      answerRequest(card('r1'), { allow: true }),
      answerRequest(card('r2'), { allow: true }),
    ]);
    const held = useCheckStore.getState().answering;
    expect([held['r1'], held['r2']].sort()).toEqual(['cancelled', 'sent']);
  });

  const refuse = (message: string): void => {
    const change = wire.sent.filter((e) => e.type === 'change').at(-1)!;
    changeFrames.result({
      type: 'change.result',
      id: (change as { id: string }).id,
      outcome: 'refused',
      message,
    });
  };

  it('keeps the card open with the server’s reason when the proof is refused, and a deny still goes', async () => {
    await answerRequest(card('r1'), { allow: true });
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    refuse('Not approved: the check did not hold.');
    await vi.waitFor(() =>
      expect(useCheckStore.getState().answering['r1']).toEqual({
        refused: 'Not approved: the check did not hold.',
      }),
    );
    await answerRequest(card('r1'), { allow: false });
    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers()[1]).toMatchObject({ requestId: 'r1', approve: false });
  });

  it('sends a deny pressed while the approval is still on its way', async () => {
    await answerRequest(card('r1'), { allow: true });
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await answerRequest(card('r1'), { allow: false });
    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(answers()[1]).toMatchObject({ requestId: 'r1', approve: false });
  });

  it('sends only the deny pressed while the system’s window was still open', async () => {
    let finish!: () => void;
    prove.mockImplementationOnce(
      (c: CheckChallenge) =>
        new Promise((done) => {
          finish = () => done({ id: c.id, kind: 'p256', signature: 'sig' });
        }),
    );
    const approving = answerRequest(card('r1'), { allow: true });
    await vi.waitFor(() => expect(prove).toHaveBeenCalled());
    await answerRequest(card('r1'), { allow: false });
    finish();
    await approving;
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ approve: false });
    expect(outbox.list().map((e) => e.localId)).toEqual(['r1/deny']);
    // The deny is on its way; the host's echo settles it.
    expect(useCheckStore.getState().answering['r1']).toBe('sent');
  });

  it('lets the card be pressed again when the device could not keep the answer', async () => {
    const submit = vi.spyOn(outbox, 'submit').mockRejectedValueOnce(new Error('disk full'));
    await answerRequest(card('r1'), { allow: true });
    await vi.waitFor(() => expect(useCheckStore.getState().answering['r1']).toBeUndefined());
    expect(answers()).toEqual([]);
    submit.mockRestore();
    await answerRequest(card('r1'), { allow: true });
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
  });
});
