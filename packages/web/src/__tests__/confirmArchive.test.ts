import { describe, it, expect, beforeEach, vi } from 'vitest';
import { confirmArchive } from '../lib/confirmArchive.js';
import { useUiStore } from '../stores/uiStore.js';
import type { ChatRow } from '../stores/types.js';
import { goalSetOf } from './goalFixtures.js';

const row = (goalSet: ChatRow['goalSet']) => ({ goalSet }) as ChatRow;
let confirm: ReturnType<typeof vi.fn>;

beforeEach(() => {
  confirm = vi.fn().mockResolvedValue(true);
  useUiStore.setState({ confirm } as never);
});

describe('confirmArchive', () => {
  it('does not ask when no chat has a goal', async () => {
    expect(await confirmArchive([row(null), undefined])).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(['met', 'impossible'] as const)('does not ask when the goal is %s', async (phase) => {
    expect(await confirmArchive([row(goalSetOf('x', { phase }))])).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(['working', 'needs_you', 'waiting', 'paused'] as const)(
    'asks when the goal is %s, saying it stops the goal and its watches',
    async (phase) => {
      await confirmArchive([row(goalSetOf('x', { phase }))]);
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Archiving stops the goal and its watches.' }),
      );
    },
  );

  it('returns the answer', async () => {
    confirm.mockResolvedValue(false);
    expect(await confirmArchive([row(goalSetOf('x'))])).toBe(false);
  });

  it('adds the warning to a confirm the caller already makes, and only when needed', async () => {
    const ask = { title: 'Archive project', message: 'Archive it?' };
    await confirmArchive([row(null)], ask);
    expect(confirm).toHaveBeenLastCalledWith(ask);
    await confirmArchive([row(null), row(goalSetOf('x'))], ask);
    expect(confirm).toHaveBeenLastCalledWith({
      ...ask,
      message: 'Archive it? Archiving stops the goal and its watches.',
    });
  });
});
