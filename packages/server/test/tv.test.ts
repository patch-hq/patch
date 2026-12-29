// The TV (spec/16 § TV): bedtime and PIN, what Patch refuses at bedtime, and
// the commands it sends the TV and waits on.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScreensRequestEvent } from '@patch/wire';
import type { DeviceTvCommandFrame, DeviceTvConfigFrame } from '@patch/wire/device-control';
import { createDeviceAsks } from '../src/device-control.js';
import { ScreenService } from '../src/screens.js';
import { hashPin, TvService } from '../src/tv.js';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;

describe('TvService', () => {
  let dir: string;
  let file: string;
  let clock: number;
  let online: boolean;
  let sent: Array<DeviceTvCommandFrame | DeviceTvConfigFrame>;
  let tvs: Array<{ id: string; label: string }>;
  let screens: ScreenService;
  let link: ReturnType<typeof createDeviceAsks>;

  const make = (): TvService => {
    const send = (_id: string, frame: unknown): boolean => {
      sent.push(frame as DeviceTvCommandFrame | DeviceTvConfigFrame);
      return online;
    };
    link = createDeviceAsks({ send, idGenerator: () => `q${sent.length}`, logger });
    return new TvService({
      logger,
      file,
      timeZone: () => 'Europe/London',
      tvs: () => tvs,
      asks: link.asks,
      send,
      screens,
      now: () => clock,
    });
  };

  const ask = (
    svc: TvService,
    req: Partial<ScreensRequestEvent> & Pick<ScreensRequestEvent, 'action'>,
  ) => svc.handle({ type: 'screens.request', requestId: 'r', ...req });

  /** The TV answers each command as it arrives. */
  const answerWith = (svc: TvService, message = 'ok'): void => {
    const orig = sent.push.bind(sent);
    sent.push = (f) => {
      const n = orig(f);
      if (f.type === 'tv_command')
        queueMicrotask(() =>
          link.frame({ type: 'tv_result', requestId: f.requestId, ok: true, message }, tvs[0]!.id),
        );
      return n;
    };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-tv-'));
    file = join(dir, 'tv.json');
    clock = Date.parse('2026-12-01T15:00:00Z');
    online = true;
    sent = [];
    tvs = [{ id: 'tv1', label: 'Lounge' }];
    screens = new ScreenService({
      logger,
      timeZone: () => 'Europe/London',
      screens: () => tvs,
      isOnline: () => online,
      onChanged: () => undefined,
      onCardsChanged: () => undefined,
      now: () => clock,
    });
  });
  afterEach(() => {
    screens.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('defaults bedtime to 22:00 to 07:00', async () => {
    const out = await ask(make(), { action: 'tv_limits' });
    expect(out.ok).toBe(true);
    expect(out.message).toContain('22:00 to 07:00');
    expect(out.message).toContain('No PIN is set');
  });

  it('changes the bedtime, keeps it across a restart and tells the TV', async () => {
    const svc = make();
    const out = await ask(svc, { action: 'tv_limits', bedtimeStart: '21:30' });
    expect(out.message).toContain('21:30 to 07:00');
    expect(sent.at(-1)).toMatchObject({
      type: 'tv_config',
      bedtimeStart: '21:30',
      bedtimeEnd: '07:00',
    });
    expect(make().bedtime().start).toBe('21:30');
  });

  it('refuses a bedtime that is not a time or has no length', async () => {
    const svc = make();
    expect((await ask(svc, { action: 'tv_limits', bedtimeStart: 'late' })).ok).toBe(false);
    expect((await ask(svc, { action: 'tv_limits', bedtimeStart: '07:00' })).ok).toBe(false);
  });

  it('stores the PIN as a salted hash the TV can check', () => {
    const svc = make();
    svc.setPin('2468');
    expect(svc.configFrame().now).toBe(clock);
    const frame = svc.configFrame();
    expect(frame.pin).not.toBeNull();
    expect(JSON.stringify(frame)).not.toContain('2468');
    expect(hashPin('2468', frame.pin!.salt)).toBe(frame.pin!.hash);
    expect(hashPin('1111', frame.pin!.salt)).not.toBe(frame.pin!.hash);
    expect(() => svc.setPin('12')).toThrow();
    expect(() => svc.setPin('abcd')).toThrow();
  });

  it('opens an app by asking the TV, outside bedtime', async () => {
    const svc = make();
    answerWith(svc, 'Opened YouTube.');
    const out = await ask(svc, { action: 'tv_open', target: 'YouTube' });
    // Exactly an outcome: no stray `type` from the TV's frame to overwrite the reply's.
    expect(out).toEqual({ ok: true, message: 'Opened YouTube.' });
    expect(sent.at(-1)).toMatchObject({ type: 'tv_command', action: 'open', target: 'YouTube' });
  });

  describe('at bedtime', () => {
    beforeEach(() => {
      clock = Date.parse('2026-12-01T23:00:00Z');
    });

    it('refuses open, play and wake with the reason, and sends nothing', async () => {
      const svc = make();
      for (const req of [
        { action: 'tv_open', target: 'Netflix' },
        { action: 'tv_control', command: 'play' },
        { action: 'tv_control', command: 'wake' },
      ] as const) {
        const out = await ask(svc, req);
        expect(out.ok).toBe(false);
        expect(out.message).toMatch(/bedtime.*22:00 to 07:00.*PIN/);
      }
      expect(sent.filter((f) => f.type === 'tv_command')).toEqual([]);
    });

    it('still allows pause, standby, status and volume', async () => {
      const svc = make();
      answerWith(svc);
      for (const req of [
        { action: 'tv_control', command: 'pause' },
        { action: 'tv_control', command: 'standby' },
        { action: 'tv_control', command: 'volume', value: 10 },
        { action: 'tv_status' },
      ] as const) {
        expect((await ask(svc, req)).ok).toBe(true);
      }
    });

    it('allows everything once the PIN was entered on the TV tonight, until the next night', async () => {
      const svc = make();
      answerWith(svc);
      svc.unlocked('2026-12-01');
      expect((await ask(svc, { action: 'tv_open', target: 'Netflix' })).ok).toBe(true);
      // The next evening it is a new night: locked again.
      clock = Date.parse('2026-12-02T22:30:00Z');
      expect((await ask(svc, { action: 'tv_open', target: 'Netflix' })).ok).toBe(false);
    });

    it('takes the PIN for tonight alone, never for a night to come', async () => {
      const svc = make();
      svc.unlocked('2026-12-02');
      expect(svc.configFrame().unlockedNight).toBeNull();
      clock = Date.parse('2026-12-02T22:30:00Z');
      expect((await ask(svc, { action: 'tv_open', target: 'Netflix' })).ok).toBe(false);
    });

    it('lets only a person in the app move the bedtime while the lock is up', async () => {
      const svc = make();
      const asked = await ask(svc, { action: 'tv_limits', bedtimeEnd: '22:30' });
      expect(asked).toMatchObject({ ok: false, message: expect.stringContaining('PIN') });
      expect(() => svc.setBedtime('23:30', null, { person: false })).toThrow(/PIN/);
      expect(svc.bedtime()).toMatchObject({ start: '22:00', end: '07:00' });
      svc.setBedtime('23:30', null, { person: true });
      expect(svc.bedtime().start).toBe('23:30');
    });

    it('counts the small hours as the night that began the evening before', async () => {
      const svc = make();
      answerWith(svc);
      svc.unlocked('2026-12-01');
      clock = Date.parse('2026-12-02T02:00:00Z');
      expect((await ask(svc, { action: 'tv_control', command: 'play' })).ok).toBe(true);
    });
  });

  it('says the TV is offline rather than waiting', async () => {
    online = false;
    const out = await ask(make(), { action: 'tv_status' });
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/offline/);
  });

  it('says the TV is offline when it leaves while a command waits', async () => {
    const svc = make();
    const pending = ask(svc, { action: 'tv_status' });
    link.gone('tv1');
    const out = await pending;
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/offline/);
  });

  it('asks which TV when there are two and none is named', async () => {
    tvs = [...tvs, { id: 'tv2', label: 'Bedroom' }];
    const out = await ask(make(), { action: 'tv_status' });
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/Which TV\? Lounge, Bedroom/);
  });

  it('shows a note as a full-screen page on the TV, through the Screens store', async () => {
    const out = await ask(make(), { action: 'tv_show', note: 'Dinner is ready <3' });
    expect(out.ok).toBe(true);
    const state = screens.state('tv1');
    expect(state.pages).toHaveLength(1);
    expect(state.pages[0]!.fullscreen).toBe(true);
    expect(state.pages[0]!.html).toContain('Dinner is ready &#60;3');
  });

  it('a TV store that cannot be read stops the server', () => {
    writeFileSync(file, '{nope');
    expect(() => make()).toThrow();
  });
});
