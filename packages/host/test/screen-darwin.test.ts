import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import {
  createDarwinScreenDriver,
  hostAppBundle,
  OVERRIDE_LIST,
  startHelper,
  usesOverrideList,
} from '../src/screen/darwin.js';

const PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
const BUNDLE = '/Users/x/.patch/runtime/Patch Host.app';

function driver(over: { version?: string; bundle?: string; probe?: unknown } = {}) {
  const calls: string[] = [];
  const d = createDarwinScreenDriver({
    logger: pino({ level: 'silent' }),
    helper: {
      call: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push(`${cmd} ${String(args?.['permission'])}`);
        return over.probe;
      },
      onEvent() {},
      close() {},
    } as never,
    open: async (args) => void calls.push(`open ${args.join(' ')}`),
    productVersion: async () => over.version ?? '27.3',
    appBundle: () => over.bundle,
  });
  return { d, calls };
}

const blockedProbe = {
  reach: 'none',
  apps: [],
  blocked: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
};

describe('darwin screen driver asking for a permission', () => {
  it('shows the app in Finder, then brings the pane to the front, since macOS 27.3 may drop the prompt', async () => {
    const { d, calls } = driver({ bundle: BUNDLE });
    await d.requestPermission('accessibility');
    expect(calls).toEqual(['request accessibility', `open -R ${BUNDLE}`, `open ${PANE}`]);
  });

  it('opens only the pane in a dev build, where there is no app to show', async () => {
    const { d, calls } = driver();
    await d.openPermissionSettings('accessibility');
    expect(calls).toEqual([`open ${PANE}`]);
  });

  it('names the list a non-assistive app is allowed under from macOS 27.3', async () => {
    const { d } = driver({ version: '27.3', probe: blockedProbe });
    expect((await d.probe()).blocked?.label).toBe(OVERRIDE_LIST);
  });

  it('keeps the Accessibility name before 27.3', async () => {
    const { d } = driver({ version: '27.2', probe: blockedProbe });
    expect((await d.probe()).blocked?.label).toBe('Accessibility');
  });
});

describe('usesOverrideList', () => {
  it.each([
    ['26.4', false],
    ['27.2.1', false],
    ['27.3', true],
    ['27.10', true],
    ['28.0', true],
  ])('%s → %s', (v, want) => expect(usesOverrideList(v)).toBe(want));
});

describe('hostAppBundle', () => {
  it('finds the .app the helper ships in', () => {
    expect(hostAppBundle(`${BUNDLE}/Contents/MacOS/patch-screen`)).toBe(BUNDLE);
  });
  it('has none for a dev build', () => {
    expect(hostAppBundle('/repo/packages/host/build/native/patch-screen')).toBeUndefined();
  });
});

// A stand-in for the helper process: logs each request with its pid, can fail `show`, and
// sends an event when asked.
const FAKE = `#!/usr/bin/env node
const fs = require('fs');
const dir = process.env.FAKE_HELPER_DIR;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const r = JSON.parse(l);
  fs.appendFileSync(dir + '/log', process.pid + ' ' + r.cmd + '\\n');
  if (r.cmd === 'show' && fs.existsSync(dir + '/fail-show'))
    return out({ id: r.id, ok: false, code: 'screen_error', message: 'cannot listen for input' });
  if (r.cmd === 'show' && r.banner === null && fs.existsSync(dir + '/fail-clear')) process.exit(1);
  if (r.cmd === 'emit') out({ event: 'hand-back' });
  if (r.cmd === 'person-seen') return out({ id: r.id, ok: true, result: { at: null } });
  out({ id: r.id, ok: true, result: {} });
});
`;

describe('the helper process', () => {
  let dir: string;
  const logger = pino({ level: 'silent' });
  const banner = { driver: 'agent', title: 'Fix the build' } as const;
  const setup = () => {
    dir = mkdtempSync(join(tmpdir(), 'fake-helper-'));
    const bin = join(dir, 'patch-screen');
    writeFileSync(bin, FAKE);
    chmodSync(bin, 0o755);
    vi.stubEnv('FAKE_HELPER_DIR', dir);
    return startHelper(bin, logger);
  };
  const log = () =>
    readFileSync(join(dir, 'log'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => l.split(' ') as [string, string]);
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('puts the shown session back before any other request after a restart', async () => {
    const helper = setup();
    await helper.show(banner);
    helper.restart();
    await helper.call('mouse', { kind: 'move', x: 1, y: 2 });
    const second = log().filter(([pid]) => pid !== log()[0]![0]);
    expect(second.map(([, cmd]) => cmd)).toEqual(['show', 'mouse']);
    helper.close();
  });

  it('posts nothing while the session cannot be put back', async () => {
    const helper = setup();
    await helper.show(banner);
    writeFileSync(join(dir, 'fail-show'), '');
    helper.restart();
    await expect(helper.call('mouse', { kind: 'move', x: 1, y: 2 })).rejects.toThrow(
      'cannot listen for input',
    );
    expect(log().map(([, cmd]) => cmd)).not.toContain('mouse');
    rmSync(join(dir, 'fail-show'));
    await helper.call('mouse', { kind: 'move', x: 1, y: 2 });
    expect(log().at(-1)![1]).toBe('mouse');
    expect(log().at(-2)![1]).toBe('show');
    helper.close();
  });

  it('does not put back a session that was cleared', async () => {
    const helper = setup();
    await helper.show(banner);
    await helper.show(null);
    helper.restart();
    await helper.call('probe');
    expect(log().map(([, cmd]) => cmd)).toEqual(['show', 'show', 'probe']);
    helper.close();
  });

  it('does not put back a session whose clear failed', async () => {
    const helper = setup();
    await helper.show(banner);
    writeFileSync(join(dir, 'fail-clear'), '');
    await expect(helper.show(null)).rejects.toThrow('exited');
    await helper.call('probe');
    expect(log().map(([, cmd]) => cmd)).toEqual(['show', 'show', 'probe']);
    helper.close();
  });

  it('hands what a person does to the listener', async () => {
    const helper = setup();
    const seen: string[] = [];
    helper.onEvent((a) => seen.push(a));
    await helper.call('emit');
    await vi.waitFor(() => expect(seen).toEqual(['hand-back']));
    helper.close();
  });
});

describe('darwin screen driver session', () => {
  it('reports no time when the helper cannot say, and the time when it can', async () => {
    const answers: unknown[] = [{ at: null }, { at: 1234.9 }];
    const d = createDarwinScreenDriver({
      logger: pino({ level: 'silent' }),
      helper: { call: async () => answers.shift(), onEvent() {} } as never,
    });
    expect(await d.personLastSeenAt()).toBeUndefined();
    expect(await d.personLastSeenAt()).toBe(1234);
  });

  it('starts no helper just to clear a banner', async () => {
    const d = createDarwinScreenDriver({ logger: pino({ level: 'silent' }) });
    await expect(d.showSession(null)).resolves.toBeUndefined();
  });

  it('passes the helper’s events to the one listener', () => {
    let emit: (a: 'take-over') => void = () => {};
    const d = createDarwinScreenDriver({
      logger: pino({ level: 'silent' }),
      helper: { onEvent: (l: typeof emit) => (emit = l) } as never,
    });
    const seen: string[] = [];
    d.onPerson((a) => seen.push(a));
    emit('take-over');
    expect(seen).toEqual(['take-over']);
  });
});
