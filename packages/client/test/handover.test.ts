import { expect, it } from 'vitest';
import { registerViewPositionEvents, useRemotePositionStore } from '../src/index.js';
import { authOk, harness } from './connection/support.js';

const position = (over: object = {}) => ({
  type: 'view_position.updated',
  page: 'chat',
  id: 'c1',
  surfaceId: 's2',
  updatedAt: 10,
  ...over,
});

it('holds each reported position, a snapshot only when it is the first after a greeting', () => {
  const h = harness();
  registerViewPositionEvents(h.conn);
  const socket = h.greeted();
  const remote = () => useRemotePositionStore.getState().remote;
  socket.receive(position());
  expect(remote()).toMatchObject({ id: 'c1', surfaceId: 's2', snapshot: true });
  socket.receive(position({ id: 'c2', surfaceId: 'surface' }));
  expect(remote()).toMatchObject({ id: 'c2', surfaceId: 'surface', snapshot: false });
  socket.receive(authOk());
  socket.receive(position());
  expect(remote()?.snapshot).toBe(true);
});
