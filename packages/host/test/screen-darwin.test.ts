import { describe, expect, it } from 'vitest';
import pino from 'pino';
import {
  createDarwinScreenDriver,
  hostAppBundle,
  OVERRIDE_LIST,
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
