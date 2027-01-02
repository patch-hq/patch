import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cardOf } from '@patch/wire/access';
import { Approvals } from '../../src/permissions/approvals.js';
import { chatsMoved } from '../../src/permissions/ended-chats.js';

const uses = [{ request: 'chat.stop', subject: { chat: 'other' } }] as never;
const rig = () => {
  const approvals = new Approvals(join(mkdtempSync(join(tmpdir(), 'ended-')), 'a'), {
    error: vi.fn(),
  });
  const opened = approvals.open({
    hostId: 'h1',
    chatId: 'c1',
    cardChatId: 'c1',
    digest: 'd',
    uses,
    levels: [],
    card: cardOf(uses, {
      chat: () => 'Other',
      computer: () => undefined,
      account: () => undefined,
    }),
  });
  if (typeof opened === 'string') throw new Error(opened);
  const toHost = vi.fn();
  const toApps = vi.fn();
  const forget = { forget: vi.fn(), forgetChat: vi.fn() };
  const move = (status: 'errored' | 'archived' | 'deleted') =>
    chatsMoved(
      { approvals, hostCards: forget, levels: forget, restrictedTurns: forget, toHost, toApps },
      [{ chatId: 'c1', status }],
    );
  return { approvals, id: opened.id, toHost, toApps, move };
};

describe('a chat that moves', () => {
  it('keeps its waiting request when it only errored', () => {
    const r = rig();
    r.move('errored');
    expect(r.approvals.waiting(r.id)).toBeDefined();
    expect(r.toHost).not.toHaveBeenCalled();
    expect(r.toApps).not.toHaveBeenCalled();
  });

  it.each(['archived', 'deleted'] as const)('closes its waiting request when %s', (status) => {
    const r = rig();
    r.move(status);
    expect(r.approvals.waiting(r.id)).toBeUndefined();
    expect(r.toHost).toHaveBeenCalledWith(
      'h1',
      expect.objectContaining({ requestId: r.id, decision: 'deny' }),
    );
    expect(r.toApps).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: r.id, withdrawn: true, cause: 'ended' }),
    );
  });
});
