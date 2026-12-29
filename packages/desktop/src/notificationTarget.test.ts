import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationClickPath } from './notificationTarget';

test('batch and sign-in toasts never open a chat, whatever chatId they carry', () => {
  assert.equal(notificationClickPath('batch', 'batch_ready'), '/batch');
  assert.equal(notificationClickPath('sign-in', 'account-sign-in'), '/settings/providers');
});

test('a device sign-in request toast opens no route', () => {
  assert.equal(notificationClickPath('signin-request', 'signin-request'), null);
});

test('a host-health toast opens the hosts settings, not a chat', () => {
  assert.equal(notificationClickPath('host-health', 'host-health'), '/settings/hosts');
});

test('a host-health toast for a host opens that host', () => {
  assert.equal(
    notificationClickPath('host-health', 'host-health', 'mac mini'),
    '/settings/hosts?host=mac%20mini',
  );
});

test('an ordinary toast opens its chat, and one with no chat opens nothing', () => {
  assert.equal(notificationClickPath('message', 'c1'), '/chats/c1');
  assert.equal(notificationClickPath(undefined, 'c1'), '/chats/c1');
  assert.equal(notificationClickPath(undefined, undefined), null);
});

test('a chat id cannot name another page of the app', () => {
  const path = notificationClickPath('message', '../web?url=https://x.example')!;
  assert.match(new URL(path, 'https://app.example').pathname, /^\/chats\/[^/]+$/);
});

test('an ask toast opens its chat on the card', () => {
  assert.equal(notificationClickPath('ask', 'c1', undefined, 'd 1'), '/chats/c1?card=d%201');
});
