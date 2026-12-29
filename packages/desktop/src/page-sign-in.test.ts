import { test } from 'node:test';
import assert from 'node:assert/strict';
import { servePageSignIn } from './page-sign-in';

type Call = (e: unknown, ...args: unknown[]) => unknown;

function served() {
  const channels = new Map<string, Call>();
  const rules = new Set<string>();
  const add = (name: string, rule: string, fn: unknown): void => {
    rules.add(rule);
    channels.set(name, fn as Call);
  };
  const saved: string[] = [];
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
  assert.equal(s.call('patch:device-key:sign', s.one, 'proof'), 'signed(proof)');
  assert.deepEqual([...s.rules], ['app']);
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

test('signing out leaves every window without a credential', () => {
  const s = served();
  s.call('patch:credential:save', s.one, null);
  assert.equal(s.call('patch:credential', s.two), null);
  assert.deepEqual(s.told, ['two patch:credential:changed']);
  assert.deepEqual(s.saved, []);
});

test('what is not a credential is refused', () => {
  const s = served();
  assert.throws(() => s.call('patch:credential:save', s.one, 'a b'), /expects a credential/);
  assert.equal(s.call('patch:credential', s.one), 'first.jwt.x');
});
