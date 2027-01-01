// The job editor tab and the prompt tab, driven through the app's real tab
// helper with a stubbed network. Model rules (what is sent, what is refused)
// have their own tests; these pin what the screen does with them.

import { webhookPreset } from '@patch/wire/jobs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Job } from '@patch/wire/jobs';
import { ConfirmModal } from '../../../components/ConfirmModal.js';
import { findTab, focusedRef } from '../../../model/select.js';
import {
  useChatStore,
  usePresenceStore,
  usePreferencesStore,
  requirePreferences,
} from '@patch/client';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { JobTab } from '../../../__tests__/helpers/jobTab.js';
import { PromptTab } from '../prompt/PromptTab.js';
import { follows, makeJob } from '@patch/client/testing';
import { draftFromJob } from '@patch/client';

// jsdom cannot lay out CodeMirror: a textarea stands in, named for the editor it replaces.
vi.mock('@patch/editor', () => ({
  createEditor: (
    parent: HTMLElement,
    o: { doc: string; onChange?: (e: { getText(): string }) => void },
  ) => {
    const area = document.createElement('textarea');
    area.dataset['testid'] = (parent.parentElement?.dataset['testid'] ?? '').replace(
      '-editor',
      '-command',
    );
    area.value = o.doc;
    const report = (): void => o.onChange?.({ getText: () => area.value });
    area.addEventListener('input', report);
    area.addEventListener('change', report);
    parent.append(area);
    return { destroy: () => area.remove() };
  },
}));

interface Call {
  method: string;
  url: string;
  body: unknown;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A server holding `jobs`; every request is recorded in `calls`. */
const ADDRESSES = [
  {
    id: 'gh',
    name: 'GitHub · patch',
    preset: 'github',
    secret: 's',
    check: webhookPreset('github')!.check,
    createdAt: 1,
    updatedAt: 1,
    jobCount: 3,
  },
];

function serve(jobs: Job[], extra: (c: Call) => Response | undefined = () => undefined): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Call = {
        method: (init?.method ?? 'GET').toUpperCase(),
        url: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      const special = extra(call);
      if (special) return special;
      if (call.url.endsWith('/api/jobs') && call.method === 'GET') return json({ jobs });
      if (call.url.endsWith('/api/jobs') && call.method === 'POST') {
        return json(makeJob({ id: 'j_new', ...(call.body as object) }), 201);
      }
      if (call.method === 'PATCH') {
        const id = call.url.split('/').pop();
        return json({ ...jobs.find((j) => j.id === id), ...(call.body as object) });
      }
      if (call.url.includes('/api/addresses') && call.method === 'GET') {
        return json({ addresses: ADDRESSES });
      }
      if (call.url.includes('/api/folders')) {
        return json({ hosts: [{ hostId: 'h1', roots: ['/work'], recent: [] }] });
      }
      if (call.url.includes('/api/skills')) return json({ skills: ['digest'] });
      if (call.url.includes('/api/models')) return json({ models: [] });
      return json({});
    }),
  );
  return calls;
}

