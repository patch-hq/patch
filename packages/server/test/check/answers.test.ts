import { describe, expect, it } from 'vitest';
import type { ChatSummary } from '@patch/wire';
import { CheckGate } from '../../src/check/gate.js';
import { CheckDevices } from '../../src/check/devices.js';
import { answerSubject } from '../../src/permissions/answers.js';
import { use } from '../../src/permissions/stance.js';
import { cardFrom, permissionsRig } from '../helpers/permissions-rig.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { p256Device } from './devices.js';

const rows: Record<string, ChatSummary> = Object.fromEntries(
  ['me', 'other'].map((chatId) => [
    chatId,
    { chatId, hostId: 'h1', name: chatId, folder: '/w', status: 'active' } as ChatSummary,
  ]),
);

function rig(required = true) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-check-answers-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const state = { required };
  const devices = new CheckDevices(join(dir, 'check-devices.json'), () => false, {
    error() {},
    info() {},
  });
  const gate = new CheckGate({
    now: () => 1_000_000,
    accountId: () => 'acc',
    computerUseOn: () => state.required,
    hostModes: () => ['ask'],
    labelOf: (id) => id,
    devices,
    log: { warn() {} },
  });
  const r = permissionsRig((id) => rows[id], 'ask', gate);
  const ask = async (text = 'hi') => {
    const { approvalId } = cardFrom(
      await r.permissions.permit({
        asker: { hostId: 'h1', chatId: 'me' },
        uses: [use('chat.send', { chat: 'other', text })],
        runs: { text },
      }),
    );
    return approvalId;
  };
  const proof = (
    approvalId: string,
    decision: 'approve' | 'approve_with_session_allow',
    device = p256Device(),
    first = true,
  ) => {
    const open = r.approvals.waiting(approvalId)!;
    const c = gate.challenge('phone', answerSubject(open, decision));
    return {
      id: c.id,
      kind: device.kind,
      signature: device.sign(c.message),
      ...(first ? { publicKey: device.publicKey } : {}),
    };
  };
  return { ...r, ask, proof, state, gate, devices };
}

describe('answering a sensitive card while the check is required', () => {
  it('refuses an approval with no proof, in words for an old app, and records nothing', async () => {
    const r = rig();
    const id = await r.ask();
    expect(await r.answer(id)).toEqual({ refused: expect.stringContaining('Update Patch') });
    expect(r.approvals.waiting(id)).toBeDefined();
  });

  it('approves with a proof, once, and sets the first device up', async () => {
    const r = rig();
    const id = await r.ask();
    const p = r.proof(id, 'approve');
    expect(await r.answer(id, 'approve', undefined, p)).toBe('pass');
    expect(r.approvals.waiting(id)).toBeUndefined();
    expect(r.devices.list()).toHaveLength(1);
  });

  it('refuses a proof made for another level', async () => {
    const r = rig();
    const id = await r.ask();
    const p = r.proof(id, 'approve');
    expect(await r.answer(id, 'approve', undefined, p, undefined, 'chat')).toHaveProperty(
      'refused',
    );
    expect(r.approvals.waiting(id)).toBeDefined();
  });

  it('refuses a proof made for another card', async () => {
    const r = rig();
    const one = await r.ask();
    const two = await r.ask('something else');
    const p = r.proof(one, 'approve');
    expect(await r.answer(two, 'approve', undefined, p)).toHaveProperty('refused');
    expect(r.approvals.waiting(two)).toBeDefined();
  });

  it('never needs the check to deny', async () => {
    const r = rig();
    const id = await r.ask();
    expect(await r.answer(id, 'deny')).toBe('pass');
    expect(r.approvals.waiting(id)).toBeUndefined();
  });

  it('refuses a notification button, which cannot show the check', async () => {
    const r = rig();
    const id = await r.ask();
    const p = r.proof(id, 'approve');
    expect(await r.answer(id, 'approve', undefined, p, true)).toEqual({
      refused: 'Open the chat to answer this.',
    });
    expect(r.approvals.waiting(id)).toBeDefined();
  });

  it('answers a card that was answered while the check ran as already answered', async () => {
    const r = rig();
    const id = await r.ask();
    const p = r.proof(id, 'approve');
    const pending = r.answer(id, 'approve', undefined, p);
    r.approvals.answer(id, 'denied');
    expect(await pending).toBe('pass');
  });

  it('needs no check when it is not required', async () => {
    const r = rig(false);
    const id = await r.ask();
    expect(r.answer(id)).toBe('pass');
    expect(r.approvals.waiting(id)).toBeUndefined();
  });
});
