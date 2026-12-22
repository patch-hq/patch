import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, useBaselineStore, useNavStore } from '../../src/index.js';
import '../memory.js';

const head = vi.spyOn(api, 'hostFileHead');
const key = 'h\n/p/a.md';

beforeEach(() => {
  useBaselineStore.getState()._reset();
  useNavStore.getState()._reset();
  vi.clearAllMocks();
});

describe('baselines', () => {
  it('holds the HEAD text, null when HEAD has none, and says why a read failed', async () => {
    head.mockResolvedValueOnce({ path: '/p/a.md', hasBaseline: true, content: 'old' });
    await useBaselineStore.getState().load('h', '/p/a.md');
    expect(useBaselineStore.getState().byFile[key]).toBe('old');

    head.mockResolvedValueOnce({ path: '/p/a.md', hasBaseline: false });
    await useBaselineStore.getState().load('h', '/p/a.md');
    expect(useBaselineStore.getState().byFile[key]).toBeNull();

    head.mockRejectedValueOnce(new Error('host offline'));
    await useBaselineStore.getState().load('h', '/p/a.md');
    expect(useBaselineStore.getState().errors[key]).toBe('host offline');
    expect(useBaselineStore.getState().byFile[key]).toBeNull();
  });

  it('holds an empty file as the empty text, and the text of a failure that is not an Error', async () => {
    head.mockResolvedValueOnce({ path: '/p/a.md', hasBaseline: true });
    await useBaselineStore.getState().load('h', '/p/a.md');
    expect(useBaselineStore.getState().byFile[key]).toBe('');

    head.mockRejectedValueOnce('gone');
    await useBaselineStore.getState().load('h', '/p/a.md');
    expect(useBaselineStore.getState().errors[key]).toBe('gone');
  });
});

describe('nav', () => {
  it('remembers the expanded folders per host', () => {
    useNavStore.getState().setExpanded('h', ['/a', '/a/b']);
    expect(useNavStore.getState().expanded).toEqual({ h: ['/a', '/a/b'] });
  });
});
