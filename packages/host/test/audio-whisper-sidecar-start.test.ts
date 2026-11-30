// A Local call whose speech-to-text sidecar cannot start must fail with the reason
// within seconds, not wait on a reconnect loop for ever (the host log was the only
// place the spawn error went). Real child processes; only the port reclaim is
// stubbed, as it would kill whatever listens on the real sidecar port.

import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { createWhisper } from '../src/audio/whisper.js';

vi.mock('../src/audio/sidecarGuard.js', async (orig) => ({
  ...(await orig<typeof import('../src/audio/sidecarGuard.js')>()),
  reclaimPort: vi.fn(async () => undefined),
}));

const logger = pino({ level: 'silent' });
const make = (uvPath: string) =>
  createWhisper({
    backend: 'local',
    logger,
    localModelPath: '/tmp',
    localSidecarCwd: '/tmp',
    uvPath,
    localSidecarPort: 59018, // nothing listens here, whatever else runs on this machine
  });

describe('LocalWhisperBackend — the sidecar cannot start', () => {
  test('a missing runtime fails the request, naming it, and does not hang', async () => {
    const w = make('/nonexistent/uv');
    const started = Date.now();
    await expect(w.transcribe(new Int16Array(1600))).rejects.toThrow(
      /could not start: spawn \/nonexistent\/uv ENOENT/,
    );
    expect(Date.now() - started).toBeLessThan(5000);
    await w.close();
  });

  test('a sidecar that exits at once fails the request with what it printed', async () => {
    // `node run --no-sync …` is not a script: node exits 1 and prints why.
    const w = make(process.execPath);
    await expect(w.transcribe(new Int16Array(1600))).rejects.toThrow(
      /exited before it was ready \(code 1\)/,
    );
    await w.close();
  });

  test('warming a sidecar that cannot start rejects with the reason', async () => {
    const w = make('/nonexistent/uv');
    await expect(w.warm!()).rejects.toThrow(/could not start/);
    await w.close();
  });

  test('the next request starts it again rather than reusing the dead start', async () => {
    const w = make('/nonexistent/uv');
    await expect(w.transcribe(new Int16Array(1600))).rejects.toThrow(/could not start/);
    await expect(w.transcribe(new Int16Array(1600))).rejects.toThrow(/could not start/);
    await w.close();
  });
});
