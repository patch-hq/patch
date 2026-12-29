// Settings → Server → Move the server (spec/05 § Moving the server): pick, confirm, and each
// state of the server's record.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useServerMoveStore } from '@patch/client';
import type { ServerMovePreflight, ServerMoveRecord } from '@patch/wire';
import {
  actAsync,
  byTestId,
  findHost,
  flush,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { seedSettings } from './testUtils/settingsFixtures';
import { api } from '../src/api/rest';
import { useUiStore } from '../src/stores/uiStore';
import MoveServerScreen from '../app/settings/move-server';
import { SettingsPageView } from '../src/components/settings/PageView';

const GB = 1024 ** 3;
const PREFLIGHT: ServerMovePreflight = {
  eligible: true,
  dataBytes: GB,
  dataFiles: 40,
  largeCopyBytes: 2 * GB,
  targets: [
    { hostId: 'h-mini', name: 'Mac mini', online: true, eligible: true, current: true },
    { hostId: 'h-box', name: 'patch-box', online: true, eligible: true },
    {
      hostId: 'h-old',
      name: 'old-pc',
      online: false,
      eligible: false,
      reason: 'old-pc is offline.',
    },
  ],
};
const STEPS = ['install', 'stop', 'copy', 'start', 'reconnect'] as const;

function record(over: Partial<ServerMoveRecord>, at: number): ServerMoveRecord {
  return {
    moveId: 'm1',
    state: 'running',
    targetHostId: 'h-box',
    targetName: 'patch-box',
    steps: STEPS.map((step, i) => ({
      step,
      status: i < at ? 'done' : i === at ? 'active' : 'pending',
    })),
    cancellable: true,
    startedAt: 1,
    updatedAt: 2,
    ...over,
  };
}

type Screen = ReturnType<typeof renderRN>;
const setMove = (move: ServerMoveRecord | null): void => useServerMoveStore.getState().set(move);
const text = (r: Screen, id: string): string => textOf(findHost(r.root, byTestId(id)));
const has = (r: Screen, id: string): boolean => queryHost(r.root, byTestId(id)) !== null;
const press = (r: Screen, id: string): Promise<void> =>
  actAsync(async () => {
    findHost(r.root, byTestId(id)).props.onPress();
    await flush();
  });

async function open(): Promise<Screen> {
  const r = renderRN(<MoveServerScreen />);
  await actAsync(async () => {
    await flush();
  });
  return r;
}

const start = vi.spyOn(api, 'serverMoveStart');
const preflight = vi.spyOn(api, 'serverMovePreflight');
const cancel = vi.spyOn(api, 'serverMoveCancel');
const confirm = vi.spyOn(api, 'serverMoveConfirm');

beforeEach(() => {
  __resetRouterMock();
  setMove(null);
  useUiStore.setState({ errors: [] });
  preflight.mockReset().mockResolvedValue(PREFLIGHT);
  start.mockReset().mockResolvedValue({ move: record({}, 0) });
  cancel.mockReset().mockResolvedValue({ move: record({ state: 'cancelled' }, 0) });
  confirm.mockReset().mockImplementation(async () => {
    setMove(null);
    return { ok: true };
  });
});

describe('Move the server: pick and confirm', () => {
  it('greys the current server and a host that cannot take it, with the reason', async () => {
    const r = await open();
    expect(text(r, 'move-target-h-mini')).toContain('Current server');
    expect(text(r, 'move-target-h-old')).toContain('old-pc is offline.');
    for (const id of ['h-mini', 'h-old'])
      expect(findHost(r.root, byTestId(`move-target-${id}`)).props.onPress).toBeUndefined();
    expect(findHost(r.root, byTestId('move-continue')).props.disabled).toBe(true);
  });

  it('starts only after the confirmation, then shows the progress', async () => {
    const r = await open();
    await press(r, 'move-target-h-box');
    await press(r, 'move-continue');
    expect(start).not.toHaveBeenCalled();
    expect(has(r, 'move-size')).toBe(false);
    await press(r, 'move-start');
    expect(start).toHaveBeenCalledWith('h-box', false);
    expect(text(r, 'settings-page-title')).toBe('Moving to patch-box');
  });

  it('cancelling the confirmation starts nothing', async () => {
    const r = await open();
    await press(r, 'move-target-h-box');
    await press(r, 'move-continue');
    await press(r, 'move-confirm-cancel');
    expect(has(r, 'move-start')).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('says the size of a large copy and confirms it', async () => {
    preflight.mockResolvedValue({ ...PREFLIGHT, dataBytes: 3 * GB });
    const r = await open();
    await press(r, 'move-target-h-box');
    await press(r, 'move-continue');
    expect(text(r, 'move-size')).toContain('3.0 GB');
    await press(r, 'move-start');
    expect(start).toHaveBeenCalledWith('h-box', true);
  });

  it('keeps the newer record when the event beats the answer', async () => {
    const newer = record({}, 2);
    start.mockImplementation(async () => {
      setMove(newer);
      return { move: record({}, 0) };
    });
    const r = await open();
    await press(r, 'move-target-h-box');
    await press(r, 'move-continue');
    await press(r, 'move-start');
    expect(useServerMoveStore.getState().move).toEqual(newer);
  });

  it('says why a start was refused and lets it be tried again', async () => {
    start.mockRejectedValue(new Error('patch-box is offline.'));
    const r = await open();
    await press(r, 'move-target-h-box');
    await press(r, 'move-continue');
    await press(r, 'move-start');
    expect(text(r, 'move-error')).toBe('patch-box is offline.');
    expect(findHost(r.root, byTestId('move-start')).props.disabled).toBe(false);
  });

  it('says why a server cannot be moved, in place of the list', async () => {
    preflight.mockResolvedValue({
      ...PREFLIGHT,
      eligible: false,
      reason: 'This server is reached by its own address.',
      targets: [],
    });
    const r = await open();
    expect(text(r, 'move-ineligible')).toContain('own address');
    expect(has(r, 'move-continue')).toBe(false);
  });
});

describe('Move the server: the record', () => {
  it('draws the steps, the copy figure and its bar', async () => {
    setMove(record({ copy: { files: 9, filesDone: 5, bytes: 4096, bytesDone: 1024 } }, 2));
    const r = await open();
    expect(preflight).not.toHaveBeenCalled();
    expect(text(r, 'move-unavailable')).toBe('Chats are unavailable until this finishes');
    expect(text(r, 'move-step-copy')).toContain('1 KB of 4 KB');
    expect(findHost(r.root, byTestId('move-bar')).props.accessibilityValue.now).toBe(25);
  });

  it('offers Cancel only while the move is cancellable, and follows each record', async () => {
    setMove(record({}, 2));
    const r = await open();
    await press(r, 'move-cancel');
    expect(cancel).toHaveBeenCalledOnce();
    await actAsync(async () =>
      setMove(record({ cancellable: false, hosts: { expected: 3, reconnected: 2 } }, 4)),
    );
    expect(has(r, 'move-cancel')).toBe(false);
    expect(has(r, 'move-bar')).toBe(false);
    expect(text(r, 'move-step-reconnect')).toContain('2 of 3');
  });

  it('done says where the server is and what is left behind, and Done leaves the page', async () => {
    setMove(record({ state: 'done', cancellable: false }, 5));
    const r = await open();
    expect(text(r, 'settings-page-title')).toBe('Server moved');
    expect(text(r, 'move-now-on')).toBe('patch-box');
    expect(text(r, 'move-old-copy')).toContain('Delete its data folder');
    expect(has(r, 'move-retry')).toBe(false);
    await press(r, 'move-done');
    expect(confirm).toHaveBeenCalledOnce();
    expect(routerMock.back.mock.calls.length + routerMock.replace.mock.calls.length).toBe(1);
  });

  it('failed says why and that it was rolled back; Try again returns to the hosts', async () => {
    setMove(record({ state: 'failed', cancellable: false, reason: 'The copy did not match.' }, 2));
    const r = await open();
    expect(text(r, 'settings-page-title')).toBe('Move failed');
    expect(text(r, 'move-reason')).toBe('The copy did not match.');
    expect(textOf(r.root)).toContain('Rolled back');
    await press(r, 'move-retry');
    expect(confirm).toHaveBeenCalledOnce();
    expect(has(r, 'move-targets')).toBe(true);
  });

  it('a refused Done stays on the page and says so', async () => {
    confirm.mockReset().mockRejectedValue(new Error('no'));
    setMove(record({ state: 'done', cancellable: false }, 5));
    const r = await open();
    await press(r, 'move-done');
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(text(r, 'settings-page-title')).toBe('Server moved');
    expect(routerMock.back).not.toHaveBeenCalled();
  });
});

describe('the row on the Server page', () => {
  it('opens the page and says how a move stands', async () => {
    seedSettings();
    vi.spyOn(api, 'server').mockResolvedValue({ version: '1', machine: 'Mac mini', dataDir: '/d' });
    const r = renderRN(<SettingsPageView pageId="server" />);
    await actAsync(async () => {
      await flush();
    });
    expect(text(r, 'server-move-open')).toContain('Move the server');
    await press(r, 'server-move-open');
    expect(routerMock.push).toHaveBeenCalledWith('/settings/move-server');
    await actAsync(async () => setMove(record({}, 1)));
    expect(text(r, 'server-move-open')).toContain('Moving to patch-box');
  });
});
