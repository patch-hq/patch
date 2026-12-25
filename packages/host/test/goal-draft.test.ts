import { describe, it, expect } from 'vitest';
import { draftGoalFor } from '../src/goalDraft.js';

describe('draftGoalFor', () => {
  const talk = {
    lastMessages: [{ role: 'user', content: 'refactor it', seq: 1, ts: 0 }],
    folder: '/w',
  };

  it('offers the drafted goal and sets nothing', async () => {
    const draft = async () => 'Finish the refactor';
    await expect(draftGoalFor(draft, 'c1', talk as never)).resolves.toBe('Finish the refactor');
  });

  it('says so when there is no conversation to draft from', async () => {
    const draft = async () => 'x';
    await expect(draftGoalFor(draft, 'c1', { ...talk, lastMessages: [] } as never)).rejects.toThrow(
      /no conversation/,
    );
  });

  it('says so when the draft fails', async () => {
    await expect(draftGoalFor(async () => null, 'c1', talk as never)).rejects.toThrow(
      /could not draft/,
    );
  });
});
