// Settings → Report a problem on the phone (spec/21 § Report a problem): tick,
// preview, then save the zip where the reporter points and open the pre-filled
// issue. Nothing is collected until a log is ticked; cancelling the folder
// picker opens nothing.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { permSpy, createSpy, writeSpy } = vi.hoisted(() => ({
  permSpy: vi.fn(),
  createSpy: vi.fn(),
  writeSpy: vi.fn(),
}));
vi.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64' },
  writeAsStringAsync: writeSpy,
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: permSpy,
    createFileAsync: createSpy,
  },
}));
vi.mock('../src/api/rest', () => ({
  api: { problemReport: vi.fn(), problemReportLog: vi.fn() },
}));

import { Platform, __getLinkingOpenedUrls, __resetLinkingOpenedUrls } from 'react-native';
import { api } from '../src/api/rest';
import { toBase64 } from '../src/components/settings/ReportProblemSection';
import { settingsPage } from '@patch/wire/settings';
import {
  actAsync,
  byTestId,
  findHost,
  flush,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';
import { seedSettings } from './testUtils/settingsFixtures';
import { SettingsPageView } from '../src/components/settings/PageView';

const INFO = {
  repo: 'example/patch',
  reporter: 'Android phone',
  developerLogging: true,
  versions: [{ label: 'Android phone', version: '1.1.10', nativeVersion: '1.1.7' }],
  sources: [
    {
      id: 'device:p1',
      kind: 'device' as const,
      label: 'Developer log · Android phone',
      name: 'Pixel 10',
      file: 'android-phone.log',
      current: true,
    },
    {
      id: 'host:h1',
      kind: 'host' as const,
      label: 'Host log · Host',
      name: 'studio',
      file: 'host.log',
      current: false,
    },
  ],
};

const LOG = {
  source: 'host:h1',
  file: 'host.log',
  content: '{"time":1797507863339,"msg":"turn failed"}\n',
  lines: 1,
  bytes: 42,
  from: 1797507863339,
  to: 1797507863339,
  trimmed: false,
};

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const get = (r: R, id: string) => findHost(r.root, byTestId(id));

async function mount(): Promise<R> {
  const r = renderRN(<SettingsPageView pageId="report" />);
  mounted.push(r);
  await actAsync(flush);
  return r;
}

beforeEach(() => {
  seedSettings();
  (Platform as unknown as { constants: { Release: string } }).constants = { Release: '16' };
  vi.mocked(api.problemReport).mockReset().mockResolvedValue(INFO);
  vi.mocked(api.problemReportLog)
    .mockReset()
    .mockImplementation(async (body) => ({ ...LOG, source: body.source }));
  permSpy.mockReset().mockResolvedValue({ granted: true, directoryUri: 'content://dl' });
  createSpy.mockReset().mockResolvedValue('content://dl/patch-report');
  writeSpy.mockReset().mockResolvedValue(undefined);
  __resetLinkingOpenedUrls();
});

afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted
    }
  }
});

describe('Settings → Report a problem (phone)', () => {
  it('is a page in App', () => {
    expect(settingsPage('report')?.group).toBe('App');
  });

  it('collects a log only once it is ticked, and previews it', async () => {
    const r = await mount();
    expect(api.problemReportLog).not.toHaveBeenCalled();
    await actAsync(() => get(r, 'report-tick-host.log').props.onValueChange(true));
    await actAsync(flush);
    expect(api.problemReportLog).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'host:h1', hours: 2 }),
    );
    expect(textOf(get(r, 'report-item-host.log'))).toContain('1 line ·');
    await actAsync(() => get(r, 'report-preview-host.log').props.onPress());
    expect(textOf(get(r, 'report-preview'))).toContain('turn failed');
  });

  it('names the phone by kind and its Android version in the versions', async () => {
    const r = await mount();
    await actAsync(() => get(r, 'report-preview-versions').props.onPress());
    const text = textOf(get(r, 'report-preview'));
    expect(text).toContain('Reported from: Android phone, Android 16');
    expect(text).not.toContain('Pixel 10');
  });

  it('saves the zip where chosen, then opens the pre-filled issue', async () => {
    const r = await mount();
    await actAsync(() => get(r, 'report-title').props.onChangeText('Call drops'));
    await actAsync(() => get(r, 'report-description').props.onChangeText('After a minute.'));
    await actAsync(() => get(r, 'report-tick-host.log').props.onValueChange(true));
    await actAsync(flush);
    await actAsync(() => get(r, 'report-open').props.onPress());
    await actAsync(flush);

    expect(createSpy).toHaveBeenCalledWith(
      'content://dl',
      expect.stringMatching(/^patch-report-\d{4}-\d{2}-\d{2}$/),
      'application/zip',
    );
    const written = writeSpy.mock.calls[0]![1] as string;
    const zip = Buffer.from(written, 'base64');
    // A zip (wire's tests check what is in it) holding host.log.
    expect(zip.subarray(0, 2).toString()).toBe('PK');
    expect(zip.includes(Buffer.from('host.log'))).toBe(true);

    const opened = __getLinkingOpenedUrls();
    expect(opened).toHaveLength(1);
    const url = new URL(opened[0]!);
    expect(url.origin + url.pathname).toBe('https://github.com/example/patch/issues/new');
    expect(url.searchParams.get('body')).toContain('scrubbed: host.log');
    expect(textOf(get(r, 'report-opened'))).toContain('add files');
  });

  it('opens nothing when the folder picker is cancelled', async () => {
    permSpy.mockResolvedValue({ granted: false });
    const r = await mount();
    await actAsync(() => get(r, 'report-title').props.onChangeText('Call drops'));
    await actAsync(() => get(r, 'report-tick-host.log').props.onValueChange(true));
    await actAsync(flush);
    await actAsync(() => get(r, 'report-open').props.onPress());
    await actAsync(flush);
    expect(__getLinkingOpenedUrls()).toEqual([]);
    expect(queryHost(r.root, byTestId('report-opened'))).toBeNull();
  });

  it('base64 survives a zip larger than one chunk', () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 251);
    expect(Buffer.from(toBase64(bytes), 'base64').equals(Buffer.from(bytes))).toBe(true);
  });
});
