// Jobs list screen (spec/15 § Settings tab — Jobs). Standalone
// screen with its own header (Back / title / New), loading text, empty
// state, and job rows with enable/disable toggles — mirrors JobList's
// logic (normalise/toggle) but is a SEPARATE component under
// app/(tabs)/jobs.tsx, so its own render tree needs its own coverage.
// Re-fetches on focus (useFocusEffect fires once on mount under the
// expo-router stub).

import {} from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Jobs from '../app/(tabs)/jobs';
import {
  renderRN,
  findHost,
  findAllHost,
  byTestId,
  queryHost,
  byType,
  hasText,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { JOBS_REFRESH_MS } from '../src/lib/useJobs';
import { __clearLastAlert, __getLastAlert } from './stubs/react-native';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { EXPERIMENTAL_ON } from './testUtils/experimentalOn';
import { putSettings } from './testUtils/settingsFixtures';

import { clearDeviceCopies } from '@patch/client';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
vi.mock('../src/api/rest', () => ({
  api: {
    listAddresses: vi.fn(),
    listWebhookGroups: vi.fn(),
    enableJob: vi.fn(),
    disableJob: vi.fn(),
  },
}));

const listJobsSpy = vi.fn();
const patchJobSpy = vi.fn();

/** A promise the test can resolve/reject on demand, to pin the loading state. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
} {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  clearDeviceCopies();
  resetOutbox();
  listJobsSpy.mockReset();
  patchJobSpy.mockReset().mockReturnValue(new Promise(() => {}));
  mockClientApi({ listJobs: listJobsSpy, patchJob: patchJobSpy });
  listJobsSpy.mockReset();
  vi.mocked(api.listAddresses).mockReset().mockResolvedValue({ addresses: [] });
  vi.mocked(api.listWebhookGroups).mockReset().mockResolvedValue({ groups: [] });
  vi.mocked(api.enableJob).mockReset().mockResolvedValue(undefined);
  vi.mocked(api.disableJob).mockReset().mockResolvedValue(undefined);
  __clearLastAlert();
  __resetRouterMock();
});

describe('Jobs — Webhooks view', () => {
  it('switches from Jobs to Webhooks and lists the webhooks', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    vi.mocked(api.listAddresses).mockResolvedValue({
      addresses: [{ id: 'a1', name: 'Phone', groups: [] }],
    } as never);
    const r = renderRN(<Jobs />);
    await flush();
    expect(findAllHost(r.root, byTestId('webhooks-list'))).toHaveLength(0);
    await actAsync(() => findHost(r.root, byTestId('jobs-view-webhooks')).props.onPress());
    await flush();
    expect(hasText(r.root, 'Phone')).toBe(true);
    // New and Pads are the Jobs list's; the Webhooks view has neither.
    expect(findAllHost(r.root, byTestId('job-new'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('pads-open'))).toHaveLength(0);
    await actAsync(() => findHost(r.root, byTestId('jobs-view-jobs')).props.onPress());
    expect(findAllHost(r.root, byTestId('webhooks-list'))).toHaveLength(0);
  });
});

describe('Jobs — header', () => {
  // Jobs is a tab root now, not a screen pushed from Settings, so a back
  // control would pop to whatever tab you came from — a dead end, not a parent.
  it('has no Back control: it is a tab root, not a pushed sub-screen', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const r = renderRN(<Jobs />);
    await flush();
    expect(findAllHost(r.root, byLabel('Back'))).toHaveLength(0);
  });

  it('New opens the editor in create mode (no id in the path)', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-new')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/settings/job-editor');
  });

  it('the Pads button opens the Pads screen', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('pads-open')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/pads');
  });

  it('shows the Inbox button only while its switch is on', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const seed = (prefs: Partial<typeof DEFAULT_SHARED_SETTINGS>): void =>
      putSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ...prefs } });
    seed({ ...EXPERIMENTAL_ON, experimentalInbox: false });
    let r = renderRN(<Jobs />);
    await flush();
    expect(findAllHost(r.root, byTestId('inbox-open'))).toHaveLength(0);
    seed({ experimentalInbox: true });
    r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('inbox-open')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/inbox');
    putSettings(null);
  });

  it('renders the "Jobs" title', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(r.root, 'Jobs')).toBe(true);
  });
});

function byLabel(label: string): (i: ReturnType<typeof findHost>) => boolean {
  return (i) => i.props['accessibilityLabel'] === label;
}

describe('Jobs — loading + failure', () => {
  it('shows "Loading…" until listJobs settles', async () => {
    const d = deferred<{ jobs: unknown[] }>();
    listJobsSpy.mockReturnValue(d.promise);
    const r = renderRN(<Jobs />);
    expect(hasText(r.root, 'Loading…')).toBe(true);
    await actAsync(async () => {
      d.resolve({ jobs: [] });
      await flush();
    });
    expect(hasText(r.root, 'Loading…')).toBe(false);
  });

  it('says what failed in the house words, with Retry and no Alert, when listJobs is refused', async () => {
    const d = deferred<{ jobs: unknown[] }>();
    listJobsSpy.mockReturnValue(d.promise);
    const r = renderRN(<Jobs />);
    d.promise.catch(() => undefined);
    await actAsync(async () => {
      d.reject(new Error('server said no'));
      await flush();
    });
    expect(hasText(r.root, 'Loading…')).toBe(false);
    expect(hasText(r.root, 'Couldn’t load list')).toBe(true);
    expect(hasText(r.root, 'server said no')).toBe(false);
    expect(queryHost(r.root, byTestId('not-loaded-retry'))).not.toBeNull();
    expect(__getLastAlert()).toBeNull();
  });
});

describe('Jobs — empty state', () => {
  it('renders the jobs EmptyState when there are no jobs', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const r = renderRN(<Jobs />);
    await flush();
    expect(findHost(r.root, byTestId('empty-state'))).toBeDefined();
    expect(hasText(r.root, 'No jobs yet')).toBe(true);
  });
});

describe('Jobs — job rows', () => {
  const jobs = [
    {
      id: 'job-1',
      name: 'Morning digest',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      enabled: true,
    },
    // No 'name' → falls back to id. jobId instead of id.
    { jobId: 'job-2', trigger: { type: 'cron', expression: 'not a cron' }, enabled: false },
    // Non-cron trigger type.
    { id: 'job-3', name: 'Manual one', trigger: { type: 'manual' }, enabled: true },
    // No trigger at all.
    { id: 'job-4', name: 'No trigger', enabled: false },
    // Neither 'id' nor 'jobId' → normalise() falls all the way back to ''.
    { name: 'Nameless job', enabled: true },
    // A cron job in a zone that is NOT this box's (UTC) — the row has to say so.
    {
      id: 'job-5',
      name: 'Timesheet',
      trigger: { type: 'cron', expression: '0 9 * * 5', timezone: 'Europe/London' },
      enabled: true,
    },
  ];

  it('renders every row with its resolved name/subtitle/raw-cron line', async () => {
    listJobsSpy.mockResolvedValue({ jobs });
    const r = renderRN(<Jobs />);
    await flush();

    expect(hasText(r.root, 'Morning digest')).toBe(true);
    // describeCron('0 9 * * *') → 'every day at 9am'.
    expect(hasText(r.root, 'every day at 9am')).toBe(true);
    expect(hasText(r.root, '0 9 * * *')).toBe(true); // raw-cron line only for a cron trigger

    // job-2: no 'name' → shows its id; describeCron('not a cron') → '' so
    // falls back to the raw cron string itself for the subtitle too.
    expect(hasText(r.root, 'job-2')).toBe(true);
    expect(hasText(r.root, 'not a cron')).toBe(true);

    // job-5: a job in another zone names it, so "9am" can't be misread as
    // this reader's 9am (spec/08 § Cron). job-1 carries no zone and this box
    // is UTC, so its row (asserted above) stays unqualified.
    expect(hasText(r.root, 'Fridays at 9am · Europe/London')).toBe(true);

    // job-3: non-cron trigger type shown verbatim as the subtitle, no raw-cron line.
    expect(hasText(r.root, 'Manual one')).toBe(true);
    expect(hasText(r.root, 'manual')).toBe(true);

    // job-4: no trigger at all → subtitle falls back to the literal 'trigger'.
    expect(hasText(r.root, 'No trigger')).toBe(true);
    expect(hasText(r.root, 'trigger')).toBe(true);

    // The nameless, id-less job: normalise() falls all the way through
    // `String(j['id'] ?? j['jobId'] ?? '')` to an empty id.
    expect(hasText(r.root, 'Nameless job')).toBe(true);
    expect(findHost(r.root, byTestId('job-row-'))).toBeDefined();

    expect(findHost(r.root, byTestId('job-row-job-1'))).toBeDefined();
  });

  it('tapping a row opens the job and its runs, with its id in the query string', async () => {
    listJobsSpy.mockResolvedValue({ jobs });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-row-job-1')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/settings/job-runs?id=job-1');
  });

  it("toggling a row's Switch OFF optimistically flips only that row and commits as a job.patch", async () => {
    listJobsSpy.mockResolvedValue({ jobs });
    const r = renderRN(<Jobs />);
    await flush();
    const otherSwitchesBefore = findAllHost(r.root, byType('Switch'))
      .slice(1)
      .map((s) => s.props.value);
    await actAsync(async () => {
      findAllHost(r.root, byType('Switch'))[0]!.props.onValueChange(false);
      await flush();
    });
    const switchesAfter = findAllHost(r.root, byType('Switch'));
    expect(switchesAfter[0]!.props.value).toBe(false);
    expect(switchesAfter.slice(1).map((s) => s.props.value)).toEqual(otherSwitchesBefore);
    expect(patchJobSpy).toHaveBeenCalledWith('job-1', { enabled: false }, expect.anything());
  });

  it("toggling a disabled row's Switch ON commits as a job.patch", async () => {
    listJobsSpy.mockResolvedValue({ jobs });
    const r = renderRN(<Jobs />);
    await flush();
    const job4Switch = (): ReturnType<typeof findHost> => findAllHost(r.root, byType('Switch'))[3]!;
    expect(job4Switch().props.value).toBe(false);
    await actAsync(async () => {
      job4Switch().props.onValueChange(true);
      await flush();
    });
    expect(job4Switch().props.value).toBe(true);
    expect(patchJobSpy).toHaveBeenCalledWith('job-4', { enabled: true }, expect.anything());
  });

  it('reverts ONLY the toggled row, with no Alert, when the server refuses the change', async () => {
    listJobsSpy.mockResolvedValue({ jobs });
    patchJobSpy.mockRejectedValue(new Error('server rejected'));
    const r = renderRN(<Jobs />);
    await flush();
    const otherSwitchesBefore = findAllHost(r.root, byType('Switch'))
      .slice(1)
      .map((s) => s.props.value);
    await actAsync(async () => {
      findAllHost(r.root, byType('Switch'))[0]!.props.onValueChange(false);
      await flush();
    });
    const switchesAfter = findAllHost(r.root, byType('Switch'));
    expect(switchesAfter[0]!.props.value).toBe(true); // reverted
    expect(switchesAfter.slice(1).map((s) => s.props.value)).toEqual(otherSwitchesBefore);
    expect(__getLastAlert()).toBeNull();
  });
});

describe('Jobs — a job added from another device', () => {
  it('appears while the list is open, on its own timer, without leaving and returning', async () => {
    const added = {
      id: 'job-9',
      name: 'Added elsewhere',
      enabled: true,
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/p', prompt: 'go' },
    };
    listJobsSpy.mockResolvedValue({ jobs: [] });
    const ticks: Array<() => void> = [];
    const real = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      if (ms === JOBS_REFRESH_MS) {
        ticks.push(fn);
        return 0 as never;
      }
      return real(fn, ms);
    }) as never);
    const r = renderRN(<Jobs />);
    await flush();
    spy.mockRestore();
    expect(ticks).toHaveLength(1);
    expect(hasText(r.root, 'Added elsewhere')).toBe(false);
    listJobsSpy.mockResolvedValue({ jobs: [added] });
    await actAsync(async () => {
      ticks[0]?.();
      await flush();
    });
    expect(hasText(r.root, 'Added elsewhere')).toBe(true);
  });
});
