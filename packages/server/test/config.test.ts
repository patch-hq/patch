import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  const original = { ...process.env };
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'patch-config-'));
  });

  afterEach(() => {
    process.env = { ...original };
    rmSync(scratch, { recursive: true, force: true });
  });

  it('crashes if PATCH_DATA_DIR is set but missing', () => {
    process.env.PATCH_INTERNAL_TOKEN = 'a'.repeat(32);
    process.env.PATCH_DATA_DIR = '/nonexistent/path/that/does/not/exist-zzz';
    expect(() => loadConfig()).toThrowError(/does not exist/);
  });

  it('crashes if PORT is invalid', () => {
    process.env.PORT = 'not-a-number';
    expect(() => loadConfig()).toThrowError(/Invalid PORT/);
  });

  it('reads PATCH_SOCKET, and refuses a relative path or a relay alongside it', () => {
    process.env.PATCH_DATA_DIR = scratch;
    process.env.PATCH_INTERNAL_TOKEN = 'a'.repeat(32);
    process.env.PATCH_SOCKET = '/run/patch/server.sock';
    expect(loadConfig().socketPath).toBe('/run/patch/server.sock');
    process.env.PATCH_RELAY_URL = 'wss://relay.example.com';
    expect(() => loadConfig()).toThrowError(/cannot be combined/);
    delete process.env.PATCH_RELAY_URL;
    process.env.PATCH_SOCKET = 'rel.sock';
    expect(() => loadConfig()).toThrowError(/absolute/);
  });

  it('uses PATCH_DATA_DIR when set', () => {
    process.env.PATCH_DATA_DIR = scratch;
    process.env.PATCH_INTERNAL_TOKEN = 'a'.repeat(32);
    const config = loadConfig();
    expect(config.dataDir).toBe(scratch);
    expect(config.internalToken).toBe('a'.repeat(32));
  });

  it('crashes if PATCH_INTERNAL_TOKEN is too short', () => {
    process.env.PATCH_DATA_DIR = scratch;
    process.env.PATCH_INTERNAL_TOKEN = 'short';
    expect(() => loadConfig()).toThrowError(/need >=16/);
  });

  it('crashes if PATCH_DATA_DIR is set but is not a directory (a file)', () => {
    const filePath = join(scratch, 'not-a-dir.txt');
    writeFileSync(filePath, 'x');
    process.env.PATCH_DATA_DIR = filePath;
    process.env.PATCH_INTERNAL_TOKEN = 'a'.repeat(32);
    expect(() => loadConfig()).toThrowError(/is not a directory/);
  });

  it('creates an ephemeral dataDir when allowEphemeralDataDir is true and PATCH_DATA_DIR is unset', () => {
    delete process.env.PATCH_DATA_DIR;
    process.env.PATCH_INTERNAL_TOKEN = 'a'.repeat(32);
    delete process.env.NODE_ENV;
    const config = loadConfig({ allowEphemeralDataDir: true });
    expect(config.dataDir.length).toBeGreaterThan(0);
    rmSync(config.dataDir, { recursive: true, force: true });
  });

  it('defaults host to 0.0.0.0 when HOST is unset', () => {
    process.env.PATCH_DATA_DIR = scratch;
    process.env.PATCH_INTERNAL_TOKEN = 'a'.repeat(32);
    delete process.env.HOST;
    const config = loadConfig();
    expect(config.host).toBe('0.0.0.0');
  });

  // spec/01 § Starting with no settings — a server starts with nothing set.
  describe('with nothing set', () => {
    let home: string;
    beforeEach(() => {
      home = join(scratch, 'home');
      process.env.HOME = home;
      delete process.env.PATCH_DATA_DIR;
      delete process.env.PATCH_INTERNAL_TOKEN;
      delete process.env.PATCH_SERVER_HOME;
      delete process.env.PORT;
      delete process.env.HOST;
    });

    it('keeps its data in ~/.patch-server/data, made on the spot', () => {
      const config = loadConfig();
      expect(config.dataDir).toBe(join(home, '.patch-server', 'data'));
      expect(statSync(config.dataDir).isDirectory()).toBe(true);
    });

    it('keeps its data in PATCH_SERVER_HOME/data when that is set', () => {
      process.env.PATCH_SERVER_HOME = join(scratch, 'elsewhere');
      expect(loadConfig().dataDir).toBe(join(scratch, 'elsewhere', 'data'));
    });

    it('carries no internal token of its own: the server keeps one in its sealed store', () => {
      expect(loadConfig().internalToken).toBeUndefined();
    });

    it('takes PATCH_INTERNAL_TOKEN at its word', () => {
      process.env.PATCH_INTERNAL_TOKEN = 'b'.repeat(32);
      expect(loadConfig().internalToken).toBe('b'.repeat(32));
    });

    it('still refuses an explicit PATCH_DATA_DIR that does not exist', () => {
      process.env.PATCH_DATA_DIR = join(scratch, 'nope');
      expect(() => loadConfig()).toThrowError(/does not exist/);
    });

    it('needs no env at all in production', () => {
      process.env.NODE_ENV = 'production';
      const config = loadConfig();
      expect(config.port).toBe(3970);
      expect(config.dataDir).toBe(join(home, '.patch-server', 'data'));
    });
  });
});