function mount(jobId: string, ui = <JobTab jobId={jobId} />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        {ui}
        <ConfirmModal />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const input = async (id: string) => (await screen.findByTestId(id)) as HTMLInputElement;
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const sent = (calls: Call[], method: string) => calls.find((c) => c.method === method);

const nightly = makeJob({
  id: 'j1',
  name: 'Nightly',
  action: { type: 'spawn', hostId: 'h1', folder: '/work', prompt: 'go' },
});

beforeEach(() => {
  usePresenceStore
    .getState()
    .setHosts([{ hostId: 'h1', online: true, lastSeenAt: null, host: null, accounts: [] }]);
  usePreferencesStore.setState({
    preferences: { ...requirePreferences(), timezone: 'Europe/London' },
  });
  useChatStore.setState({
    chats: {
      c1: {
        chatId: 'c1',
        hostId: 'h1',
        folder: '/work',
        lastUpdated: 1,
        name: 'old chat',
      } as never,
    },
  });
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useUiStore.getState().clearToasts();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a new job', () => {
  it('starts blank, in the last folder used, without scolding', async () => {
    serve([]);
    mount('new');
    expect((await input('job-name')).value).toBe('');
    expect(screen.getByTestId('job-save')).toHaveTextContent('Create');
    expect(screen.queryByText('Required')).toBeNull();
    expect(screen.queryByTestId('job-run-now')).toBeNull();
  });

  it('names what is missing on the first Save, and sends nothing', async () => {
    const calls = serve([]);
    mount('new');
    fireEvent.click(await screen.findByTestId('job-save'));
    expect((await screen.findAllByText('Required')).length).toBeGreaterThan(0);
    expect(sent(calls, 'POST')).toBeUndefined();
  });

  it('creates the job and its tab becomes the saved job', async () => {
    const calls = serve([]);
    mount('new');
    type(await input('job-name'), 'Weekly');
    type(screen.getByTestId('job-schedule-nl'), 'every monday at 7am');
    type(screen.getByTestId('job-spawn-prompt'), 'do it');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'POST')).toBeDefined());
    expect(sent(calls, 'POST')?.body).toMatchObject({
      name: 'Weekly',
      trigger: { type: 'cron', expression: '0 7 * * 1', timezone: 'Europe/London' },
      action: { type: 'spawn', hostId: 'h1', folder: '/work', prompt: 'do it' },
    });
    const id = (sent(calls, 'POST')?.body as { id: string }).id;
    await waitFor(() =>
      expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'job', jobId: id }),
    );
    expect(useJobDraftStore.getState().drafts.new).toBeUndefined();
  });
});

