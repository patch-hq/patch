// The job form (spec/15 § Job editor): every job that exists opens and saves unchanged, and each
// choice of the redesigned form does what the shared model says, in phone controls.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import JobEditor from '../app/settings/job-editor';
import {
  renderRN,
  renderRNWithNodeMock,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __clearLastAlert, __getLastAlert } from './stubs/react-native';
import { clearDeviceCopies, useChatStore, usePresenceStore } from '@patch/client';
import { useFolderStore } from '../src/stores/folderStore';
import type { Job } from '@patch/wire/jobs';
import { putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { CORPUS } from '../../../packages/client/test/jobs/corpus';

const HOST = 'h1';

vi.mock('../src/api/rest', () => ({
  api: {
    deleteJob: vi.fn(),
    runJob: vi.fn(),
    skills: vi.fn(),
    models: vi.fn(),
    listAddresses: vi.fn(),
    testGate: vi.fn(),
    jobWebhooks: vi.fn(),
  },
}));

const createJobSpy = vi.fn();
const patchJobSpy = vi.fn();
let stored: Job[] = [];

beforeEach(() => {
  clearDeviceCopies();
  resetOutbox();
  stored = [];
  createJobSpy.mockReset().mockResolvedValue({});
  patchJobSpy.mockReset().mockResolvedValue({});
  mockClientApi({
    createJob: createJobSpy,
    patchJob: patchJobSpy,
    listJobs: async () => ({ jobs: stored }),
  });
  putSettings({ preferences: { timezone: 'Europe/London' } });
  vi.mocked(api.skills).mockReset().mockResolvedValue({ skills: [] });
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: [] });
  vi.mocked(api.listAddresses).mockReset().mockResolvedValue({ addresses: [] });
  vi.mocked(api.testGate).mockReset();
  vi.mocked(api.jobWebhooks).mockReset().mockResolvedValue({ webhooks: [] });
  __resetRouterMock();
  __clearLastAlert();
  __setLocalSearchParams({});
  useChatStore.getState()._reset();
  useFolderStore.setState(useFolderStore.getInitialState(), true);
  useFolderStore.getState().setHostFolders({ hostId: HOST, roots: ['/work'], recent: [] });
  usePresenceStore.setState({
    hosts: {
      [HOST]: {
        hostId: HOST,
        online: true,
        lastSeenAt: 1,
        host: null,
        registeredName: 'Mac',
        accounts: {},
      },
    },
  });
});

type Rendered = ReturnType<typeof renderRN>;
const press = async (r: Rendered, id: string): Promise<void> => {
  await actAsync(async () => {
    findHost(r.root, byTestId(id)).props.onPress();
    await flush();
  });
};
const type = async (r: Rendered, id: string, text: string): Promise<void> => {
  await actAsync(async () => {
    findHost(r.root, byTestId(id)).props.onChangeText(text);
    await flush();
  });
};
const present = (r: Rendered, id: string): boolean => findAllHost(r.root, byTestId(id)).length > 0;
const selected = (r: Rendered, id: string): boolean =>
  findHost(r.root, byTestId(id)).props.accessibilityState.selected === true;

async function openNew(): Promise<Rendered> {
  const r = renderRN(<JobEditor />);
  await flush();
  return r;
}

// `payloadSections` is stored with `goals: []`, which the wire's own schema refuses, so the list the
// phone is given by a real server never holds it; the rest of the corpus is every shape that does exist.
const ON_THE_WIRE = Object.entries(CORPUS).filter(([name]) => name !== 'payloadSections');

describe('every stored job opens and saves unchanged', () => {
  it.each(ON_THE_WIRE)('%s', async (_name, job) => {
    stored = Object.values(CORPUS);
    __setLocalSearchParams({ id: job.id });
    const r = renderRN(<JobEditor />);
    await flush();
    expect(present(r, 'job-name')).toBe(true);
    await press(r, 'job-save');
    expect(__getLastAlert()).toBeNull();
    expect(patchJobSpy).toHaveBeenCalledTimes(1);
    expect(patchJobSpy.mock.calls[0]?.[0]).toBe(job.id);
    expect(patchJobSpy.mock.calls[0]?.[1]).toEqual({});
  });
});

