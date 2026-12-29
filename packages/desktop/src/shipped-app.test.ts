import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal } from './shipped-app';

const mac = (...args: string[]) => refusal(['/Applications/Patch.app', ...args], 'darwin');
const linux = (...args: string[]) => refusal(['/tmp/patch', ...args], 'linux');

test('the shipped app refuses every switch it does not know, however it is written', () => {
  for (const name of [
    'remote-debugging-port',
    'renderer-cmd-prefix',
    'zygote-cmd-prefix',
    'log-net-log',
    'proxy-server',
    'host-rules',
    'disable-web-security',
    'user-data-dir',
    'inspect',
  ]) {
    for (const arg of [`--${name}=1`, `--${name}`, `-${name}=1`, ` --${name}=1`]) {
      assert.match(mac(arg) ?? '', new RegExp(`does not run with --${name}:`), arg);
      assert.match(linux('--no-sandbox', arg) ?? '', new RegExp(`--${name}:`), arg);
    }
  }
});

test('it starts as the system, its installer and a Linux desktop start it', () => {
  assert.equal(mac(), null);
  assert.equal(mac('--open-while-installing'), null);
  assert.equal(mac('/Users/a/file.txt', '--', '--not-a-switch'), null);
  assert.equal(linux('--patch-opened-at-login'), null);
  assert.equal(linux('--no-sandbox', '--password-store=gnome-libsecret'), null);
  assert.match(mac('--no-sandbox') ?? '', /--no-sandbox:/);
});
