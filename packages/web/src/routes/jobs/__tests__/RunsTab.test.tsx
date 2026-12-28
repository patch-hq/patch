// The runs tab (spec/14 § Panes and tabs § Opening things): a run's chat opens
// in the group beside the tab, ↑/↓ steps runs, and the card tells running,
// failed, held and script fires apart.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { openRef } from '../../../lib/open.js';
import { groupRefs } from '../../../__tests__/layoutFixtures.js';
import { useChatStore } from '@patch/client';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { RunsTab } from '../runs/RunsTab.js';

const base = {
  id: 'j1',
  name: 'digest',
  enabled: true,
  trigger: { type: 'cron', expression: '0 7 * * 1', timezone: 'Europe/London' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '/home/tom/portfolio', skill: 'culture-week' },
  createdAt: 1,
  updatedAt: 1,
};

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

interface Run {
  ts: number;
  status: string;
  trigger?: string;
  error?: string;
  action?: Record<string, unknown>;
}
const okRun = (i: number, chat = `chat-${i}`): Run => ({
  ts: 1000 - i,
  status: 'ok',
  action: { type: 'spawn', chatId: chat },
});

interface World {
  job: Record<string, unknown>;
  runs: Run[];
  inFlight: Array<{ chatId: string; startedAt: number }>;
  queued: Array<{ fireId: string; queuedAt: number; chatId: string }>;
}
let world: World;
let posted: string[];

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === 'POST') {
        posted.push(u);
        return json({ status: 'sent', fireId: 'f' });
      }
      const limit = Number(/limit=(\d+)/.exec(u)?.[1] ?? 50);
      if (u.includes('/runs')) {
        return json({
          runs: world.runs.slice(0, limit).map((r) => ({ jobId: 'j1', trigger: 'cron', ...r })),
        });
      }
      if (u.includes('/queue')) {
        return json({ concurrency: null, inFlight: world.inFlight, queued: world.queued });
      }
      return json({ jobs: [world.job] });
    }),
  );
}

function renderTab(run?: string): void {
  openRef({ kind: 'jobRuns', jobId: 'j1' });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RunsTab jobId="j1" run={run} />
    </QueryClientProvider>,
  );
}

const groups = groupRefs;
const RUNS = { kind: 'jobRuns', jobId: 'j1' };
const chat = (chatId: string) => ({ kind: 'chat', chatId });
const links = () => Array.from(document.querySelectorAll<HTMLElement>('a.run-line'));

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  posted = [];
  world = {
    job: base,
    runs: ['a', 'b', 'c'].map((c, i) => okRun(i, `chat-${c}`)),
    inFlight: [],
    queued: [],
  };
  stubFetch();
});
afterEach(() => vi.unstubAllGlobals());

