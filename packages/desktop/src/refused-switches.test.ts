import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REFUSED_SWITCHES, refusal } from './refused-switches';

const started = (name: string | null, over: { packaged?: boolean; inspected?: boolean } = {}) =>
  refusal({ packaged: true, inspected: false, hasSwitch: (s) => s === name, ...over });

test('the packaged app refuses a debugging port, and every switch that hands its page to another program', () => {
  assert.match(started('remote-debugging-port') ?? '', /does not run with --remote-debugging-port/);
  for (const name of REFUSED_SWITCHES) assert.match(started(name) ?? '', new RegExp(`--${name}:`));
});

test('the packaged app starts with any other switch', () => {
  assert.equal(started(null), null);
  assert.equal(started('ozone-platform'), null);
});

test('the app run from source, and the copy made for tests, can be debugged', () => {
  assert.equal(started('remote-debugging-port', { packaged: false }), null);
  assert.equal(started('remote-debugging-port', { inspected: true }), null);
});
