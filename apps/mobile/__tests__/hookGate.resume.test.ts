// A turn held for its hook check when the app died is checked again on the next
// start; blocked, it stays in the transcript with its files rather than going.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { phaseOf } from '@patch/outbox';
import type { HookCheckResponse } from '@patch/wire/hooks';

const check = vi.fn<() => Promise<HookCheckResponse>>();
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: () => check(),
}));

import { outbox } from '../src/lib/outbox';
import { resumeOutbox } from '../src/lib/hookGate';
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
    await vi.waitFor(() => expect(phaseOf(outbox.get('c1', localId)!)).toBe('failed'));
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