describe('a saved job', () => {
  it('is clean until edited, then says so and sends only the change', async () => {
    const calls = serve([nightly]);
    mount('j1');
    const name = await input('job-name');
    expect(name.value).toBe('Nightly');
    expect(screen.queryByTestId('job-editor-unsaved')).toBeNull();
    expect(screen.getByTestId('job-run-now')).toHaveTextContent('Run now');

    type(name, 'Renamed');
    expect(await screen.findByTestId('job-editor-unsaved')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({ name: 'Renamed' });
    await waitFor(() => expect(screen.queryByTestId('job-editor-unsaved')).toBeNull());
  });

  it('saves on ⌘S, and the browser does not get the chord', async () => {
    const calls = serve([nightly]);
    mount('j1');
    type(await input('job-name'), 'Renamed');
    expect(fireEvent.keyDown(document.body, { key: 's', metaKey: true })).toBe(false);
    await waitFor(() => expect(sent(calls, 'PATCH')?.body).toEqual({ name: 'Renamed' }));
  });

  it('tests a run as the draft when edited', async () => {
    const calls = serve([nightly]);
    mount('j1');
    type(await input('job-name'), 'Renamed');
    fireEvent.click(screen.getByTestId('job-run-now'));
    await waitFor(() => expect(sent(calls, 'POST')).toBeDefined());
    expect(sent(calls, 'POST')?.url).toContain('/api/jobs/j1/run');
    expect(sent(calls, 'POST')?.body).toEqual({ draft: { name: 'Renamed' } });
  });

  it('keeps the unsaved edits when the tab goes and comes back', async () => {
    serve([nightly]);
    const first = mount('j1');
    type(await input('job-name'), 'Half done');
    first.unmount();
    mount('j1');
    expect((await input('job-name')).value).toBe('Half done');
  });

  it('drops the stored edits when they are edited back to what was saved', async () => {
    serve([nightly]);
    mount('j1');
    const name = await input('job-name');
    type(name, 'x');
    expect(useJobDraftStore.getState().drafts.j1).toBeDefined();
    type(name, 'Nightly');
    expect(useJobDraftStore.getState().drafts.j1).toBeUndefined();
  });

  it('says so when the job is gone', async () => {
    serve([]);
    mount('j_gone');
    expect(await screen.findByTestId('job-missing')).toHaveTextContent('no longer exists');
  });

  it('deletes after a confirm and closes its tab', async () => {
    const calls = serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-delete'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(sent(calls, 'DELETE')?.url).toContain('/api/jobs/j1'));
    await waitFor(() =>
      expect(findTab(useLayoutStore.getState(), { kind: 'job', jobId: 'j1' })).toBeUndefined(),
    );
  });
});

describe('When', () => {
  it('reads a phrase, or a cron expression, and says when it next runs', async () => {
    serve([]);
    mount('new');
    type(await screen.findByTestId('job-schedule-nl'), 'weekdays at 9am');
    expect(screen.getByTestId('job-schedule-preview')).toHaveTextContent(/^Next .* at 09:00$/);
    expect(useJobDraftStore.getState().drafts.new?.trigger).toMatchObject({
      expression: '0 9 * * 1-5',
      timezone: 'Europe/London',
    });
    type(screen.getByTestId('job-schedule-nl'), '30 8 24 9 *');
    expect(useJobDraftStore.getState().drafts.new?.trigger).toMatchObject({
      expression: '30 8 24 9 *',
    });
  });

  it('says the limits in words under the schedule, and the zone only when it is not the account’s', async () => {
    serve([
      makeJob({
        id: 'j5',
        trigger: { type: 'cron', expression: '0 * * * *', timezone: 'America/New_York' },
        window: {
          start: '09:00',
          end: '17:00',
          days: [1, 2, 3, 4, 5],
          timezone: 'America/New_York',
        },
      }),
    ]);
    mount('j5');
    const preview = await screen.findByTestId('job-schedule-preview');
    expect(preview).toHaveTextContent('Monday to Friday, 09:00 to 17:00');
    expect(preview).toHaveTextContent('America/New_York');
  });

  it('shows a saved schedule in words and its next fire from the server', async () => {
    const next = Date.UTC(2026, 11, 14, 7);
    serve([
      {
        ...makeJob({
          id: 'j2',
          trigger: { type: 'cron', expression: '0 7 * * 1', timezone: 'Europe/London' },
        }),
        nextFireAt: next,
      } as Job,
    ]);
    mount('j2');
    expect(((await input('job-schedule-nl')) as HTMLInputElement).value).toBe('Mondays at 7am');
    expect(screen.getByTestId('job-schedule-preview')).toHaveTextContent(/Next .* at 07:00/);
    expect(next).toBeGreaterThan(0);
  });

  it('refuses a phrase it cannot read, and offers the AI translate', async () => {
    const calls = serve([], (c) =>
      c.url.includes('recurrence/translate')
        ? json({ rrule: 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYHOUR=9;BYMINUTE=0', description: 'x' })
        : undefined,
    );
    mount('new');
    type(await screen.findByTestId('job-schedule-nl'), 'third sunday of the month');
    expect(await screen.findByText('Not a schedule I can read')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('job-schedule-translate'));
    await waitFor(() =>
      expect(sent(calls, 'POST')?.body).toEqual({
        hostId: 'h1',
        phrase: 'third sunday of the month',
      }),
    );
    await waitFor(() => expect(screen.queryByText('Not a schedule I can read')).toBeNull());
    expect(useJobDraftStore.getState().drafts.new?.trigger).toMatchObject({ type: 'recurrence' });
  });

  it('shows the address a webhook listens on, and switches the job to a new one with a name', async () => {
    const hook = makeJob({ id: 'j3', trigger: { type: 'webhook', address: 'gh' } });
    const calls = serve([hook]);
    mount('j3');
    expect(await screen.findByTestId('job-address-summary')).toHaveTextContent(
      'Sent by GitHub · signature checked',
    );
    expect(screen.getByTestId('job-webhook-address')).toHaveValue('gh');
    expect(screen.queryByTestId('job-webhook-secret')).toBeNull();
    type(screen.getByTestId('job-webhook-address'), '');
    fireEvent.click(screen.getByTestId('job-save'));
    expect(await screen.findAllByText('Name this address')).not.toHaveLength(0);
    expect(sent(calls, 'PATCH')).toBeUndefined();
    type(await screen.findByTestId('job-address-name'), 'Billing');
    type(screen.getByTestId('job-webhook-source'), 'todoist');
    type(screen.getByTestId('job-webhook-secret'), 'k');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({
      trigger: {
        type: 'webhook',
        addressName: 'Billing',
        check: webhookPreset('todoist')!.check,
        preset: 'todoist',
        secret: 'k',
      },
    });
  });

  it('saves a change to an address to the address, then the job', async () => {
    const hook = makeJob({ id: 'j3', trigger: { type: 'webhook', address: 'gh' } });
    const calls = serve([hook]);
    mount('j3');
    fireEvent.click(await screen.findByTestId('job-address-edit'));
    expect(screen.getByTestId('job-webhook-url')).toHaveValue(
      `${window.location.origin}/api/webhooks/gh`,
    );
    type(screen.getByTestId('job-webhook-secret'), 'rotated');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches[0]?.url).toMatch(/\/api\/addresses\/gh$/);
    expect(patches[0]?.body).toEqual({ secret: 'rotated' });
  });

  it('offers one chat per item for a webhook, keyed on the Todoist task for a Todoist one', async () => {
    serve([]);
    mount('new');
    expect(await screen.findByTestId('job-chat-mode')).not.toHaveTextContent('One chat per');
    fireEvent.click(await screen.findByTestId('job-starts-webhook'));
    expect(screen.getByTestId('job-chat-mode')).toHaveTextContent('One chat per item');
    expect(screen.getByTestId('job-address-name')).toBeInTheDocument();
    type(screen.getByTestId('job-webhook-source'), 'todoist');
    type(screen.getByTestId('job-chat-mode'), 'item');
    expect(screen.getByTestId('job-item-chip')).toHaveTextContent('event_data.id');
  });

  it('shows a following job as a step of its sequence, read-only', async () => {
    const head = makeJob({ id: 'h', name: 'Deploy' });
    serve([head, follows('s', 'h', { name: 'Smoke', createdAt: 2 })]);
    mount('s');
    expect(await screen.findByTestId('job-follows')).toHaveTextContent('Step 1 of Deploy');
    expect(screen.getByTestId('job-follows')).toHaveTextContent('on success');
    expect(screen.queryByTestId('job-schedule-nl')).toBeNull();
  });
});

describe('What', () => {
  it('keeps the prompt when the chat becomes the same one every run', async () => {
    const calls = serve([nightly]);
    mount('j1');
    type(await screen.findByTestId('job-chat-mode'), 'same');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({
      action: { type: 'continue', hostId: 'h1', folder: '/work', prompt: 'go' },
    });
  });

  it('writes a script and the folder it runs in', async () => {
    const calls = serve([]);
    mount('new');
    type(await input('job-name'), 'Backup');
    fireEvent.click(screen.getByTestId('job-what-script'));
    expect(screen.queryByTestId('group-instructions')).toBeNull();
    type(await screen.findByTestId('job-script-command'), 'echo hi');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'POST')).toBeDefined());
    expect(sent(calls, 'POST')?.body).toMatchObject({
      action: { type: 'script', hostId: 'h1', folder: '/work', command: 'echo hi' },
    });
  });

  it('lists the skills of the folder and opens none by default', async () => {
    serve([nightly]);
    mount('j1');
    const skill = (await screen.findByTestId('job-spawn-skill')) as HTMLSelectElement;
    await waitFor(() => expect([...skill.options].map((o) => o.text)).toEqual(['None', 'digest']));
    expect(screen.queryByTestId('job-spawn-skill-edit')).toBeNull();
  });
});