describe('When', () => {
  it('Repeats on a schedule is the start, with its schedule box and its line', async () => {
    const r = await openNew();
    expect(selected(r, 'job-kind-repeats')).toBe(true);
    expect(selected(r, 'job-starts-from-schedule')).toBe(true);
    expect(present(r, 'job-schedule')).toBe(true);
    expect(present(r, 'job-schedule-summary')).toBe(true);
  });

  it('clearing the schedule leaves it empty, not "every day at 12am"', async () => {
    const r = await openNew();
    await type(r, 'job-schedule', '');
    expect(findHost(r.root, byTestId('job-schedule')).props.value).toBe('');
    await press(r, 'job-save');
    expect(textOf(r.root)).toContain('Not a schedule I can read');
  });

  it('One-off shows Runs when, a date and a time', async () => {
    const r = await openNew();
    await press(r, 'job-kind-oneOff');
    expect(selected(r, 'job-runs-when-time')).toBe(true);
    expect(present(r, 'job-once-date')).toBe(true);
    expect(findHost(r.root, byTestId('job-once-time')).props.value).toBe('09:00');
    expect(present(r, 'job-schedule')).toBe(false);
  });

  it('a date is chosen from the month grid', async () => {
    const r = await openNew();
    await press(r, 'job-kind-oneOff');
    await press(r, 'job-once-date');
    await press(r, 'job-once-date-today');
    expect(textOf(findHost(r.root, byTestId('job-once-date')))).toMatch(/\d{4}$/);
  });

  it('a one-off check asks every N minutes, and keeps the check typed when you go back and forth', async () => {
    const r = await openNew();
    await press(r, 'job-kind-oneOff');
    await press(r, 'job-runs-when-check');
    expect(findHost(r.root, byTestId('job-check-every')).props.value).toBe('5');
    await type(r, 'job-gate-command', 'test -f done');
    await press(r, 'job-runs-when-webhook');
    expect(present(r, 'job-gate-command')).toBe(false);
    await press(r, 'job-runs-when-check');
    expect(findHost(r.root, byTestId('job-gate-command')).props.value).toBe('test -f done');
  });

  it('a webhook job picks its sender', async () => {
    const r = await openNew();
    await press(r, 'job-starts-from-webhook');
    expect(present(r, 'job-webhook-address')).toBe(true);
    expect(present(r, 'job-schedule')).toBe(false);
    expect(present(r, 'job-address-name')).toBe(true);
  });
});

describe('the check', () => {
  const withCheck = async (): Promise<Rendered> => {
    const r = await openNew();
    await press(r, 'job-run-check');
    await type(r, 'job-gate-command', 'echo hi');
    return r;
  };

  it('Test check runs the check as written and shows what it printed', async () => {
    vi.mocked(api.testGate).mockResolvedValue({ result: 'run', exitCode: 0, stdout: 'hi\n' });
    const r = await withCheck();
    await press(r, 'job-gate-test');
    expect(api.testGate).toHaveBeenCalledWith({
      gate: expect.objectContaining({ command: 'echo hi' }),
    });
    expect(textOf(findHost(r.root, byTestId('job-gate-result')))).toContain('Would run');
    expect(textOf(findHost(r.root, byTestId('job-gate-result')))).toContain('hi');
  });

  it('a skip says Would skip with its reason, and an edit clears it', async () => {
    vi.mocked(api.testGate).mockResolvedValue({
      result: 'skip',
      reason: 'Nothing new',
      exitCode: 1,
      stdout: 'Nothing new',
    });
    const r = await withCheck();
    await press(r, 'job-gate-test');
    expect(textOf(findHost(r.root, byTestId('job-gate-result')))).toContain('Would skip');
    expect(textOf(findHost(r.root, byTestId('job-gate-result')))).toContain('Nothing new');
    await type(r, 'job-gate-command', 'echo ho');
    expect(present(r, 'job-gate-result')).toBe(false);
  });

  it('a one-off that would not run now says Would wait', async () => {
    vi.mocked(api.testGate).mockResolvedValue({
      result: 'skip',
      reason: 'Still uploading',
      exitCode: 1,
      stdout: 'Still uploading',
    });
    const r = await openNew();
    await press(r, 'job-kind-oneOff');
    await press(r, 'job-runs-when-check');
    await type(r, 'job-gate-command', 'test -f done');
    await press(r, 'job-gate-test');
    expect(textOf(findHost(r.root, byTestId('job-gate-result')))).toContain('Would wait');
  });

  it('a broken check says why in the check’s own words', async () => {
    vi.mocked(api.testGate).mockResolvedValue({
      result: 'broken',
      reason: 'Exited 1 without printing why. Print a reason to skip the run.',
      exitCode: 1,
      stdout: '',
    });
    const r = await withCheck();
    await press(r, 'job-gate-test');
    const strip = textOf(findHost(r.root, byTestId('job-gate-result')));
    expect(strip).toContain('Check broke');
    expect(strip).toContain('Exited 1 without printing why');
  });

  it('with no check written, Test check names it on the check and runs nothing', async () => {
    const r = await openNew();
    await press(r, 'job-run-check');
    await press(r, 'job-gate-test');
    expect(api.testGate).not.toHaveBeenCalled();
    expect(present(r, 'job-gate-result')).toBe(false);
    expect(hasText(r.root, 'Add the check')).toBe(true);
  });

  it('a refused test shows the server’s words, not just that it was refused', async () => {
    vi.mocked(api.testGate).mockRejectedValue(new Error('Host Mac is offline'));
    const r = await withCheck();
    await press(r, 'job-gate-test');
    expect(textOf(findHost(r.root, byTestId('job-gate-result')))).toContain('Host Mac is offline');
  });
});

