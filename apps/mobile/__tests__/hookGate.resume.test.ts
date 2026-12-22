// A turn held for its hook check when the app died is checked again on the next
// start; blocked, it stays in the transcript with its files rather than going.
import { outbox, usePresenceStore } from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { phaseOf } from '@patch/outbox';
import type { HookCheckResponse } from '@patch/wire/hooks';

const check = vi.fn<() => Promise<HookCheckResponse>>();
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: () => check(),
}));

import { checkHeld, resumeOutbox } from '../src/lib/hookGate';
import { captureSends, resetOutbox } from './testUtils/outbox';

const held = () => ({
  chatId: 'c1',
  text: 'draft me',
  files: [
    {
      key: 'k1',
      name: 'a.png',
      mimeType: 'image/png',
      kind: 'image' as const,
      source: 'file:///a.png',
      ref: { id: 'k1', name: 'a.png', mimeType: 'image/png', kind: 'image' as const },
    },
  ],
  disabledTools: [],
  held: true,
});

describe('resumeOutbox', () => {
  beforeEach(() => usePresenceStore.setState({ connection: 'connected' }));
  afterEach(() => resetOutbox());

  it('keeps a blocked turn with its files, unsent', async () => {
    const sent = captureSends();
    check.mockResolvedValue({
      decision: 'block',
      results: [
        {
          hookId: 'h',
          hookName: 'H',
          status: 'ok',
          decision: 'block',
          analysis: 'no',
          durationMs: 0,
        },
      ],
    });
    const localId = await outbox.enqueue(held());
    await resumeOutbox();
    await vi.waitFor(() => expect(phaseOf(outbox.get('c1', localId)!)).toBe('notSent'));
    const entry = outbox.get('c1', localId)!;
    expect(entry.failure).toEqual({ stage: 'blocked', message: 'no' });
    expect(entry.files.map((f) => f.name)).toEqual(['a.png']);
    expect(sent).not.toHaveBeenCalled();
    sent.mockRestore();
  });

  it('releases an allowed turn to send', async () => {
    const sent = captureSends();
    check.mockResolvedValue({ decision: 'pass', results: [] });
    await outbox.enqueue(held());
    await resumeOutbox();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    sent.mockRestore();
  });
});

describe('checkHeld', () => {
  afterEach(() => resetOutbox());

  it('waits for the link rather than failing the check for want of one', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    check.mockReset().mockResolvedValue({ decision: 'allow', results: [] });
    const sent = captureSends();
    const localId = await outbox.enqueue(held());
    void checkHeld('c1', localId, () => undefined);
    await new Promise((r) => setTimeout(r, 20));
    expect(check).not.toHaveBeenCalled();
    usePresenceStore.setState({ connection: 'connected' });
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    sent.mockRestore();
  });
});
