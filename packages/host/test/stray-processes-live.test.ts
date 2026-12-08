import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { StrayProcesses } from '../src/strayProcesses.js';

// The real thing: a shell backgrounds `sleep` with nohup and exits, exactly as
// a chat's Bash call does, and the scan finds the orphan in the live /proc.
describe.skipIf(!existsSync('/proc/self/stat'))('stray processes against the live /proc', () => {
  it('finds a nohup background process, then stops it', async () => {
    const chat = `live-${process.pid}-${Date.now()}`;
    execFileSync('sh', ['-c', 'nohup sleep 31 >/dev/null 2>&1 &'], {
      env: { ...process.env, PATCH_CHAT_ID: chat },
    });
    const strays = new StrayProcesses({
      changed: () => undefined,
      now: () => Date.now(),
      logger: pino({ level: 'silent' }),
    });
    await new Promise((r) => setTimeout(r, 200));
    await strays.scan();
    const [item] = strays.items(chat);
    expect(item).toMatchObject({ status: 'running' });
    expect(item?.label).toContain('sleep 31');
    expect(await strays.stop(chat, item!.id)).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    await strays.scan();
    expect(strays.items(chat)[0]).toMatchObject({ status: 'done' });
    strays.dispose();
  });
});
