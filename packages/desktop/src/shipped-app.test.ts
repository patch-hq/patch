import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal, settleEnv } from './shipped-app';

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

const settled = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => {
  settleEnv(env, platform, '/bin/zsh');
  return env;
};
const FROM_ITS_STARTER = {
  PATCH_RELAY_URL: 'wss://other.example',
  PATCH_USER_DATA_DIR: '/tmp/x',
  PATCH_AUDIO_TAP_FILE: '/tmp/x.wav',
  SSLKEYLOGFILE: '/tmp/x.log',
  NODE_TLS_REJECT_UNAUTHORIZED: '0',
};

test('on a Mac it runs only the system’s own programs and keeps only what macOS sets', () => {
  const own = {
    HOME: '/Users/a',
    TMPDIR: '/var/t',
    LC_ALL: 'en_GB.UTF-8',
    __CF_USER_TEXT_ENCODING: '0x1F5',
    PATCH_GLOBAL_HOTKEY: 'Alt+Space',
  };
  const planted = { PATH: '/tmp/x:/usr/bin', SHELL: '/tmp/x/sh', ANY: '1' };
  assert.deepEqual(settled({ ...own, ...FROM_ITS_STARTER, ...planted }, 'darwin'), {
    ...own,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    SHELL: '/bin/zsh',
  });
});

test('on Linux it keeps what the desktop passes and drops Patch’s own', () => {
  const own = { PATH: '/run/x/bin', XDG_CONFIG_HOME: '/h/.config', APPIMAGE: '/a', DISPLAY: ':0' };
  assert.deepEqual(settled({ ...own, ...FROM_ITS_STARTER }, 'linux'), own);
});

test('it starts as the system, its installer and a Linux desktop start it', () => {
  assert.equal(mac(), null);
  assert.equal(mac('--open-while-installing'), null);
  assert.equal(mac('/Users/a/file.txt', '--', '--not-a-switch'), null);
  assert.equal(linux('--patch-opened-at-login'), null);
  assert.equal(linux('--no-sandbox', '--password-store=gnome-libsecret'), null);
  assert.match(mac('--no-sandbox') ?? '', /--no-sandbox:/);
});
