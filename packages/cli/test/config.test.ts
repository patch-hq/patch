// Config + env-override tests.

import './helpers/personsTerminal.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, configFilePath, configHomeDir, defaultHostSocketPath } from '../src/config.js';

// Every env var loadConfig reads. The helper clears ALL of them rather than just
// pointing PATCH_HOME at a temp dir: an ambient PATCH_SERVER_URL outranks the
// config file, so on a host where patch is actually configured — which
// includes the box that deploys it — the temp file under test was ignored and
// these tests failed. Green on a laptop, red where it counts.
const CONFIG_ENV = [
  'PATCH_HOME',
  'PATCH_CONFIG_DIR',
  'PATCH_SERVER_URL',
  'PATCH_HOST_SOCKET',
  'PATCH_CHAT_BEARER',
] as const;

function withTempPatchHome(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-test-'));
  const saved = CONFIG_ENV.map((key) => [key, process.env[key]] as const);
  for (const key of CONFIG_ENV) delete process.env[key];
  process.env.PATCH_HOME = dir;
  try {
    fn(dir);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test('loadConfig: no server URL configured anywhere throws', () => {
  withTempPatchHome(() => {
    assert.throws(() => loadConfig(), /no server URL/);
  });
});

test('loadConfig: falls back to the host machine.json serverUrl', () => {
  withTempPatchHome((dir) => {
    writeFileSync(join(dir, 'machine.json'), JSON.stringify({ serverUrl: 'https://host.example' }));
    assert.equal(loadConfig().serverUrl, 'https://host.example');
  });
});

test('loadConfig: config.json outranks machine.json', () => {
  withTempPatchHome((dir) => {
    writeFileSync(join(dir, 'machine.json'), JSON.stringify({ serverUrl: 'https://host.example' }));
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ serverUrl: 'https://cfg.example' }));
    assert.equal(loadConfig().serverUrl, 'https://cfg.example');
  });
});

test('loadConfig: socket and key defaults when a server URL is set', () => {
  withTempPatchHome(() => {
    process.env.PATCH_SERVER_URL = 'https://x.example';
    const c = loadConfig();
    assert.equal(c.hostSocket, null);
    assert.equal(c.hostBearer, null);
    assert.deepEqual(c.defaultFlags, []);
  });
});

test('loadConfig: the host bearer is the local.key file, and inside a chat the chat token', () => {
  withTempPatchHome((dir) => {
    process.env.PATCH_SERVER_URL = 'https://x.example';
    writeFileSync(join(dir, 'local.key'), 'from-the-file\n');
    assert.equal(loadConfig(() => false).hostBearer, 'from-the-file');
    process.env.PATCH_CHAT_BEARER = 'chat.c1.mac';
    assert.equal(loadConfig().hostBearer, 'chat.c1.mac');
  });
});

test('loadConfig: a command a chat started that dropped its token is refused, whatever keys are kept here', () => {
  withTempPatchHome((dir) => {
    process.env.PATCH_SERVER_URL = 'https://x.example';
    assert.throws(() => loadConfig(() => true), /started by a chat/);
    writeFileSync(join(dir, 'local.key'), 'from-the-file\n');
    assert.throws(() => loadConfig(() => true), /started by a chat/);
    // What the host starts for nobody, or for a chat that is archived: no chat need be found above it.
    process.env.PATCH_CHAT_BEARER = '';
    assert.throws(() => loadConfig(() => false), /started by a chat/);
  });
});

test('loadConfig: reads ~/.patch/config.json', () => {
  withTempPatchHome((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ serverUrl: 'https://example.test', defaultFlags: ['--foo'] }),
    );
    const c = loadConfig();
    assert.equal(c.serverUrl, 'https://example.test');
    assert.deepEqual(c.defaultFlags, ['--foo']);
    assert.equal(configFilePath(), join(dir, 'config.json'));
    assert.equal(configHomeDir(), dir);
  });
});

test('loadConfig: env overrides file', () => {
  withTempPatchHome((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ serverUrl: 'https://from-file' }));
    process.env.PATCH_SERVER_URL = 'https://from-env';
    try {
      const c = loadConfig();
      assert.equal(c.serverUrl, 'https://from-env');
    } finally {
      delete process.env.PATCH_SERVER_URL;
    }
  });
});

