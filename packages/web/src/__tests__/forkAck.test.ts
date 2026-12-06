import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../stores/chatStore.js';
import { awaitForkAck } from '../stores/forkAck.js';

const entry = (seq: number) =>
  ({ kind: 'message', seq, role: 'user', content: `m${seq}` }) as never;
const graph = (activeBranchId: string) => ({ branches: [], activeBranchId }) as never;

afterEach(() => {
  vi.useRealTimers();
  useChatStore.setState({ timelines: {}, branchGraphs: {} });
});

describe('awaitForkAck', () => {
  it('on the host ack, reports the branch first and drops the turns from the fork down', async () => {
    useChatStore.setState({
      timelines: { c: [entry(0), entry(1), entry(2)] },
      branchGraphs: { c: graph('b0') },
    });
    const seen: Array<string | null> = [];
    const done = awaitForkAck('c', 1, (id) => {
      seen.push(id);
      expect(useChatStore.getState().timelines['c']).toHaveLength(3);
    });
    useChatStore.setState((s) => ({ branchGraphs: { ...s.branchGraphs, c: graph('b1') } }));
    await done;
    expect(seen).toEqual(['b1']);
    expect(useChatStore.getState().timelines['c']?.map((e) => e.seq)).toEqual([0]);
  });

  it('rejects, leaving the turns, when the host never confirms', async () => {
    vi.useFakeTimers();
    useChatStore.setState({
      timelines: { c: [entry(0), entry(1)] },
      branchGraphs: { c: graph('b0') },
    });
    const done = awaitForkAck('c', 1, () => undefined);
    const assertion = expect(done).rejects.toThrow('did not confirm');
    vi.advanceTimersByTime(15_001);
    await assertion;
    expect(useChatStore.getState().timelines['c']).toHaveLength(2);
  });
});
