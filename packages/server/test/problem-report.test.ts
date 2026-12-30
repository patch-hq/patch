// Report a problem (spec/21 § Report a problem): what a report can include, and
// each log collected windowed, scrubbed and capped, exactly as it is previewed.

import { makeRefuseAway } from '../src/host-away-refusal.js';
import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { registerCallerAuthority } from '../src/caller/authority.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { registerDeviceLogRoutes } from '../src/device-log-routes.js';
import {
  capNewest,
  lineTime,
  ownDomains,
  registerProblemReportRoutes,
  scrubLog,
  windowLines,
} from '../src/problem-report.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(7));
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe('scrubLog', () => {
  const opts = {
    salt: 'salt-one-report',
    names: ['Tom’s Pixel', 'studio-mac'],
    domains: ['example.co.uk'],
  };

  it('keeps a string only under a structural key, at any depth', () => {
    const line = JSON.stringify({
      time: 1,
      level: 'info',
      msg: 'tool call finished',
      component: 'turn',
      ms: 12,
      ok: true,
      hostname: 'studio-mac.local',
      instructions: 'book the boiler service',
      args: { said: 'my card number is on the fridge', count: 2 },
      result: ['the weather is fine'],
      fields: { text: 'hello there', route: 'bluetooth' },
    });
    const out = JSON.parse(scrubLog(line, opts)) as Record<string, unknown>;
    expect(out).toEqual({
      time: 1,
      level: 'info',
      msg: 'tool call finished',
      component: 'turn',
      ms: 12,
      ok: true,
      args: { count: 2 },
      result: [],
      fields: { route: 'bluetooth' },
    });
  });

  it('replaces whatever sits under an id key, and keeps only the frames of a stack', () => {
    const line = JSON.stringify({
      addressId: 'boiler-hook',
      err: {
        type: 'Error',
        code: 'ENOENT',
        message: 'no such chat: Boiler',
        stack: 'Error: no such chat: Boiler\n    at run (file.js:1:2)',
      },
    });
    const out = JSON.parse(scrubLog(line, opts)) as {
      addressId: string;
      err: Record<string, unknown>;
    };
    expect(out.addressId).toMatch(/^id-[0-9a-f]{8}$/);
    expect(out.err).toEqual({ type: 'Error', code: 'ENOENT', stack: '    at run (file.js:1:2)' });
  });

  it('replaces ids with pseudonyms that stay the same within a report and differ across reports', () => {
    const id = '0dd325a4-c8ea-414b-a67c-c96d47bd62f2';
    const a = scrubLog(`{"callId":"${id}"}\n{"msg":"ended ${id}"}`, opts).split('\n');
    const pseudo = /id-[0-9a-f]{8}/.exec(a[0]!)![0];
    expect(a[1]).toContain(pseudo);
    expect(a.join('\n')).not.toContain(id);
    expect(scrubLog(`{"callId":"${id}"}`, { ...opts, salt: 'another-report' })).not.toContain(
      pseudo,
    );
    expect(scrubLog('{"chatId":"01MA1VZPB82MKMT2J25TGX2B6Y"}', opts)).toMatch(/"id-[0-9a-f]{8}"/);
  });

  it('removes the account’s own names, local hostnames, paths, emails and keys', () => {
    const out = scrubLog(
      '2026-12-17T10:00:00Z link to studio-mac failed from Tom’s Pixel; box1.local; /Users/tom/x; a@b.com; sk-abcdefghijklmnopqrstu',
      opts,
    );
    expect(out).toBe(
      '2026-12-17T10:00:00Z link to <name> failed from <name>; <host>; ~/x; <email>; <token>',
    );
  });

  it('removes every hostname under the server’s own domain', () => {
    expect(
      scrubLog(
        '{"msg":"getaddrinfo ENOTFOUND patch-link.example.co.uk"}\n2026-12-17T10:00:00Z example.co.uk',
        opts,
      ),
    ).toBe('{"msg":"getaddrinfo ENOTFOUND <host>"}\n2026-12-17T10:00:00Z <host>');
    expect(
      scrubLog('2026-12-17T10:00:00Z fetch api.github.com and notexample.co.uk.ts', opts),
    ).toBe('2026-12-17T10:00:00Z fetch api.github.com and notexample.co.uk.ts');
  });

  it('leaves out text of no known shape, and keys that are not field names', () => {
    const out = scrubLog(
      [
        'book the boiler service',
        'TypeError: cannot read the fridge note',
        '    at run (file.js:1:2)',
        '{"by":{"Boiler service on Friday":2,"ms":3}}',
      ].join('\n'),
      opts,
    );
    expect(out.split('\n')).toEqual([
      '<line left out>',
      'TypeError: <left out>',
      '    at run (file.js:1:2)',
      '{"by":{"<key 1>":2,"ms":3}}',
    ]);
  });

  it('finds the domain a public address sits under', () => {
    expect(ownDomains('https://patch.example.com')).toEqual(['example.com']);
    expect(ownDomains('https://patch.example.co.uk/')).toEqual(['example.co.uk']);
    expect(ownDomains('http://10.0.0.5:3971')).toEqual(['10.0.0.5']);
    expect(ownDomains('')).toEqual([]);
  });

  it('does not take a name out of the middle of a word', () => {
    const line = '2026-12-17T10:00:00Z inbox';
    expect(scrubLog(line, { salt: 'saltsalt', names: ['box'], domains: [] })).toBe(line);
  });
});

