import { describe, it, expect, beforeEach, vi } from 'vitest';
import { errorCopy } from '@patch/wire';

const STORAGE_KEY = 'patch.tools.disabledByChat.v1';

/** A start of the client, with `saved` already on the device. */
async function start(saved?: string) {
  vi.resetModules();
  const m = await import('./memory.js');
  m.memory.clear();
  m.toasts.reset();
  if (saved !== undefined) m.memory.set(STORAGE_KEY, saved);
  const { useToolsStore } = await import('../src/index.js');
  return { m, store: () => useToolsStore.getState() };
}

describe('toolsStore — isDisabled / disabledFor', () => {
  it('every tool starts on for a chat that has never been touched', async () => {
    const { store } = await start();
    expect(store().isDisabled('c1', 'Bash')).toBe(false);
    expect(store().disabledFor('c1')).toEqual([]);
  });

  it('toggling a tool off, then on again, round-trips', async () => {
    const { store } = await start();
    store().toggle('c1', 'Bash');
    expect(store().isDisabled('c1', 'Bash')).toBe(true);
    expect(store().disabledFor('c1')).toEqual(['Bash']);

    store().toggle('c1', 'Bash');
    expect(store().isDisabled('c1', 'Bash')).toBe(false);
    expect(store().disabledFor('c1')).toEqual([]);
  });

  it('OFF sets are independent per chat', async () => {
    const { store } = await start();
    store().toggle('c1', 'Bash');
    store().toggle('c2', 'Read');
    expect(store().disabledFor('c1')).toEqual(['Bash']);
    expect(store().disabledFor('c2')).toEqual(['Read']);
  });

  it('persists across a start', async () => {
    const { m, store } = await start();
    store().toggle('c1', 'Bash');
    store().toggle('c1', 'mcp__patch__patch_spawn');
    const again = await start(m.memory.get(STORAGE_KEY));
    expect(again.store().disabledFor('c1')).toEqual(['Bash', 'mcp__patch__patch_spawn']);
  });

  it('an empty OFF set is removed from storage entirely, not kept as []', async () => {
    const { m, store } = await start();
    store().toggle('c1', 'Bash');
    store().toggle('c1', 'Bash');
    expect(JSON.parse(m.memory.get(STORAGE_KEY)!)).toEqual({});
  });
});

describe('toolsStore — a saved copy', () => {
  it('that cannot be read is told of, and every tool is on', async () => {
    const { m, store } = await start('{not json');
    expect(store().disabledByChat).toEqual({});
    expect(m.toasts.errors.map((e) => e.title)).toEqual([errorCopy.title('loadToolsFailed')]);
  });

  it('that is not an object of chats is told of, and every tool is on', async () => {
    for (const saved of ['[1,2,3]', '42', 'null']) {
      const { m, store } = await start(saved);
      expect(store().disabledByChat).toEqual({});
      expect(m.toasts.errors).toHaveLength(1);
    }
  });

  it('keeps the names that are text and drops a chat left with none', async () => {
    const { m, store } = await start(
      JSON.stringify({ c1: ['Bash', 42, null, 'Read'], c2: [42], c3: 'nope' }),
    );
    expect(store().disabledByChat).toEqual({ c1: ['Bash', 'Read'] });
    expect(m.toasts.errors).toEqual([]);
  });
});
