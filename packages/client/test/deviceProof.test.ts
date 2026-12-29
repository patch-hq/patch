// What the app does to show it holds its device key (spec/10 § Proof of the device key).

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  connectionProofMessage,
  DEVICE_PROOF_HEADER,
  DEVICE_PROOF_PROTOCOL,
  NEEDS_PROOF_ERROR,
} from '@patch/wire';
import { request, usePresenceStore } from '../src/index.js';
import { harness, type Harness } from './connection/support.js';

const fetchMock = vi.fn();
let h: Harness;
beforeEach(() => {
  usePresenceStore.setState({ serverProtocol: null, connection: 'disconnected' });
  fetchMock.mockReset().mockImplementation(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  h = harness();
  vi.mocked(h.platform.credential.sign).mockImplementation(async (m) => `signed:${m}`);
});
afterEach(() => vi.unstubAllGlobals());

const proofOn = (call: number): string | null =>
  ((fetchMock.mock.calls[call]![1] as RequestInit).headers as Headers).get(DEVICE_PROOF_HEADER);

it('signs the challenge the server sends as the socket opens', async () => {
  const socket = h.opened();
  socket.receive({ type: 'auth.challenge', challenge: 'once' });
  await vi.waitFor(() =>
    expect(socket.frames.at(-1)).toEqual({
      type: 'auth.proof',
      signature: `signed:${connectionProofMessage('jwt', 'once')}`,
    }),
  );
});

it('a call made before the server asked for proof is asked again with it, once connected', async () => {
  // No header value may hold a line break.
  vi.mocked(h.platform.credential.sign).mockResolvedValue('signature');
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: NEEDS_PROOF_ERROR }), { status: 403 }),
  );
  const asked = request('/api/x');
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(proofOn(0)).toBeNull();
  usePresenceStore.setState({ serverProtocol: DEVICE_PROOF_PROTOCOL, connection: 'connected' });
  await asked;
  expect(proofOn(1)).toMatch(/^\d+\.signature$/);
});