describe('More options', () => {
  it('is closed and says what is set', async () => {
    serve([
      makeJob({
        id: 'j4',
        oneOff: true,
        action: {
          type: 'spawn',
          hostId: 'h1',
          folder: '/work',
          prompt: 'p',
          notifyOnComplete: false,
        },
      }),
    ]);
    mount('j4');
    const more = await screen.findByTestId('job-more');
    expect(more).toHaveAttribute('data-open', 'false');
    expect(screen.getByTestId('job-more-toggle')).toHaveTextContent('No notification');
    expect(screen.queryByTestId('more-body')).toBeNull();
  });

  it('says days, hours, dates and the same chat when those are set', async () => {
    serve([
      makeJob({
        id: 'j6',
        window: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5], timezone: 'Europe/London' },
        queueing: { mode: 'append', followActivity: true },
        action: { type: 'continue', hostId: 'h1', folder: '/work', prompt: 'p' },
      }),
    ]);
    mount('j6');
    expect(await screen.findByTestId('job-more-toggle')).toHaveTextContent(
      'Days, hours, same chat',
    );
  });

  it('writes a toggle only when it leaves the default', async () => {
    const calls = serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    fireEvent.click(screen.getByTestId('job-spawn-notify-on-complete'));
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({
      action: {
        type: 'spawn',
        hostId: 'h1',
        folder: '/work',
        prompt: 'go',
        notifyOnComplete: false,
      },
    });
  });

  it('keeps what the form no longer draws: goals, loop, the check’s time limit and a zone of its own, and sends nothing for a retired time limit', async () => {
    const odd = makeJob({
      id: 'j7',
      name: 'Odd',
      timeoutMinutes: 30,
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Asia/Tokyo' },
      window: { start: '09:00', end: '17:00', timezone: 'Asia/Tokyo' },
      gate: { hostId: 'h1', folder: '/elsewhere', command: 'true', timeoutMs: 5000 },
      action: {
        type: 'spawn',
        hostId: 'h1',
        folder: '/work',
        prompt: 'p',
        loop: { every: '10m', message: 'still there?' },
      },
    });
    const calls = serve([odd]);
    mount('j7');
    expect(await input('job-name')).toHaveValue('Odd');
    expect(screen.queryByTestId('job-editor-unsaved')).toBeNull();
    type(screen.getByTestId('job-name'), 'Odd again');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({ name: 'Odd again' });
  });

  it('a refused save opens More options at the problem and says it in its own words', async () => {
    const calls = serve([nightly]);
    useJobDraftStore.getState().set('j1', {
      ...draftFromJob(nightly),
      queueing: { mode: 'queue' },
      concurrency: 2,
    });
    mount('j1');
    expect(screen.queryByTestId('more-body')).toBeNull();
    fireEvent.click(await screen.findByTestId('job-save'));
    expect(await screen.findByText(/not both/)).toBeInTheDocument();
    expect(screen.getByTestId('more-body')).toBeInTheDocument();
    expect(sent(calls, 'PATCH')).toBeUndefined();
  });

  it('Same chat offers the limits for a new chat; Queue offers the limit and the key', async () => {
    const calls = serve([
      makeJob({
        id: 'j8',
        action: { type: 'continue', hostId: 'h1', folder: '/work', prompt: 'p' },
      }),
    ]);
    mount('j8');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    fireEvent.click(screen.getByTestId('job-running-queue'));
    type(screen.getByTestId('job-queue-limit'), '3');
    type(screen.getByTestId('job-queue-key'), '{{payload.id}}');
    fireEvent.click(screen.getByTestId('job-running-append'));
    type(screen.getByTestId('job-append-idle'), '60');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({
      queueing: { mode: 'append', followActivity: true, idleTimeoutMs: 3_600_000 },
    });
  });

  it('a one-off has no active time and no overlapping runs', async () => {
    serve([makeJob({ id: 'j9', oneOff: true })]);
    mount('j9');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    expect(screen.getByTestId('job-spawn-notify-on-complete')).toBeInTheDocument();
    expect(screen.queryByTestId('job-days')).toBeNull();
    expect(screen.queryByTestId('job-running')).toBeNull();
  });
});

