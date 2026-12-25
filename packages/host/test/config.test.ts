// Config: the inverted link requires PATCH_SERVER_WS_URL + PATCH_SERVER_URL.
// NO FALLBACK — loadConfig throws when either is missing.

import { describe, it, expect } from 'vitest';
import { defaultSocketPath, loadConfig } from '../src/config.js';

const base: NodeJS.ProcessEnv = {
  PATCH_SERVER_WS_URL: 'ws://server:3000/ws',
  PATCH_SERVER_URL: 'http://server:3000',
  // Unit tests select the mock SDK explicitly — loadConfig has no silent default.
  SDK_BACKEND: 'mock',
};

describe('loadConfig', () => {
  it('takes the speech engine from the host state, never the environment', () => {
    const named = loadConfig({ env: { ...base, WHISPER_BACKEND: 'groq' } });
    expect(named.audio.whisperBackend).toBe('off');
    const fromState = loadConfig({ env: { ...base }, speechBackend: 'groq' });
    expect(fromState.audio.whisperBackend).toBe('groq');
  });

  it('throws when PATCH_SERVER_WS_URL is missing (NO FALLBACK)', () => {
    const env = { ...base };
    delete env.PATCH_SERVER_WS_URL;
    expect(() => loadConfig({ env })).toThrow(/PATCH_SERVER_WS_URL/);
  });

  it('throws when PATCH_SERVER_URL is missing (NO FALLBACK)', () => {
    const env = { ...base };
    delete env.PATCH_SERVER_URL;
    expect(() => loadConfig({ env })).toThrow(/PATCH_SERVER_URL/);
  });

  it('throws when SDK_BACKEND is unset (no silent default, NO FALLBACK)', () => {
    const env = { ...base };
    delete env.SDK_BACKEND;
    expect(() => loadConfig({ env })).toThrow(/SDK_BACKEND/);
  });

  it('rejects an invalid VAD_BACKEND (NO FALLBACK)', () => {
    expect(() => loadConfig({ env: { ...base, VAD_BACKEND: 'whisper' } })).toThrow(/VAD_BACKEND/);
  });

  it('opens no TCP port unless PATCH_DAEMON_HEALTHZ_PORT is set', () => {
    expect(loadConfig({ env: { ...base } }).healthzPort).toBeNull();
    const on = loadConfig({ env: { ...base, PATCH_DAEMON_HEALTHZ_PORT: '3001' } });
    expect(on.healthzPort).toBe(3001);
    expect(on.healthzHost).toBe('127.0.0.1');
  });

  it('puts the control socket in the home on Unix and a per-home named pipe on Windows', () => {
    expect(defaultSocketPath('/h/.patch', 'linux')).toBe('/h/.patch/host.sock');
    const a = defaultSocketPath('C:\\Users\\a\\.patch', 'win32');
    expect(a).toMatch(/^\\\\\.\\pipe\\patch-host-[0-9a-f]{12}$/);
    expect(a).toBe('\\\\.\\pipe\\patch-host-add03206a464'); // pinned: the CLI computes the same name
    expect(defaultSocketPath('C:\\Users\\b\\.patch', 'win32')).not.toBe(a);
  });

  it('throws on a non-numeric/out-of-range int override (NO FALLBACK)', () => {
    expect(() =>
      loadConfig({ env: { ...base, PATCH_DAEMON_HEALTHZ_PORT: 'not-a-number' } }),
    ).toThrow(/Invalid PATCH_DAEMON_HEALTHZ_PORT/);
    expect(() => loadConfig({ env: { ...base, PATCH_DAEMON_HEALTHZ_PORT: '-1' } })).toThrow(
      /Invalid PATCH_DAEMON_HEALTHZ_PORT/,
    );
    expect(() => loadConfig({ env: { ...base, PATCH_DAEMON_HEALTHZ_PORT: '0' } })).toThrow(
      /Invalid PATCH_DAEMON_HEALTHZ_PORT/,
    );
  });

  // spec/11: the host "installs and runs on a host carrying only an OS".
  // Voice is an optional component and the artifact ships no STT credential and
  // no TTS weights, so defaulting these to a real backend made every fresh
  // install abort at boot on a missing GROQ_API_KEY. Unset means the component
  // is not installed — not a quiet downgrade to a stub.
  it('leaves voice off when no backend is named, so a bare host can boot', () => {
    const cfg = loadConfig({ env: { ...base } });
    expect(cfg.audio.whisperBackend).toBe('off');
    expect(cfg.audio.kokoroBackend).toBe('off');
  });

  it('still aborts when a voice backend IS named but its credential is absent', () => {
    const env = { ...base };
    delete env['GROQ_API_KEY'];
    const cfg = loadConfig({ env, speechBackend: 'groq' });
    expect(cfg.audio.whisperBackend).toBe('groq');
    // The eager boot check is what aborts; config still reports the choice.
    expect(cfg.audio.groqApiKey).toBeUndefined();
  });

  it('rejects an invalid KOKORO_BACKEND (NO FALLBACK)', () => {
    expect(() => loadConfig({ env: { ...base, KOKORO_BACKEND: 'bogus' } })).toThrow(
      /Invalid KOKORO_BACKEND/,
    );
  });
});

// spec/02 § Control IPC: "The host is the only party that mints that key."
// It is deliberately NOT read from the environment — a key supplied from
// outside would outlive restarts and be readable wherever that config lives,
// neither of which is true of one generated on each start. This asserts the
// config surface has no seam for it.
describe('the local control key is not configuration', () => {
  it('loadConfig exposes no localKey, even with the env var set', () => {
    const cfg = loadConfig({
      env: { ...base, PATCH_HOST_LOCAL_KEY: 'smuggled-in-from-outside' },
    });
    expect('localKey' in cfg).toBe(false);
  });
});