test('configHomeDir: PATCH_CONFIG_DIR works as alias for PATCH_HOME', () => {
  const prevHome = process.env.PATCH_HOME;
  const prevCfg = process.env.PATCH_CONFIG_DIR;
  delete process.env.PATCH_HOME;
  process.env.PATCH_CONFIG_DIR = '/tmp/cdir';
  try {
    assert.equal(configHomeDir(), '/tmp/cdir');
  } finally {
    if (prevHome !== undefined) process.env.PATCH_HOME = prevHome;
    if (prevCfg === undefined) delete process.env.PATCH_CONFIG_DIR;
    else process.env.PATCH_CONFIG_DIR = prevCfg;
  }
});

test('configHomeDir: setting both PATCH_HOME and PATCH_CONFIG_DIR (different values) throws', () => {
  const prevHome = process.env.PATCH_HOME;
  const prevCfg = process.env.PATCH_CONFIG_DIR;
  process.env.PATCH_HOME = '/a';
  process.env.PATCH_CONFIG_DIR = '/b';
  try {
    assert.throws(() => configHomeDir(), /set only one/);
  } finally {
    if (prevHome === undefined) delete process.env.PATCH_HOME;
    else process.env.PATCH_HOME = prevHome;
    if (prevCfg === undefined) delete process.env.PATCH_CONFIG_DIR;
    else process.env.PATCH_CONFIG_DIR = prevCfg;
  }
});

test('loadConfig: malformed JSON throws (NO FALLBACK)', () => {
  withTempPatchHome((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), 'not json');
    assert.throws(() => loadConfig());
  });
});

test('configHomeDir: an empty PATCH_HOME counts as unset, so PATCH_CONFIG_DIR wins', () => {
  const prevHome = process.env.PATCH_HOME;
  const prevCfg = process.env.PATCH_CONFIG_DIR;
  process.env.PATCH_HOME = '';
  process.env.PATCH_CONFIG_DIR = '/tmp/cdir';
  try {
    assert.equal(configHomeDir(), '/tmp/cdir');
  } finally {
    if (prevHome === undefined) delete process.env.PATCH_HOME;
    else process.env.PATCH_HOME = prevHome;
    if (prevCfg === undefined) delete process.env.PATCH_CONFIG_DIR;
    else process.env.PATCH_CONFIG_DIR = prevCfg;
  }
});

test('loadConfig: empty PATCH_SERVER_URL is treated as unset (file wins)', () => {
  withTempPatchHome((dir) => {
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ serverUrl: 'https://from-file.example' }),
    );
    process.env.PATCH_SERVER_URL = '';
    assert.equal(loadConfig().serverUrl, 'https://from-file.example');
  });
});

test('loadConfig: empty PATCH_SERVER_URL with no file throws', () => {
  withTempPatchHome(() => {
    process.env.PATCH_SERVER_URL = '';
    assert.throws(() => loadConfig(), /no server URL/);
  });
});

test('loadConfig: PATCH_SERVER_URL set outranks the file', () => {
  withTempPatchHome((dir) => {
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ serverUrl: 'https://from-file.example' }),
    );
    process.env.PATCH_SERVER_URL = 'https://from-env.example';
    assert.equal(loadConfig().serverUrl, 'https://from-env.example');
  });
});

test('loadConfig: empty serverUrl in the file throws, naming the file', () => {
  withTempPatchHome((dir) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ serverUrl: '' }));
    assert.throws(() => loadConfig(), /serverUrl.*config\.json/);
  });
});

test('loadConfig: invalid PATCH_SERVER_URL throws, naming the env var', () => {
  withTempPatchHome(() => {
    process.env.PATCH_SERVER_URL = 'not a url';
    assert.throws(() => loadConfig(), /PATCH_SERVER_URL/);
  });
});

test('default host socket: a file in the home on Unix, a per-home named pipe on Windows (same name the host derives)', () => {
  withTempPatchHome((dir) => {
    assert.equal(defaultHostSocketPath('linux'), join(dir, 'host.sock'));
    process.env.PATCH_HOME = 'C:\\Users\\A\\.patch';
    assert.equal(defaultHostSocketPath('win32'), '\\\\.\\pipe\\patch-host-add03206a464');
  });
});
