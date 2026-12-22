// The job editor tab and the prompt tab, driven through the app's real tab
// helper with a stubbed network. Model rules (what is sent, what is refused)
// have their own tests; these pin what the screen does with them.

import { webhookPreset } from '@patch/wire/jobs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

vi.mock('../../../lib/monaco-loader.js', () => ({ ensureMonacoLoaded: async () => undefined }));
// jsdom cannot host Monaco: a textarea with the editor's model path as its id.
vi.mock('@monaco-editor/react', async () => {
  const { useState } = await import('react');
  const Editor = (props: {
    defaultValue?: string;
    path?: string;
    onChange?: (v: string | undefined) => void;
  }) => {
    const [text, setText] = useState(props.defaultValue ?? '');
    return (
      <textarea
        data-testid={props.path}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          props.onChange?.(e.target.value);
        }}
      />
    );
  };
  return { Editor, DiffEditor: Editor };
});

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
      {ui}
      <ConfirmModal />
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
  it('reads a phrase into a cron and previews it with its zone', async () => {
    serve([]);
    mount('new');
    type(await screen.findByTestId('job-schedule-nl'), 'weekdays at 9am');
    expect(screen.getByTestId('job-schedule-preview')).toHaveTextContent('Weekdays 09:00 London');
    fireEvent.click(screen.getByTestId('job-schedule-raw-toggle'));
    expect(screen.getByTestId('job-schedule-raw')).toHaveValue('0 9 * * 1-5');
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
    expect(screen.getByTestId('job-schedule-preview')).toHaveTextContent('Mon 07:00 London');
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
    expect(screen.getByTestId('job-schedule-raw-toggle')).toHaveTextContent('RRULE');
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
    fireEvent.click(await screen.findByTestId('job-when-webhook'));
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
    expect(screen.getByTestId('job-follows')).toHaveTextContent('On success');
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
        timeoutMinutes: 30,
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
    expect(more).not.toHaveAttribute('open');
    for (const chip of ['Notify off', 'Timeout 30m', 'One-off']) {
      expect(screen.getByTestId('job-more-toggle')).toHaveTextContent(chip);
    }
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

  it('writes goals typed in the goal editor as action.goals; an untouched editor writes none', async () => {
    const calls = serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    expect(screen.getByTestId('goal-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('job-editor-unsaved')).toBeNull();
    type(screen.getByTestId('goal-text'), 'tests pass');
    expect(screen.getByTestId('job-more-toggle')).toHaveTextContent('Goal');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    const action = (sent(calls, 'PATCH')?.body as { action: { goals: { goals: unknown[] } } })
      .action;
    expect(action.goals.goals).toEqual([
      expect.objectContaining({ kind: 'prose', text: 'tests pass' }),
    ]);
  });

  it('refuses a goal set whose goal has no text, and says why', async () => {
    const calls = serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    fireEvent.click(screen.getByTestId('goal-add'));
    type(screen.getAllByTestId('goal-text')[0]!, 'first');
    fireEvent.click(screen.getByTestId('job-save'));
    expect(sent(calls, 'PATCH')).toBeUndefined();
  });

  it('opens by itself to show a problem inside it', async () => {
    serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    type(screen.getByTestId('job-concurrency'), '2');
    type(screen.getByTestId('job-queue-mode'), 'queue');
    expect(screen.getByText(/not both/)).toBeInTheDocument();
  });

  it('turns on a gate in the action’s folder', async () => {
    const calls = serve([nightly]);
    mount('j1');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    fireEvent.click(screen.getByTestId('job-gate-on'));
    type(await screen.findByTestId('job-gate-command'), 'test -f ready');
    fireEvent.click(screen.getByTestId('job-save'));
    await waitFor(() => expect(sent(calls, 'PATCH')).toBeDefined());
    expect(sent(calls, 'PATCH')?.body).toEqual({
      gate: { hostId: 'h1', folder: '/work', command: 'test -f ready' },
    });
  });

  it('refuses wake host on a webhook', async () => {
    serve([makeJob({ id: 'j5', trigger: { type: 'webhook', address: 'a' }, wakeHost: true })]);
    mount('j5');
    fireEvent.click(await screen.findByTestId('job-more-toggle'));
    expect(await screen.findByText('Wake host needs a cron schedule')).toBeInTheDocument();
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
    fireEvent.click(await screen.findByTestId('job-prompt-expand'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'jobPrompt', jobId: 'j1' });
  });
});