describe('windowing and the cap', () => {
  it('reads host and phone times', () => {
    expect(lineTime('{"level":30,"time":1797507863339}')).toBe(1797507863339);
    expect(lineTime('{"t":1797505295759,"level":"info"}')).toBe(1797505295759);
    expect(lineTime('{"time":"2026-12-17T10:58:02.114Z"}')).toBe(
      Date.parse('2026-12-17T10:58:02.114Z'),
    );
    expect(lineTime('2026-12-17T14:58:02.114Z call.audio mic=default')).toBe(
      Date.parse('2026-12-17T14:58:02.114Z'),
    );
    expect(lineTime('    at foo (bar.js:1)')).toBeNull();
  });

  it('keeps lines since the window, with untimed lines following the line before', () => {
    const lines = [`{"time":${NOW - 2 * HOUR}}`, '  at old', `{"time":${NOW}}`, '  at new', ''];
    expect(windowLines(lines, NOW - HOUR)).toEqual([`{"time":${NOW}}`, '  at new']);
  });

  it('keeps the newest whole lines that fit', () => {
    expect(capNewest(['aaaa', 'bbbb', 'cccc'], 10)).toEqual({
      lines: ['bbbb', 'cccc'],
      trimmed: true,
    });
    expect(capNewest(['a'], 10)).toEqual({ lines: ['a'], trimmed: false });
  });
});

