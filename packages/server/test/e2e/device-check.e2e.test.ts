// While Computer use is on, an approval on an app's own connection needs a signature from the device (spec/10
// § Device check): the real server, the host's own main(), and an app over a real socket.

import { accessAll } from '../helpers/access-body.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CheckChallengeAnswer } from '@patch/wire';
import { p256Device, type SoftDevice } from '../check/devices.js';
import { until } from './harness.js';
import { HOST, startWhole, type Card, type Whole } from './whole-host.js';

let w: Whole;
let agent: string;
beforeAll(async () => {
  w = await startWhole();
  await w.app.settings({ experimentalComputerUse: true });
  await until(
    async () => (await w.app.rest('GET', '/api/check/state')).body['required'] === true,
    5000,
    'the check is required',
  );
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  await w.app.settings(accessAll('ask'));
  agent = await w.app.chat('Agent');
});

const rename = (hostName: string) =>
  w.server(agent, 'POST', '/api/hosts/rename', { hostId: HOST, hostName });
const errors = () =>
  w.app.seen
    .filter((e) => e.type === 'chat.error')
    .map((e) => (e as unknown as { error: { message: string } }).error.message);

async function proofFor(card: Card, decision: 'approve', device: SoftDevice, first: boolean) {
  const { body } = await w.app.rest('POST', '/api/check/challenge', {
    for: 'answer',
    requestId: card.requestId,
    decision,
  });
  const challenge = body as unknown as Extract<CheckChallengeAnswer, { required: true }>;
  return {
    id: challenge.id,
    kind: device.kind,
    signature: device.sign(challenge.message),
    ...(first ? { publicKey: device.publicKey } : {}),
  };
}
const send = (card: Card, check?: object) =>
  w.app.client.send({
    type: 'chat.permission_response',
    chatId: card.chatId,
    requestId: card.requestId,
    approve: true,
    decision: 'approve',
    ...(check ? { check } : {}),
  } as never);

describe('an approval while Computer use is on', () => {
  const device = p256Device();

  it('is refused without a signature, and the card is still waiting', async () => {
    const before = errors().length;
    const asked = rename('Attic');
    const card = await w.app.card();
    send(card);
    await until(() => errors().length > before, 5000, 'the refusal');
    expect(errors().at(-1)).toContain('Update Patch');
    expect(w.registry.hostName(HOST)).not.toBe('Attic');
    w.app.answer(card, 'deny');
    expect((await asked.answer).status).toBe(403);
  });

  it('runs with one, and a denial needs none', async () => {
    const asked = rename('Cellar');
    const card = await w.app.card();
    send(card, await proofFor(card, 'approve', device, true));
    expect((await asked.answer).status).toBe(200);
    expect(w.registry.hostName(HOST)).toBe('Cellar');

    const denied = rename('Loft');
    w.app.answer(await w.app.card(), 'deny');
    expect((await denied.answer).status).toBe(403);
    expect(w.registry.hostName(HOST)).toBe('Cellar');
  });

  it('does not take a signature made for the same request by another device', async () => {
    const before = errors().length;
    const asked = rename('Shed');
    const card = await w.app.card();
    send(card, await proofFor(card, 'approve', p256Device(), true));
    await until(() => errors().length > before, 5000, 'the refusal');
    expect(w.registry.hostName(HOST)).not.toBe('Shed');
    w.app.answer(card, 'deny');
    await asked.answer;
  });
});

describe('what widens access needs the check, whatever the request is', () => {
  const device = p256Device();

  it('an answer at a wider level than once is refused without a signature', async () => {
    const before = errors().length;
    const asked = rename('Widened');
    const card = await w.app.card();
    w.app.answer(card, 'approve', { level: 'all-agents' });
    await until(() => errors().length > before, 5000, 'the refusal');
    expect(w.registry.hostName(HOST)).not.toBe('Widened');
    expect(JSON.stringify((await w.app.rest('GET', '/api/settings/shared')).body)).not.toContain(
      '"patch":"allow"',
    );
    w.app.answer(card, 'deny');
    expect((await asked.answer).status).toBe(403);
  });
});