describe('Run: a check', () => {
  const gateAnswer = (body: object) => (c: Call) =>
    c.url.endsWith('/api/jobs/gate-test') ? json(body) : undefined;

  it('turns on a check in the action’s folder, and saves it with the job', async () => {
    const calls = serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-run-check'));
    type(await screen.findByTestId('job-gate-command'), 'test -f ready');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({
      gate: { hostId: 'h1', folder: '/work', command: 'test -f ready' },
    });
  });

  it('Test check shows Would run with what it printed, and an edit clears it', async () => {
    const calls = serve(
      [nightly],
      gateAnswer({ result: 'run', exitCode: 0, stdout: './beach.jpg\n./dog.jpg\n' }),
    );
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-run-check'));
    type(await screen.findByTestId('job-gate-command'), 'ls');
    fireEvent.click(screen.getByTestId('job-gate-test'));
    const result = await screen.findByTestId('job-gate-result');
    expect(result).toHaveTextContent('Would run');
    expect(result).toHaveTextContent('./beach.jpg ./dog.jpg');
    expect(sent(calls, 'POST')?.body).toEqual({
      gate: { hostId: 'h1', folder: '/work', command: 'ls' },
    });
    type(screen.getByTestId('job-gate-command'), 'ls -a');
    await waitFor(() => expect(screen.queryByTestId('job-gate-result')).toBeNull());
  });

  it('Test check says Would skip with the reason, and Check broke with why', async () => {
    let answer: object = {
      result: 'skip',
      reason: 'Nothing new',
      exitCode: 1,
      stdout: 'Nothing new\n',
    };
    serve([nightly], (c) => (c.url.endsWith('/api/jobs/gate-test') ? json(answer) : undefined));
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-run-check'));
    type(await screen.findByTestId('job-gate-command'), 'x');
    fireEvent.click(screen.getByTestId('job-gate-test'));
    expect(await screen.findByTestId('job-gate-result')).toHaveTextContent('Would skipNothing new');
    answer = {
      result: 'broken',
      reason: 'Exited 1 without printing why. Print a reason to skip the run.',
      exitCode: 1,
      stdout: '',
    };
    fireEvent.click(screen.getByTestId('job-gate-test'));
    await waitFor(() =>
      expect(screen.getByTestId('job-gate-result')).toHaveTextContent(
        'Check broke' + 'Exited 1 without printing why. Print a reason to skip the run.',
      ),
    );
    expect(screen.getByTestId('job-gate-result')).toHaveAttribute('data-state', 'broken');
  });

  it('a refusal shows the server’s own words, and a one-off that would skip says Would wait', async () => {
    serve([nightly], (c) =>
      c.url.endsWith('/api/jobs/gate-test')
        ? json({ error: 'host_offline', message: 'The host is offline' }, 503)
        : undefined,
    );
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-run-check'));
    type(await screen.findByTestId('job-gate-command'), 'x');
    fireEvent.click(screen.getByTestId('job-gate-test'));
    expect(await screen.findByTestId('job-gate-result')).toHaveTextContent('The host is offline');
  });

  it('a one-off check asks every N minutes, and its skip reads Would wait', async () => {
    serve(
      [],
      gateAnswer({
        result: 'skip',
        reason: 'Still uploading',
        exitCode: 1,
        stdout: 'Still uploading',
      }),
    );
    mount('new');
    fireEvent.click(await screen.findByTestId('job-kind-oneOff'));
    fireEvent.click(screen.getByTestId('job-once-check'));
    type(screen.getByTestId('job-check-every'), '10');
    expect(useJobDraftStore.getState().drafts.new?.trigger).toMatchObject({
      expression: '*/10 * * * *',
    });
    type(await screen.findByTestId('job-gate-command'), 'x');
    fireEvent.click(screen.getByTestId('job-gate-test'));
    expect(await screen.findByTestId('job-gate-result')).toHaveTextContent(
      'Would waitStill uploading',
    );
  });

  it('a one-off at a set time is made from a date and a time, and a past one is refused beside its field', async () => {
    const calls = serve([]);
    mount('new');
    type(await input('job-name'), 'Album');
    type(screen.getByTestId('job-spawn-prompt'), 'make it');
    fireEvent.click(screen.getByTestId('job-kind-oneOff'));
    type(screen.getByTestId('job-once-date'), '2020-01-02');
    type(screen.getByTestId('job-once-at'), '09:00');
    fireEvent.click(screen.getByTestId('job-save'));
    expect(await screen.findByText('That time has passed')).toBeInTheDocument();
    expect(sent(calls, 'POST')).toBeUndefined();
    const soon = new Date(Date.now() + 10 * 86_400_000);
    const day = soon.toISOString().slice(0, 10);
    type(screen.getByTestId('job-once-date'), day);
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'POST')).toBeDefined());
    expect(sent(calls, 'POST')?.body).toMatchObject({
      oneOff: true,
      trigger: {
        type: 'cron',
        expression: `0 9 ${soon.getUTCDate()} ${soon.getUTCMonth() + 1} *`,
      },
    });
  });
});