async function setup(opts: { developerLogging: boolean; hostOnline?: boolean }) {
  const registry = Registry.load(mkdtempSync(join(tmpdir(), 'patch-report-')));
  const { accountId } = registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.upsertSurface({
    surfaceId: 'mac',
    surfaceKind: 'desktop',
    label: 'Studio',
    issuedAt: 1,
  });
  registry.upsertSurface({
    surfaceId: 'p1',
    surfaceKind: 'mobile',
    label: 'Pixel 10',
    issuedAt: 2,
  });
  registry.upsertSurface({
    surfaceId: 'p2',
    surfaceKind: 'mobile',
    label: 'Fairphone',
    issuedAt: 3,
  });
  registry.upsertSurface({ surfaceId: 'tv', surfaceKind: 'tv', label: 'Lounge', issuedAt: 4 });
  // The desktop app connects as a web surface; its installed app version tells it from a browser.
  registry.upsertSurface({ surfaceId: 'app', surfaceKind: 'web', label: 'Work Mac', issuedAt: 5 });
  registry.upsertSurface({ surfaceId: 'chrome', surfaceKind: 'web', label: 'Chrome', issuedAt: 6 });
  // Linked long ago and not heard from since the server started: left out.
  registry.upsertSurface({ surfaceId: 'old', surfaceKind: 'mobile', label: 'Nokia', issuedAt: 7 });
  const desktop = await mintSurfaceCredential({
    userPrivateKey: ACCOUNT.privateKey,
    surfaceId: 'mac',
    surfaceKind: 'desktop',
    label: 'Studio',
  });
  const phone = await mintSurfaceCredential({
    userPrivateKey: ACCOUNT.privateKey,
    surfaceId: 'p1',
    surfaceKind: 'mobile',
    label: 'Pixel 10',
  });
  const presence = new PresenceTracker();
  presence.online(accountId, 'mac', 'desktop', NOW, { version: '1.1.10' });
  presence.online(accountId, 'p1', 'mobile', NOW, { version: '1.1.10', nativeVersion: '1.1.7' });
  presence.online(accountId, 'p2', 'mobile', NOW, { version: '1.1.8' });
  presence.offline(accountId, 'p2');
  presence.online(accountId, 'app', 'web', NOW, { version: '1.1.10', nativeVersion: '1.1.9' });
  presence.online(accountId, 'chrome', 'web', NOW, { version: '1.1.10' });
  const sent: { surfaceId: string; event: WireEvent }[] = [];
  const app = Fastify();
  registerCallerAuthority(app, registry);
  const deviceLogs = registerDeviceLogRoutes(app, {
    logger: pino({ level: 'silent' }),
    registry,
    presence,
    connections: {
      sendToSurface: (surfaceId: string, event: WireEvent) => {
        sent.push({ surfaceId, event });
        return true;
      },
      onSurfaceGone: () => () => undefined,
    } as never,
    settings: { current: () => ({ developerLogging: opts.developerLogging }) as never },
    idGenerator: () => 'req1',
  });
  const hostLines = [
    JSON.stringify({ level: 30, time: NOW - 3 * HOUR, msg: 'too old' }),
    JSON.stringify({ level: 30, time: NOW - HOUR, hostname: 'studio-host', msg: 'turn started' }),
    JSON.stringify({ level: 50, time: NOW - 1000, msg: 'turn failed on studio-host' }),
  ];
  registerProblemReportRoutes(app, {
    logger: pino({ level: 'silent' }),
    registry,
    presence,
    deviceLogs,
    hostLog: {
      registry: { isRegisteredHost: () => true, hostLabel: () => 'studio-host' } as never,
      hostFiles: {
        ask: async (_h: string, _s: string, op: { op: string }) =>
          opts.hostOnline === false
            ? {
                status: 503,
                refusal: makeRefuseAway(
                  { hostLabel: () => 'studio-host' },
                  { hostAwayKind: () => 'offline' },
                )('h1'),
              }
            : op.op === 'list'
              ? { ok: true, path: '/home/u' }
              : { ok: true, content: `${hostLines.join('\n')}\n` },
      } as never,
    },
    hosts: () => [
      {
        hostId: 'h1',
        hostName: 'studio-host',
        online: opts.hostOnline !== false,
        version: '1.1.9',
      },
    ],
    repo: 'example/patch',
    serverVersion: '1.1.10',
    now: () => NOW,
  });
  closers.push(() => app.close());
  const call = (bearer: string, method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${bearer}` },
      ...(payload !== undefined ? { payload: payload as never } : {}),
    });
  return { call, desktop, phone, sent };
}

describe('GET /api/problem-report', () => {
  it('lists versions and log sources by kind, never by device name in the label', async () => {
    const t = await setup({ developerLogging: true });
    const r = await t.call(t.desktop, 'GET', '/api/problem-report');
    expect(r.statusCode).toBe(200);
    const info = r.json();
    expect(info.repo).toBe('example/patch');
    expect(info.reporter).toBe('Desktop');
    expect(info.versions).toEqual([
      { label: 'Server', version: '1.1.10', nativeVersion: null },
      { label: 'Host', version: '1.1.9', nativeVersion: null },
      { label: 'Desktop', version: '1.1.10', nativeVersion: null },
      { label: 'Android phone', version: '1.1.10', nativeVersion: '1.1.7' },
      { label: 'Android phone 2', version: '1.1.8', nativeVersion: null },
      { label: 'Desktop 2', version: '1.1.10', nativeVersion: '1.1.9' },
      { label: 'Browser', version: '1.1.10', nativeVersion: null },
    ]);
    expect(
      info.sources.map((s: Record<string, unknown>) => [
        s.label,
        s.name,
        s.file,
        s.current,
        s.unavailable,
      ]),
    ).toEqual([
      ['Developer log · Desktop', 'Studio', 'desktop.log', true, undefined],
      ['Developer log · Android phone', 'Pixel 10', 'android-phone.log', false, undefined],
      [
        'Developer log · Android phone 2',
        'Fairphone',
        'android-phone-2.log',
        false,
        'Not connected',
      ],
      ['Developer log · Desktop 2', 'Work Mac', 'desktop-2.log', false, undefined],
      ['Host log · Host', 'studio-host', 'host.log', false, undefined],
    ]);
  });

  it('marks every device log unavailable while developer logging is off; the host log stays', async () => {
    const t = await setup({ developerLogging: false });
    const info = (await t.call(t.desktop, 'GET', '/api/problem-report')).json();
    expect(info.developerLogging).toBe(false);
    const byKind = info.sources.map((s: Record<string, unknown>) => [s.kind, s.unavailable]);
    expect(byKind).toEqual([
      ['device', 'Developer logging is off'],
      ['device', 'Developer logging is off'],
      ['device', 'Developer logging is off'],
      ['device', 'Developer logging is off'],
      ['host', undefined],
    ]);
  });
});

describe('POST /api/problem-report/log', () => {
  const body = (source: string, hours = 2) => ({ source, hours, salt: 'report-salt-1' });

  it('collects the host log for the window, scrubbed', async () => {
    const t = await setup({ developerLogging: false });
    const r = await t.call(t.desktop, 'POST', '/api/problem-report/log', body('host:h1'));
    expect(r.statusCode).toBe(200);
    const log = r.json();
    expect(log.file).toBe('host.log');
    expect(log.lines).toBe(2);
    expect(log.content).not.toContain('too old');
    expect(log.content).not.toContain('studio-host');
    expect(log.content).toContain('turn failed on <name>');
    expect(log.from).toBe(NOW - HOUR);
    expect(log.to).toBe(NOW - 1000);
    expect(log.trimmed).toBe(false);
  });

  it('asks the device for its log since the window and returns it scrubbed', async () => {
    const t = await setup({ developerLogging: true });
    const pending = t.call(t.desktop, 'POST', '/api/problem-report/log', body('device:p1', 1));
    await waitFor(() => t.sent.length === 1);
    expect(t.sent[0]).toEqual({
      surfaceId: 'p1',
      event: { type: 'device.log_request', requestId: 'req1', sinceMs: NOW - HOUR },
    });
    const line = JSON.stringify({
      t: NOW - 5000,
      msg: 'mic route',
      fields: { deviceName: 'Pixel 10' },
    });
    await t.call(t.phone, 'POST', '/api/devices/log-upload/req1', { content: `${line}\n` });
    const log = (await pending).json();
    expect(log.file).toBe('android-phone.log');
    expect(log.content).toBe(
      `${JSON.stringify({ t: NOW - 5000, msg: 'mic route', fields: {} })}\n`,
    );
  });

  it('refuses a device log while developer logging is off, and an offline one', async () => {
    const off = await setup({ developerLogging: false });
    const r = await off.call(off.desktop, 'POST', '/api/problem-report/log', body('device:p1'));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('developer_logging_off');
    const on = await setup({ developerLogging: true });
    const r2 = await on.call(on.desktop, 'POST', '/api/problem-report/log', body('device:p2'));
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error).toBe('device_offline');
  });

  it('says an offline host is offline', async () => {
    const t = await setup({ developerLogging: false, hostOnline: false });
    const r = await t.call(t.desktop, 'POST', '/api/problem-report/log', body('host:h1'));
    expect(r.statusCode).toBe(503);
    expect(r.json().message).toContain('offline');
  });

  it('rejects an unknown source, a window not offered and a missing salt', async () => {
    const t = await setup({ developerLogging: true });
    expect(
      (await t.call(t.desktop, 'POST', '/api/problem-report/log', body('host:nope'))).statusCode,
    ).toBe(404);
    expect(
      (await t.call(t.desktop, 'POST', '/api/problem-report/log', body('device:tv'))).statusCode,
    ).toBe(404);
    expect(
      (await t.call(t.desktop, 'POST', '/api/problem-report/log', body('host:h1', 3))).statusCode,
    ).toBe(400);
    expect(
      (await t.call(t.desktop, 'POST', '/api/problem-report/log', { source: 'host:h1', hours: 2 }))
        .statusCode,
    ).toBe(400);
  });
});

async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('condition never held');
}
