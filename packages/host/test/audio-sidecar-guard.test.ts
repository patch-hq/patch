import { describe, it, test, expect, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import net from 'node:net';
import pino from 'pino';
import { reclaimPort, killOnHostExit, waitForSidecar } from '../src/audio/sidecarGuard.js';

const logger = pino({ level: 'silent' });

describe('sidecarGuard', () => {
  it('kills a stale listener holding the port', async () => {
    const free = await new Promise<number>((res) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => res(p));
      });
    });
    const stale = spawn(
      process.execPath,
      ['-e', `require('net').createServer().listen(${free},'127.0.0.1');setInterval(()=>{},1000)`],
      { stdio: 'ignore' },
    );
    killOnHostExit(stale);
    await new Promise((r) => setTimeout(r, 500));
    await reclaimPort(free, 'test', logger);
    await new Promise<void>((res, rej) => {
      const s = net
        .createServer()
        .once('error', rej)
        .listen(free, '127.0.0.1', () => s.close(() => res()));
    });
  });

  it('is a no-op when nothing listens', async () => {
    await expect(reclaimPort(59999, 'test', logger)).resolves.toBeUndefined();
  });
});

describe('waitForSidecar', () => {
  const port = (): Promise<{ port: number; close: () => Promise<void> }> =>
    new Promise((resolve) => {
      const srv = createServer().listen(0, '127.0.0.1', () =>
        resolve({
          port: (srv.address() as { port: number }).port,
          close: () => new Promise<void>((r) => srv.close(() => r())),
        }),
      );
    });
  const proc = (): ChildProcess => new EventEmitter() as unknown as ChildProcess;

  test('resolves once the sidecar listens', async () => {
    const l = await port();
    await waitForSidecar({ proc: proc(), port: l.port, name: 'sidecar', lastOutput: () => '' });
    await l.close();
  });

  test('rejects at once, with its output, when the sidecar exits before it listens', async () => {
    const p = proc();
    const waiting = waitForSidecar({
      proc: p,
      port: 1,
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
    const waiting = waitForSidecar({ proc: p, port: 1, name: 'sidecar', lastOutput: () => '' });
    p.emit('error', new Error('spawn uv ENOENT'));
    await expect(waiting).rejects.toThrow(/sidecar could not start: spawn uv ENOENT/);
  });

  test('kills a sidecar that never listens and says how long it waited', async () => {
    const p = Object.assign(proc(), { killed: false, kill: vi.fn() });
    await expect(
      waitForSidecar({ proc: p, port: 1, name: 'sidecar', lastOutput: () => '', deadlineMs: 300 }),
    ).rejects.toThrow(/did not start listening within 0.3s/);
    expect(p.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
