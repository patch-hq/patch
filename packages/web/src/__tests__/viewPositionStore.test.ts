import { beforeEach, describe, expect, it } from 'vitest';
import { useViewPositionStore } from '../stores/viewPositionStore.js';

const at = (seq: number) => ({ offset: 100, atBottom: false, anchor: { seq, delta: 3 } });

beforeEach(() => useViewPositionStore.setState({ scroll: null, chats: {} }));

describe('viewPositionStore scroll ownership', () => {
  it('remembers each chat’s position separately, for reopening', () => {
    const { setScroll } = useViewPositionStore.getState();
    setScroll('a', at(10));
    setScroll('b', { offset: 0, atBottom: true, anchor: null });
    const { chats } = useViewPositionStore.getState();
    expect(chats['a']?.anchor?.seq).toBe(10);
    expect(chats['b']?.atBottom).toBe(true);
  });

  it('reports a handover move only when the top message changes', () => {
    const { setScroll } = useViewPositionStore.getState();
    setScroll('a', at(10));
    const first = useViewPositionStore.getState().scroll;
    setScroll('a', { ...at(10), offset: 140 });
    expect(useViewPositionStore.getState().scroll).toBe(first);
    expect(useViewPositionStore.getState().chats['a']?.offset).toBe(140);
    setScroll('a', at(11));
    expect(useViewPositionStore.getState().scroll).toEqual({ chatId: 'a', seq: 11 });
  });
});
