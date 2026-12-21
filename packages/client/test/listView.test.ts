import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIST_VIEW } from '@patch/wire';
import { configureDelivery, registerListViewEvents, useListViewStore } from '../src/index.js';
import { harness } from './connection/support.js';
import { platformBase, wire } from './memory.js';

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

it('says so when sending fails for any reason other than a missing link', () => {
  const h = harness();
  registerListViewEvents(h.conn);
  h.greeted();
  configureDelivery({
    ...platformBase.delivery!,
    send: () => {
      throw new Error('socket exploded');
    },
  });
  try {
    expect(() => useListViewStore.getState().set({ filter: 'failed' })).toThrow('socket exploded');
  } finally {
    configureDelivery(platformBase.delivery!);
  }
});

describe('what is kept on the device', () => {
  const start = async (stored: string) => {
    vi.resetModules();
    const m = await import('./memory.js');
    m.memory.set('patch.listView.v1', stored);
    return { m, client: await import('../src/index.js') };
  };

  it('opens on the last view, with the change the server had not answered still owed', async () => {
    const { client } = await start(
      JSON.stringify({
        view: { ...DEFAULT_LIST_VIEW, grouping: 'tasks' },
        owed: { grouping: 'tasks' },
      }),
    );
    const s = client.useListViewStore.getState();
    expect(s.grouping).toBe('tasks');
    expect(s.owed).toEqual({ grouping: 'tasks' });
  });

  it('drops a copy it cannot read and opens on the default', async () => {
    const { m, client } = await start('{"view":{"filter":"sideways"}}');
    expect(client.useListViewStore.getState().filter).toBe('all');
    expect(m.memory.has('patch.listView.v1')).toBe(false);
    client.useListViewStore.getState().apply({ ...DEFAULT_LIST_VIEW, filter: 'ready' });
    expect(JSON.parse(m.memory.get('patch.listView.v1')!)).toEqual({
      view: { ...DEFAULT_LIST_VIEW, filter: 'ready' },
      owed: {},
    });
  });
});
