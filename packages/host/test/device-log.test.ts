import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeviceLogPuller, sinceToMs } from '../src/deviceLog.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const home = () => {
  const d = mkdtempSync(join(tmpdir(), 'patch-devlog-'));
  dirs.push(d);
  return d;
};

describe('sinceToMs', () => {
  it('counts back from now, and no window is everything', () => {
    expect(sinceToMs('2h', 10_000_000)).toBe(10_000_000 - 7_200_000);
    expect(sinceToMs('30m', 10_000_000)).toBe(10_000_000 - 1_800_000);
    expect(sinceToMs('7d', 1_000)).toBe(0);
    expect(sinceToMs(undefined, 10_000_000)).toBe(0);
  });
  it('refuses anything that is not a count and a unit', () => {
    expect(() => sinceToMs('yesterday', 0)).toThrow(/count and a unit/);
  });
});

describe('device log puller', () => {
  it('asks the server for the window and saves the answer under the device', async () => {
    const patchHome = home();
    const asked: unknown[] = [];
    const puller = createDeviceLogPuller({
      patchHome,
      now: () => 10_000_000,
      serverApi: async (call) => {
        asked.push(call);
        return { status: 200, body: { device: "Tom's Pixel", content: '{"t":1}\n{"t":2}\n' } };
      },
    });
    const saved = await puller.pull("tom's pixel", 2_800_000, { chatId: 'c1', restricted: true });
    expect(asked).toEqual([
      {
        method: 'POST',
        path: '/api/devices/log-pull',
        body: { device: "tom's pixel", sinceMs: 2_800_000 },
        chatId: 'c1',
        restricted: true,
      },
    ]);
    expect(saved.lines).toBe(2);
    expect(saved.path).toContain(join('logs', 'devices', 'Tom_s_Pixel'));
    expect(readFileSync(saved.path, 'utf8')).toBe('{"t":1}\n{"t":2}\n');
  });

  it("passes on the server's reason when it refuses", async () => {
    const puller = createDeviceLogPuller({
      patchHome: home(),
      serverApi: async () => ({
        status: 409,
        body: { message: 'developer logging is off: `patch settings set developer-logging on`' },
      }),
    });
    await expect(puller.pull('Pixel', 0)).rejects.toThrow(/developer logging is off/);
  });
});