describe('runs open in place of the page', () => {
  it('a plain click swaps the group to the run’s chat; a second run swaps again', async () => {
    renderTab();
    await waitFor(() => expect(links()).toHaveLength(3));
    fireEvent.click(links()[0]!);
    expect(groups()).toEqual([[chat('chat-a')]]);
    fireEvent.click(links()[1]!);
    expect(groups()).toEqual([[chat('chat-b')]]);
  });

  it('arrow keys step through runs, focusing each and swapping the chat shown', async () => {
    renderTab();
    await waitFor(() => expect(links()).toHaveLength(3));
    links()[0]!.focus();
    fireEvent.click(links()[0]!);
    fireEvent.keyDown(links()[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(links()[1]);
    expect(groups()).toEqual([[chat('chat-b')]]);
    fireEvent.keyDown(links()[1]!, { key: 'ArrowUp' });
    expect(groups()).toEqual([[chat('chat-a')]]);
    fireEvent.keyDown(links()[0]!, { key: 'ArrowUp' });
    expect(groups()).toEqual([[chat('chat-a')]]);
  });

  it('arrows skip a run with no chat', async () => {
    world.runs = [
      okRun(0, 'chat-a'),
      { ts: 5, status: 'dispatch-error', error: 'host offline' },
      okRun(2, 'chat-c'),
    ];
    renderTab();
    await waitFor(() => expect(links()).toHaveLength(2));
    links()[0]!.focus();
    fireEvent.keyDown(links()[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(links()[1]);
    expect(groups()).toEqual([[chat('chat-c')]]);
  });

  it('middle-click adds a tab to the runs; ⌘-click leaves the layout alone', async () => {
    renderTab();
    await waitFor(() => expect(links()).toHaveLength(3));
    fireEvent.click(links()[0]!, { ctrlKey: true });
    expect(groups()).toEqual([[RUNS]]);
    fireEvent(
      links()[0]!,
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(groups()).toEqual([[RUNS, chat('chat-a')]]);
  });
});

describe('the runs card', () => {
  it('lists the running fire first, and a queued one with no chat link', async () => {
    world.inFlight = [{ chatId: 'chat-live', startedAt: 5 }];
    world.queued = [{ fireId: 'q', queuedAt: 6, chatId: 'chat-wait' }];
    renderTab();
    const live = await screen.findAllByTestId('run-live');
    expect(live).toHaveLength(2);
    expect(live[0]).toHaveTextContent('Running');
    expect(live[0]!.querySelector('a')).toHaveAttribute('href', '/app/chats/chat-live');
    expect(live[1]).toHaveTextContent('Queued');
    expect(live[1]!.querySelector('a')).toBeNull();
    fireEvent.click(live[0]!.querySelector('a')!);
    expect(groups()).toEqual([[chat('chat-live')]]);
    const rows = document.querySelectorAll('.runs-card li');
    expect(rows[0]).toBe(live[0]);
    expect(rows).toHaveLength(2 + 3);
  });

  it('shows a fire in flight once, as running, not again from the log', async () => {
    world.inFlight = [{ chatId: 'chat-a', startedAt: 5 }];
    renderTab();
    await screen.findByTestId('run-live');
    expect(links().filter((a) => a.dataset['chatId'] === 'chat-a')).toHaveLength(1);
  });

  it('hides held fires behind a counted button', async () => {
    world.runs = [
      okRun(0),
      { ts: 5, status: 'gate-held' },
      { ts: 4, status: 'gate-held' },
      { ts: 3, status: 'dispatch-error', error: 'host offline' },
    ];
    renderTab();
    const toggle = await screen.findByTestId('runs-held-toggle');
    expect(toggle).toHaveTextContent('Show 2 skipped');
    expect(document.querySelectorAll('.runs-card li')).toHaveLength(2);
    expect(screen.getByText('host offline')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent('Hide skipped');
    expect(document.querySelectorAll('.runs-card li')).toHaveLength(4);
  });

  it('words a check that turned a fire away as Skipped, with the reason it gave', async () => {
    const reason =
      'Nothing new in the photos folder since the last run, so there is nothing to name. '
        .repeat(3)
        .trim();
    world.runs = [
      { ts: 5, status: 'gate-held', action: { type: 'script', output: reason, exitCode: 1 } },
    ];
    renderTab();
    fireEvent.click(await screen.findByTestId('runs-held-toggle'));
    const line = await screen.findByText(`Skipped: ${reason}`);
    expect(line).toHaveClass('run-wrap');
  });

  it('says "rejected" when the fires were turned away by a filter', async () => {
    world.runs = [okRun(0), { ts: 5, status: 'filter-rejected' }];
    renderTab();
    expect(await screen.findByTestId('runs-held-toggle')).toHaveTextContent('Show 1 rejected');
  });

  it('marks a run by its timestamp and scrolls to it', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderTab('999');
    await waitFor(() => expect(document.querySelector('[data-marked="true"]')).not.toBeNull());
    expect(scroll).toHaveBeenCalled();
    expect(document.querySelectorAll('[data-marked="true"]')).toHaveLength(1);
  });

  it('opens a linked run older than the first page', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    world.runs = Array.from({ length: 60 }, (_, i) => okRun(i));
    renderTab(String(1000 - 50));
    await waitFor(() => expect(document.querySelector('[data-marked="true"]')).not.toBeNull());
  });

  it('opens a linked run that was held, with held fires shown', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    world.runs = [okRun(0), { ts: 5, status: 'gate-held' }];
    renderTab('5');
    await waitFor(() => expect(document.querySelector('[data-marked="true"]')).not.toBeNull());
    expect(screen.getByTestId('runs-held-toggle')).toHaveTextContent('Hide skipped');
  });

  it('names a run by its chat, and says nothing extra when the chat is unknown', async () => {
    useChatStore.setState({ chats: { 'chat-0': { name: 'Culture digest' } } } as never);
    world.runs = [okRun(0), okRun(1)];
    renderTab();
    expect(await screen.findByText('Culture digest')).toBeInTheDocument();
    expect(screen.queryByText('Scheduled')).toBeNull();
  });

  it('shows each outcome as a dot named by its tooltip', async () => {
    world.runs = [
      okRun(0),
      { ts: 5, status: 'gate-error', error: 'gate broke' },
      { ts: 4, status: 'gate-held' },
    ];
    renderTab();
    await screen.findByText('gate broke');
    fireEvent.click(screen.getByTestId('runs-held-toggle'));
    const titles = Array.from(document.querySelectorAll('.runs-card .dot')).map((d) =>
      d.getAttribute('title'),
    );
    expect(titles).toEqual(['Succeeded', 'Check broke', 'Skipped']);
  });

  it('says a check broke, with its whole reason beneath and the exit code beside', async () => {
    world.runs = [
      {
        ts: 9,
        status: 'gate-error',
        error: 'gate exited 1 with no reason',
        action: { type: 'script', output: 'curl: Failed to connect', exitCode: 1 },
      },
    ];
    renderTab();
    expect(await screen.findByText('Check broke')).toBeInTheDocument();
    expect(document.querySelector('.run-error')).toHaveTextContent('gate exited 1 with no reason');
    expect(screen.getByTestId('run-exit')).toHaveTextContent('exit 1');
    expect(screen.queryByTestId('run-verdict')).toBeNull();
  });

  it('says so when a job has never run', async () => {
    world.runs = [];
    renderTab();
    expect(await screen.findByText('No runs')).toBeInTheDocument();
  });
});

describe('a script job', () => {
  const script = (ts: number, output: string, exitCode: number | null): Run => ({
    ts,
    status: 'ok',
    action: { type: 'script', output, exitCode },
  });

  it('shows the verdict line, an exit chip, and the full output on demand', async () => {
    world.runs = [
      script(9, 'checking\nnothing to do', 0),
      script(8, 'boom\nfailed: 3 items', 2),
      script(7, 'hung', null),
    ];
    renderTab();
    const verdicts = await screen.findAllByTestId('run-verdict');
    expect(verdicts.map((v) => v.textContent)).toEqual([
      'nothing to do',
      'failed: 3 items',
      'hung',
    ]);
    expect(screen.getAllByTestId('run-exit').map((c) => c.textContent)).toEqual([
      'exit 2',
      'killed',
    ]);
    // One-line output has nothing more to expand.
    expect(screen.getAllByTestId('run-output-toggle')).toHaveLength(2);
    fireEvent.click(screen.getAllByTestId('run-output-toggle')[0]!);
    expect(screen.getByTestId('run-output')).toHaveTextContent('checking nothing to do');
    expect(links()).toHaveLength(0);
  });

  it('links the chat a gate announced', async () => {
    world.runs = [
      {
        ts: 9,
        status: 'ok',
        action: { type: 'script', output: 'spawned', exitCode: 0, chatId: 'chat-s' },
      },
    ];
    renderTab();
    await waitFor(() => expect(links()).toHaveLength(1));
    expect(links()[0]).toHaveAttribute('href', '/app/chats/chat-s');
  });
});

describe('scale', () => {
  it('pages through a 500-run history to the server ceiling, 25 at a time', async () => {
    world.runs = Array.from({ length: 500 }, (_, i) => okRun(i));
    renderTab();
    await waitFor(() => expect(links()).toHaveLength(25));
    const seen = [25];
    for (;;) {
      const more = screen.queryByTestId('runs-more');
      if (!more) break;
      const before = links().length;
      fireEvent.click(more);
      await waitFor(() => expect(links().length).toBeGreaterThan(before));
      seen.push(links().length);
    }
    expect(seen).toEqual([25, 50, 75, 100, 125, 150, 175, 200]);
  });
});

describe('the header and facts', () => {
  it('names the job and its schedule, next run, skill and folder', async () => {
    world.job = { ...base, nextFireAt: Date.parse('2026-12-14T07:00:00Z') };
    renderTab();
    const facts = await screen.findByTestId('job-facts');
    expect(screen.getByRole('heading', { name: 'digest' })).toBeInTheDocument();
    const labels = within(facts)
      .getAllByRole('term')
      .map((t) => t.textContent);
    expect(labels).toEqual(['Schedule', 'Next run', 'Skill', 'Folder']);
    expect(facts).toHaveTextContent('Mon 07:00');
    expect(facts).toHaveTextContent('14 Dec');
    expect(facts).toHaveTextContent('culture-week');
    expect(facts).toHaveTextContent('portfolio');
  });

  it('leaves Next run out for an event job and calls a script "Script"', async () => {
    world.job = {
      ...base,
      trigger: { type: 'webhook', check: { type: 'none' }, preset: 'todoist' },
      action: { type: 'script', hostId: 'd1', folder: '/x/y', command: 'true' },
    };
    renderTab();
    const facts = await screen.findByTestId('job-facts');
    expect(
      within(facts)
        .getAllByRole('term')
        .map((t) => t.textContent),
    ).toEqual(['Schedule', 'Skill', 'Folder']);
    expect(facts).toHaveTextContent('Script');
  });

  it('turns the job off, runs it now, and opens the editor', async () => {
    renderTab();
    const toggle = await screen.findByTestId('runs-enabled');
    fireEvent.click(toggle);
    await waitFor(() => expect(posted).toContain('/api/jobs/j1/disable'));
    fireEvent.click(screen.getByTestId('runs-run-now'));
    await waitFor(() => expect(posted).toContain('/api/jobs/j1/run'));
    fireEvent.click(screen.getByTestId('runs-edit'));
    expect(groups()[0]).toContainEqual({ kind: 'job', jobId: 'j1' });
  });

  it('the switch label follows the job: Off for a disabled job, On for an enabled one', async () => {
    world.job = { ...base, enabled: false };
    renderTab();
    const toggle = await screen.findByTestId('runs-enabled');
    expect(toggle).not.toBeChecked();
    expect(toggle.closest('label')).toHaveTextContent('Off');
    cleanup();
    world.job = { ...base, enabled: true };
    renderTab();
    const on = await screen.findByTestId('runs-enabled');
    expect(on).toBeChecked();
    expect(on.closest('label')).toHaveTextContent('On');
  });

  it('says so when the job does not exist', async () => {
    world.job = { ...base, id: 'other' };
    renderTab();
    expect(await screen.findByText('Job not found')).toBeInTheDocument();
  });
});
