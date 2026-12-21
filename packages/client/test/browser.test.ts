import { expect, it, vi } from 'vitest';
import {
  browserClosed,
  browserHandoffRaised,
  registerBrowserEvents,
  useBrowserHandoffStore,
} from '../src/index.js';
import { harness } from './connection/support.js';

const browser = () => useBrowserHandoffStore.getState();
const tab = { tabId: 'x', url: 'https://a.test', handedOff: false };
const status = (over: object = {}) => ({
  type: 'patch.browser_view.status',
  chatId: 'c1',
  active: false,
  tabs: [tab],
  ...over,
});
const handoff = (over: object = {}) => ({
  type: 'patch.browser_handoff.state',
  chatId: 'c1',
  handoffId: 'h1',
  tabId: 'x',
  status: 'waiting',
  reason: 'sign in',
  startedAt: 1,
  ...over,
});
const form = (fields: object[]) => ({
  type: 'patch.browser_view.form',
  chatId: 'c1',
  tabId: 'x',
  formId: 'f1',
  site: 'a.test',
  fields,
});

it('mirrors a chat’s browser, and says when a hand-off is raised or the browser closes', () => {
  const raised = vi.fn();
  const closed = vi.fn();
  const h = harness();
  registerBrowserEvents(h.conn);
  h.conn.listen(browserHandoffRaised, raised);
  h.conn.listen(browserClosed, closed);
  const socket = h.greeted();
  browser().reset();
  const frame = { tabId: 'x', data: 'jpg', width: 10, height: 10, url: 'u', title: 't' };

  socket.receive({ type: 'patch.browser_view.frame', chatId: 'c1', ...frame });
  socket.receive(status({ active: true, action: 'Clicking', since: 5 }));
  expect(browser().frames['c1']).toMatchObject(frame);
  expect(browser().status['c1']).toMatchObject({ action: 'Clicking', since: 5 });
  socket.receive(status());
  expect(browser().status['c1']).toEqual({ active: false, tabs: [tab] });

  socket.receive(handoff());
  socket.receive(handoff());
  socket.receive(form([{ field: 'pw', label: 'Password', kind: 'password' }]));
  expect(raised.mock.calls).toEqual([['c1']]);
  expect(browser().handoffs['c1']).toMatchObject({ handoffId: 'h1' });
  expect(browser().forms['c1']).toMatchObject({ formId: 'f1' });

  socket.receive(status({ tabs: [] }));
  expect(closed).not.toHaveBeenCalled();
  expect(browser().status['c1']).toBeUndefined();
  socket.receive(handoff({ status: 'ended' }));
  expect([browser().handoffs['c1'], browser().forms['c1']]).toEqual([undefined, undefined]);
  socket.receive(status({ tabs: [] }));
  expect(closed.mock.calls).toEqual([['c1']]);

  socket.receive(handoff({ handoffId: 'h2' }));
  socket.receive(form([]));
  browser().clearFrame('c1');
  browser().dismiss('c1');
  expect(raised).toHaveBeenCalledTimes(2);
  expect(
    browser().frames['c1'] ?? browser().handoffs['c1'] ?? browser().forms['c1'],
  ).toBeUndefined();
});