describe('Instructions', () => {
  it('Insert value lists what the check printed, and puts the value in the prompt', async () => {
    vi.mocked(api.testGate).mockResolvedValue({
      result: 'run',
      exitCode: 0,
      stdout: './beach.jpg',
    });
    const r = await openNew();
    await press(r, 'job-run-check');
    await type(r, 'job-gate-command', 'echo ./beach.jpg');
    await press(r, 'job-gate-test');
    await press(r, 'job-prompt-insert');
    expect(hasText(r.root, './beach.jpg')).toBe(true);
    await press(r, 'insert-value-gate.stdout');
    expect(findHost(r.root, byTestId('job-prompt')).props.value).toContain('{{gate.stdout}}');
  });

  it('a name the job does not have is named in red with the nearest it does have', async () => {
    const r = await openNew();
    await press(r, 'job-run-check');
    await type(r, 'job-gate-command', 'echo hi');
    await type(r, 'job-prompt', 'Say {{gate.output}}');
    expect(textOf(r.root)).toContain('{{gate.output}} is not a value this job has');
    expect(textOf(r.root)).toContain('{{gate.stdout}}');
  });

  it('Preview fills the values in', async () => {
    vi.mocked(api.testGate).mockResolvedValue({ result: 'run', exitCode: 0, stdout: './dog.jpg' });
    const r = await openNew();
    await press(r, 'job-run-check');
    await type(r, 'job-gate-command', 'echo ./dog.jpg');
    await press(r, 'job-gate-test');
    await type(r, 'job-prompt', 'New: {{gate.stdout}}');
    await press(r, 'job-prompt-mode-preview');
    expect(textOf(findHost(r.root, byTestId('job-prompt-preview')))).toBe('New: ./dog.jpg');
  });

  it('a script has no instructions: its command is under What', async () => {
    const r = await openNew();
    await press(r, 'job-do-script');
    expect(present(r, 'job-prompt')).toBe(false);
    expect(present(r, 'job-script-command')).toBe(true);
  });
});

describe('More options', () => {
  it('is closed to begin with, and opens to Active time, Runs, Chat and Organise', async () => {
    const r = await openNew();
    expect(present(r, 'job-days')).toBe(false);
    await press(r, 'job-more');
    expect(present(r, 'job-days')).toBe(true);
    expect(present(r, 'job-running')).toBe(true);
    expect(present(r, 'job-spawn-notify-on-complete')).toBe(true);
    expect(present(r, 'job-group')).toBe(true);
  });

  it('a one-off has only the chat settings and the group', async () => {
    const r = await openNew();
    await press(r, 'job-kind-oneOff');
    await press(r, 'job-more');
    expect(present(r, 'job-days')).toBe(false);
    expect(present(r, 'job-running')).toBe(false);
    expect(present(r, 'job-spawn-notify-on-complete')).toBe(true);
    expect(present(r, 'job-group')).toBe(true);
  });

  it('Some days shows the weekdays, and the closed heading lists what is set', async () => {
    const r = await openNew();
    await press(r, 'job-more');
    await press(r, 'job-days-some');
    expect(selected(r, 'job-weekday-1')).toBe(true);
    expect(selected(r, 'job-weekday-6')).toBe(false);
    await press(r, 'job-weekday-6');
    expect(selected(r, 'job-weekday-6')).toBe(true);
    await press(r, 'job-more');
    expect(textOf(findHost(r.root, byTestId('job-more-summary')))).toContain('Days');
  });

  it('for a scheduled job with a check the choice is Skip, not Queue', async () => {
    const r = await openNew();
    await press(r, 'job-run-check');
    await press(r, 'job-more');
    expect(present(r, 'job-running-queue')).toBe(true);
    expect(textOf(findHost(r.root, byTestId('job-running-queue')))).toBe('Skip');
    expect(present(r, 'job-at-a-time')).toBe(true);
  });

  it('Same chat is offered only where the action keeps its chat', async () => {
    const r = await openNew();
    await press(r, 'job-more');
    expect(present(r, 'job-running-append')).toBe(false);
  });
});

describe('problems', () => {
  it('each is beside its own field and the first is brought into view', async () => {
    const r = await openNew();
    await type(r, 'job-name', 'Photos');
    await press(r, 'job-save');
    expect(__getLastAlert()).toBeNull();
    expect(createJobSpy).not.toHaveBeenCalled();
    expect(textOf(r.root)).toContain('action must carry a skill, a prompt, or both');
  });

  it('a problem inside More options opens it and scrolls to the field', async () => {
    const scrollTo = vi.fn();
    const r = renderRNWithNodeMock(<JobEditor />, () => ({ scrollTo }));
    await flush();
    await type(r, 'job-name', 'Photos');
    await type(r, 'job-prompt', 'Do it');
    await press(r, 'job-more');
    await press(r, 'job-days-some');
    await press(r, 'job-hours-between');
    await type(r, 'job-hours-start', '25:00');
    await press(r, 'job-more');
    expect(present(r, 'job-hours-start')).toBe(false);
    await press(r, 'job-save');
    await actAsync(async () => {
      await new Promise((res) => setTimeout(res, 80));
      await flush();
    });
    expect(present(r, 'job-hours-start')).toBe(true);
    // The stub View sits 120 down its parent; the page stops a little above it.
    expect(scrollTo).toHaveBeenCalledWith({ y: 96 });
  });
});
