import { beforeEach, expect, it } from 'vitest';
import { DEFAULT_LIST_VIEW } from '@patch/wire';
import { registerListViewEvents, useListViewStore } from '../src/index.js';
import { harness } from './connection/support.js';
import { wire } from './memory.js';

const updated = (over: object = {}) => ({
  type: 'list_view.updated',
  ...DEFAULT_LIST_VIEW,
  ...over,
});
const view = () => {
  const { filter, grouping, chatSort, groupSort, owed } = useListViewStore.getState();
  return { filter, grouping, chatSort, groupSort, owed };
};

beforeEach(() => {
  useListViewStore.setState({ ...DEFAULT_LIST_VIEW, owed: {} });
});

it('takes the view another surface chose', () => {
  const h = harness();
  registerListViewEvents(h.conn);
  const socket = h.greeted();
  socket.receive(updated({ filter: 'working', chatSort: 'name' }));
  expect(view()).toMatchObject({ filter: 'working', chatSort: 'name', owed: {} });
});

it('sends a change and holds it until the server answers with it', () => {
  const h = harness();
  registerListViewEvents(h.conn);
  const socket = h.greeted();
  wire.reset();
  useListViewStore.getState().set({ filter: 'ready' });
  expect(wire.sent).toEqual([{ type: 'list_view.set', filter: 'ready' }]);
  socket.receive(updated());
  expect(view().filter).toBe('ready');
  socket.receive(updated({ filter: 'ready' }));
  expect(view()).toMatchObject({ filter: 'ready', owed: {} });
  socket.receive(updated({ filter: 'failed' }));
  expect(view().filter).toBe('failed');
});

it('keeps a change made offline over the greeting and sends it once the link is back', () => {
  const h = harness();
  registerListViewEvents(h.conn);
  wire.reset();
  wire.down = true;
  useListViewStore.getState().set({ grouping: 'status' });
  expect(wire.sent).toEqual([]);
  wire.down = false;
  const socket = h.greeted();
  expect(wire.sent).toEqual([{ type: 'list_view.set', grouping: 'status' }]);
  socket.receive(updated());
  expect(view().grouping).toBe('status');
  socket.receive(updated({ grouping: 'status' }));
  expect(view()).toMatchObject({ grouping: 'status', owed: {} });
});
