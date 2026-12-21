import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  describeCompat,
  hostCompat,
  updateNotice,
  MIN_SUPPORTED_HOST_VERSION,
  parseVersion,
  type HostReport,
} from '../src/index.js';

const SERVER = '9.9.9';

const report = (over: Partial<HostReport>): HostReport =>
  ({
    hostId: 'mac',
    hostName: 'Work Mac',
    hostVersion: '1.1.3200',
    backends: [],
    ...over,
  }) as HostReport;
const STUCK = {
  wanted: '1.1.3500',
  stuck: true,
  since: 1,
  outcome: { result: 'rolled-back', code: 'probation', message: 'exit 1', at: 1 },
} as const;

describe('hostCompat', () => {
  it('is compatible from the minimum up to the server', () => {
    expect(hostCompat(MIN_SUPPORTED_HOST_VERSION, SERVER)).toEqual({ state: 'compatible' });
    expect(hostCompat(SERVER, SERVER)).toEqual({ state: 'compatible' });
  });

  it('says a host below the minimum must update', () => {
    expect(hostCompat('1.1.3800', '1.1.3900')).toEqual({ state: 'compatible' });
    expect(hostCompat('0.0.1', SERVER)).toEqual({
      state: 'too_old',
      current: '0.0.1',
      required: MIN_SUPPORTED_HOST_VERSION,
      remedy: 'update_host',
    });
  });

  it('says a host ahead of the server means the server must update', () => {
    expect(hostCompat('9.9.10', SERVER)).toEqual({
      state: 'too_new',
      current: SERVER,
      required: '9.9.10',
      remedy: 'update_server',
    });
  });

  it('gives a version nobody can parse no verdict, rather than a wrong one', () => {
    expect(hostCompat('dev', SERVER)).toBeUndefined();
  });

  it('does not call a host ahead when the server version cannot be read', () => {
    expect(hostCompat(MIN_SUPPORTED_HOST_VERSION, 'dev')).toEqual({ state: 'compatible' });
  });
});

describe('describeCompat', () => {
  it('names the host, both versions and what to update', () => {
    expect(describeCompat('Work Mac', hostCompat('0.0.1', SERVER)!)).toBe(
      `The server has upgraded. Work Mac is on 0.0.1 and needs ${MIN_SUPPORTED_HOST_VERSION} or newer.`,
    );
    expect(describeCompat('Work Mac', hostCompat('9.9.10', SERVER)!)).toBe(
      'Work Mac is ahead of the server. The server is on 9.9.9 and needs 9.9.10 or newer.',
    );
  });

  it('says nothing when compatible', () => {
    expect(describeCompat('Work Mac', { state: 'compatible' })).toBeUndefined();
  });
});

describe('versions', () => {
  it('parses and compares numerically, null when either side is not a version', () => {
    expect(parseVersion('0.1.317')).toEqual([0, 1, 317]);
    expect(parseVersion('dev')).toBeNull();
    expect(compareVersions('0.1.1000', '0.1.999')).toBeGreaterThan(0);
    expect(compareVersions('0.1.5', '0.1.5')).toBe(0);
    expect(compareVersions('dev', '0.1.5')).toBeNull();
  });
});

describe('updateNotice', () => {
  const entry = (hostId: string, name: string, over: Partial<HostReport>) => ({
    hostId,
    report: report({ hostName: name, ...over }),
  });
  const TOO_NEW = hostCompat('9.9.10', SERVER)!;
  const TOO_OLD = hostCompat('0.0.1', SERVER)!;

  it('with auto-update on, a version gap shows nothing', () => {
    const hosts = [entry('a', 'A', { compat: TOO_NEW }), entry('b', 'B', { compat: TOO_OLD })];
    expect(updateNotice(hosts, true)).toBeUndefined();
  });

  it('with auto-update off, a gap is shown, in one notice', () => {
    const n = updateNotice(
      [entry('a', 'A', { compat: TOO_NEW }), entry('b', 'B', { compat: TOO_OLD })],
      false,
    );
    expect(n?.lines).toHaveLength(2);
    expect(n).toMatchObject({ hostIds: ['b'], updateServer: true });
  });

  it('a stuck update on two hosts is one notice naming both and what failed', () => {
    const n = updateNotice(
      [
        entry('a', 'Work Mac', { update: STUCK }),
        entry('b', 'Home PC', { update: STUCK }),
        entry('c', 'Fine', {}),
      ],
      true,
    );
    expect(n?.hostIds).toEqual(['a', 'b']);
    expect(n?.lines).toHaveLength(2);
    expect(n?.lines.join('\n')).toMatch(/Work Mac.*exit 1[\s\S]*Home PC.*exit 1/);
  });

  it('a host ahead of the server is not called stuck: only the server can fix it', () => {
    const n = updateNotice([entry('a', 'A', { compat: TOO_NEW, update: STUCK })], false);
    expect(n).toMatchObject({ hostIds: [], updateServer: true });
    expect(
      updateNotice([entry('a', 'A', { compat: TOO_NEW, update: STUCK })], true),
    ).toBeUndefined();
  });
});