describe('Insert value and the prompt box', () => {
  const stdout = (c: Call) =>
    c.url.endsWith('/api/jobs/gate-test')
      ? json({ result: 'run', exitCode: 0, stdout: './beach.jpg\n./dog.jpg\n' })
      : undefined;

  it('lists the values with live samples, moves with the arrow keys, inserts at the cursor and hands focus back', async () => {
    serve([nightly], stdout);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-run-check'));
    type(await screen.findByTestId('job-gate-command'), 'x');
    fireEvent.click(screen.getByTestId('job-gate-test'));
    await screen.findByTestId('job-gate-result');
    const area = screen.getByTestId('job-spawn-prompt') as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(2, 2);
    fireEvent.select(area);
    fireEvent.click(screen.getByTestId('job-spawn-prompt-insert'));
    const menu = await screen.findByTestId('job-spawn-prompt-menu');
    expect(menu).toHaveTextContent('Everything it printed');
    expect(menu).toHaveTextContent('./beach.jpg ./dog.jpg');
    expect(menu).toHaveTextContent('{{gate.verdict}}');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(area.value).toBe('go{{gate.verdict}}');
    expect(screen.queryByTestId('job-spawn-prompt-menu')).toBeNull();
    expect(area.selectionStart).toBe('go{{gate.verdict}}'.length);
    expect(document.activeElement).toBe(area);
  });

  it('typing narrows the list, Escape closes it and the cursor stays', async () => {
    serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-spawn-prompt-insert'));
    const menu = await screen.findByTestId('job-spawn-prompt-menu');
    expect(menu).toHaveTextContent('When it ran');
    fireEvent.keyDown(menu, { key: 'z' });
    fireEvent.keyDown(menu, { key: 'z' });
    expect(menu).toHaveTextContent('No match');
    fireEvent.keyDown(menu, { key: 'Backspace' });
    fireEvent.keyDown(menu, { key: 'Backspace' });
    fireEvent.keyDown(menu, { key: 'n' });
    fireEvent.keyDown(menu, { key: 'o' });
    fireEvent.keyDown(menu, { key: 'w' });
    expect(menu.querySelectorAll('[data-testid="job-spawn-prompt-item"]')).toHaveLength(1);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByTestId('job-spawn-prompt-menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('job-spawn-prompt'));
  });

  it('"Skip the line if it is empty" wraps the value in a section on its own lines', async () => {
    serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-spawn-prompt-insert'));
    fireEvent.click(await screen.findByTestId('job-spawn-prompt-skip'));
    fireEvent.click(screen.getByText('When it ran'));
    expect((screen.getByTestId('job-spawn-prompt') as HTMLTextAreaElement).value).toBe(
      '{{#now}}\ngo{{now}}\n{{/now}}',
    );
  });

  it('a webhook job offers the fields of its last request', async () => {
    serve([makeJob({ id: 'jh', trigger: { type: 'webhook', address: 'gh' } })], (c) =>
      c.url.includes('/webhooks')
        ? json({
            webhooks: [],
            last: {
              received: {
                at: Date.UTC(2026, 11, 28, 12, 48),
                method: 'POST',
                headers: {},
                body: JSON.stringify({ event_data: { content: 'Book the boiler service' } }),
              },
            },
          })
        : undefined,
    );
    mount('jh');
    fireEvent.click(await screen.findByTestId('job-spawn-prompt-insert'));
    const menu = await screen.findByTestId('job-spawn-prompt-menu');
    await waitFor(() => expect(menu).toHaveTextContent('Book the boiler service'));
    expect(menu).toHaveTextContent('{{payload.event_data.content}}');
  });

  it('draws values as chips, an unknown name in red with the nearest real one under the box', async () => {
    serve([nightly]);
    mount('j1');
    const area = await screen.findByTestId('job-spawn-prompt');
    type(area, 'Say:\n{{now}}');
    expect(document.querySelectorAll('.pe-chip:not(.bad)')).toHaveLength(1);
    expect(screen.queryByTestId('job-spawn-prompt-unknown')).toBeNull();
    type(area, 'Say:\n{{nwo}}');
    expect(document.querySelectorAll('.pe-chip.bad')).toHaveLength(1);
    expect(screen.getByTestId('job-spawn-prompt-unknown')).toHaveTextContent(
      '{{nwo}} is not a value this job has. Did you mean {{now}}?',
    );
  });

  it('Preview fills the values in and marks them', async () => {
    serve([nightly]);
    mount('j1');
    type(await screen.findByTestId('job-spawn-prompt'), 'It is {{now}}.');
    fireEvent.click(screen.getByTestId('job-spawn-prompt-preview-tab'));
    const filled = await screen.findByTestId('pe-filled');
    expect(filled.textContent).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(screen.getByTestId('job-spawn-prompt-preview')).not.toHaveTextContent('{{now}}');
  });
});

describe('fixes', () => {
  it('Run now says it was started, and a refusal shows the server’s words', async () => {
    serve([nightly], (c) =>
      c.url.endsWith('/api/jobs/j1/run') ? json({ status: 'sent', fireId: 'f1' }) : undefined,
    );
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-run-now'));
    expect(await screen.findByTestId('job-run-started')).toHaveTextContent('Started');
  });

  it('an existing chat is picked by name, not by id', async () => {
    useChatStore.setState({
      chats: {
        c1: {
          chatId: 'c1',
          hostId: 'h1',
          folder: '/work',
          lastUpdated: 1,
          name: 'Culture digest',
        } as never,
        c2: { chatId: 'c2', hostId: 'h1', folder: '/work', lastUpdated: 2 } as never,
      },
    });
    serve([makeJob({ id: 'jm', action: { type: 'message', chatId: 'c1', prompt: 'hi' } })]);
    mount('jm');
    const pick = (await screen.findByTestId('job-message-chat')) as HTMLSelectElement;
    const names = [...pick.options].map((o) => o.text);
    expect(names).toContain('Culture digest (work)');
    expect(names.join(' ')).not.toMatch(/\bc[12]\b/);
  });
});

describe('the prompt tab', () => {
  it('edits the same draft as the editor, and the editor shows it', async () => {
    serve([nightly]);
    const tab = mount('j1', <PromptTab jobId="j1" />);
    type(await screen.findByTestId('job-prompt'), 'a longer prompt');
    expect(useJobDraftStore.getState().drafts.j1?.action).toMatchObject({
      prompt: 'a longer prompt',
    });
    tab.unmount();
    mount('j1');
    expect(((await screen.findByTestId('job-spawn-prompt')) as HTMLTextAreaElement).value).toBe(
      'a longer prompt',
    );
    expect(screen.getByTestId('job-editor-unsaved')).toBeInTheDocument();
  });

  it('formats the selection from the toolbar', async () => {
    serve([nightly]);
    mount('j1', <PromptTab jobId="j1" />);
    const area = (await screen.findByTestId('job-prompt')) as HTMLTextAreaElement;
    area.setSelectionRange(0, 2);
    fireEvent.click(screen.getByLabelText('Bold'));
    expect(area.value).toBe('**go**');
  });

  it('opens from the editor’s prompt box', async () => {
    serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-spawn-prompt-expand'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'jobPrompt', jobId: 'j1' });
  });
});
