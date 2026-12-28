import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, refreshJobTicks, useChatJobTicks, type JobTickState } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let state: JobTickState;
const Probe = ({ id }: { id: string }): null => {
  state = useChatJobTicks(id);
  return null;
};
const settle = (): Promise<void> =>
  act(async () => void (await new Promise((r) => setTimeout(r, 0))));
afterEach(() => vi.restoreAllMocks());

describe('scheduled jobs refreshed', () => {
  it('a chat the server answered keeps its answer when a later refresh fails; one never answered says why', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ticks = vi.spyOn(api, 'chatJobTicks').mockResolvedValue({ jobs: [] } as never);
    let tree!: ReturnType<typeof create>;
    act(() => void (tree = create(createElement(Probe, { id: 'a' }))));
    await settle();
    expect(state).toMatchObject({ jobs: [], error: null, loaded: true });
    ticks.mockRejectedValue(new Error('refused'));
    act(() => refreshJobTicks('a'));
    await settle();
    expect(state.error).toBeNull();
    act(() => tree.unmount());

    act(() => void (tree = create(createElement(Probe, { id: 'b' }))));
    await settle();
    expect(state.error).toBe('refused');
    act(() => tree.unmount());
  });
});
