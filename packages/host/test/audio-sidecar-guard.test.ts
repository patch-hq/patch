import { describe, test, expect, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { waitForSidecar } from '../src/audio/sidecarGuard.js';
import { listenOnSocket } from '../src/localSocket.js';
import { testSocketPath } from './helpers/audioSocket.js';

describe('waitForSidecar', () => {
  const listening = async (path: string): Promise<{ close: () => Promise<void> }> => {
    const srv = createServer();
    await listenOnSocket(srv, path);
    return { close: () => new Promise<void>((r) => srv.close(() => r())) };
  };
  const nowhere = testSocketPath('nowhere');
  const proc = (): ChildProcess => new EventEmitter() as unknown as ChildProcess;

  test('resolves once the sidecar listens', async () => {
    const socketPath = testSocketPath('sidecar');
    const l = await listening(socketPath);
    await waitForSidecar({ proc: proc(), socketPath, name: 'sidecar', lastOutput: () => '' });
    await l.close();
  });

  test('rejects at once, with its output, when the sidecar exits before it listens', async () => {
    const p = proc();
    const waiting = waitForSidecar({
      proc: p,
      socketPath: nowhere,
      name: 'sidecar',
      lastOutput: () => 'No module named patch_whisper_sidecar',
    });
    p.emit('exit', 1, null);
    await expect(waiting).rejects.toThrow(
      /sidecar exited before it was ready \(code 1\): No module named patch_whisper_sidecar/,
    );
  });

  test('rejects at once when the sidecar cannot be spawned', async () => {
    const p = proc();
    const waiting = waitForSidecar({
      proc: p,
      socketPath: nowhere,
      name: 'sidecar',
      lastOutput: () => '',
    });
    p.emit('error', new Error('spawn uv ENOENT'));
    await expect(waiting).rejects.toThrow(/sidecar could not start: spawn uv ENOENT/);
  });

  test('kills a sidecar that never listens and says how long it waited', async () => {
    const p = Object.assign(proc(), { killed: false, kill: vi.fn() });
    await expect(
      waitForSidecar({
        proc: p,
        socketPath: nowhere,
        name: 'sidecar',
        lastOutput: () => '',
        deadlineMs: 300,
      }),
    ).rejects.toThrow(/did not start listening within 0.3s/);
    expect(p.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
