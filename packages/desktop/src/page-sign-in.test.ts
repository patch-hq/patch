import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  connectionProofMessage,
  deviceKeyProofMessage,
  isProofForNow,
  renewalProofMessage,
  requestProofMessage,
} from '@patch/wire';
import { servePageSignIn } from './page-sign-in';

type Call = (e: unknown, ...args: unknown[]) => unknown;

function served(maySign: (message: string) => boolean = isProofForNow) {
  const channels = new Map<string, Call>();
  const rules = new Set<string>();
  const add = (name: string, rule: string, fn: unknown): void => {
    rules.add(rule);
    channels.set(name, fn as Call);
  };
  const saved: (string | null)[] = [];
  const told: string[] = [];
  const page = (name: string) => ({
    send: (channel: string, ...args: unknown[]) =>
      void told.push([name, channel, ...args].join(' ')),
  });
  const one = page('one');
  const two = page('two');
  servePageSignIn(
    { sync: add, on: (name: string, rule: string, fn: unknown) => (add(name, rule, fn), () => {}) },
    {
      credential: 'first.jwt.x',
      deviceKey: { publicKey: 'pub', sign: (m) => `signed(${m})` },
      maySign,
      save: (c) => void saved.push(c),
      pages: () => [one, two],
    },
  );
  const call = (name: string, sender: unknown, ...args: unknown[]): unknown =>
    channels.get(name)!({ sender }, ...args);
  return { call, saved, told, one, two, rules };
}

test('a page is given the credential and signatures, and nothing gives it the key', () => {
  const s = served();
  assert.equal(s.call('patch:credential', s.one), 'first.jwt.x');
  assert.equal(s.call('patch:device-key', s.one), 'pub');
  const now = Math.floor(Date.now() / 1000);
  for (const proof of [
    renewalProofMessage('first.jwt.x', now),
    deviceKeyProofMessage('first.jwt.x', 'pub', now),
    requestProofMessage('first.jwt.x', now),
    connectionProofMessage('first.jwt.x', 'a-challenge_1'),
  ]) {
    assert.equal(s.call('patch:device-key:sign', s.one, proof), `signed(${proof})`);
  }
  assert.deepEqual([...s.rules], ['app']);
});

test('script in a page cannot take away proofs for later, or a signature on anything else', () => {
  const s = served();
  const tomorrow = Math.floor(Date.now() / 1000) + 86_400;
  for (const message of [
    renewalProofMessage('first.jwt.x', tomorrow),
    deviceKeyProofMessage('first.jwt.x', 'pub', tomorrow),
    requestProofMessage('first.jwt.x', tomorrow),
    connectionProofMessage('first.jwt.x', `${tomorrow}\nmore`),
    'anything',
    { toString: () => requestProofMessage('first.jwt.x', tomorrow - 86_400) },
  ]) {
    assert.equal(s.call('patch:device-key:sign', s.one, message), null);
  }
});

test('a page cannot get a device check signature from the sign-in path', () => {
  const real =
    'patch-check 1\naccount a\ndevice d\nchallenge c n\nexpires 1\nfor answer\nsubject x';
  const now = Math.floor(Date.now() / 1000);
  const tries = [
    real,
    'patch-check 1\n',
    'patch-check',
    `patch-check 1\n${now}`,
    `patch-connection\nfirst.jwt.x\nc\n${real}`,
    `patch-request\n${real}\n${now}`,
    `patch-request\nfirst.jwt.x\n${now}\npatch-check 1\n`,
  ];
  // The shapes the sign-in accepts are fixed lines that cannot begin with a check message...
  const s = served();
  for (const message of tries) {
    assert.equal(isProofForNow(message), false, message);
    assert.equal(s.call('patch:device-key:sign', s.one, message), null);
  }
  // ...and even a sign-in path that accepted anything still refuses one.
  const open = served(() => true);
  for (const message of tries.slice(0, 4)) {
    assert.equal(open.call('patch:device-key:sign', open.one, message), null);
  }
  assert.equal(
    open.call('patch:device-key:sign', open.one, 'patch-renew\nx\n1'),
    'signed(patch-renew\nx\n1)',
  );
});

test('one window’s new credential is remembered, and the others are told to ask for it', () => {
  const s = served();
  s.call('patch:credential:save', s.one, 'second.jwt.x');
  assert.deepEqual(s.saved, ['second.jwt.x']);
  assert.deepEqual(s.told, ['two patch:credential:changed']);
  assert.equal(s.call('patch:credential', s.two), 'second.jwt.x');
  s.call('patch:credential:save', s.two, 'second.jwt.x');
  assert.equal(s.saved.length, 1);
});

test('signing out leaves every window, and the next launch, without a credential', () => {
  const s = served();
  s.call('patch:credential:save', s.one, null);
  assert.equal(s.call('patch:credential', s.two), null);
  assert.deepEqual(s.told, ['two patch:credential:changed']);
  assert.deepEqual(s.saved, [null]);
});

test('what is not a credential is refused', () => {
  const s = served();
  assert.throws(() => s.call('patch:credential:save', s.one, 'a b'), /expects a credential/);
  assert.equal(s.call('patch:credential', s.one), 'first.jwt.x');
});
