// `patch notify speak-test` (spec/09 § Reaching the user).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerNotifyCommands, speakTestBody } from '../src/commands/notify.js';

test('notify has speak-test', () => {
  const program = new Command();
  registerNotifyCommands(program);
  const subs = program.commands.find((c) => c.name() === 'notify')!.commands.map((c) => c.name());
  assert.ok(subs.includes('speak-test'));
});

test('speak-test takes exactly one of --surface or --kind', () => {
  assert.deepEqual(speakTestBody('hi', { surface: 's1' }), { text: 'hi', surfaceId: 's1' });
  assert.deepEqual(speakTestBody('hi', { kind: 'desktop' }), { text: 'hi', kind: 'desktop' });
  assert.throws(() => speakTestBody('hi', {}), /exactly one/);
  assert.throws(() => speakTestBody('hi', { surface: 's', kind: 'mobile' }), /exactly one/);
  assert.throws(() => speakTestBody('hi', { kind: 'web' }), /desktop or mobile/);
});
