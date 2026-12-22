import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { soundFile, soundPlayer, toastSound } from './toastSound';

// spec/09 § Notification sounds — one sound per rung, a question its own.
test('urgent plays the urgent sound, normal the normal one, silent none', () => {
  assert.equal(toastSound('urgent'), 'urgent');
  assert.equal(toastSound('normal'), 'normal');
  assert.equal(toastSound(undefined), 'normal');
  assert.equal(toastSound('silent'), undefined);
});

test('a question plays its own sound, but urgent and silent still win', () => {
  assert.equal(toastSound('normal', 'ask'), 'question');
  assert.equal(toastSound('urgent', 'ask'), 'urgent');
  assert.equal(toastSound('silent', 'ask'), undefined);
  assert.equal(toastSound('normal', 'message'), 'normal');
});

test('every sound ships in build/sounds', () => {
  const devDir = join(__dirname, '..', 'dist');
  for (const name of ['normal', 'urgent', 'question', 'timer'] as const) {
    assert.match(soundFile(name, { packaged: false, resourcesPath: '', devDir }), /\.wav$/);
  }
});

test('a packaged app reads its sounds from resources/sounds, and a missing one is an error', () => {
  const resources = mkdtempSync(join(tmpdir(), 'patch-sounds-'));
  mkdirSync(join(resources, 'sounds'));
  writeFileSync(join(resources, 'sounds', 'urgent.wav'), '');
  const opts = { packaged: true, resourcesPath: resources, devDir: '' };
  assert.equal(soundFile('urgent', opts), join(resources, 'sounds', 'urgent.wav'));
  assert.throws(() => soundFile('timer', opts), /timer notification sound is missing/);
});

test('the Mac plays a sound with afplay, Linux with paplay, and nothing else guesses', () => {
  assert.deepEqual(soundPlayer('darwin', '/a.wav'), { cmd: 'afplay', args: ['/a.wav'] });
  assert.deepEqual(soundPlayer('linux', '/a.wav'), { cmd: 'paplay', args: ['/a.wav'] });
  assert.throws(() => soundPlayer('win32', '/a.wav'), /no notification sound player on win32/);
});
