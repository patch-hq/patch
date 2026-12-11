// Settings → Bug reports: the automatic-filing switch and the Report a bug button and its preview.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';

const STATUS = {
  enabled: false,
  repo: 'o/r',
  tokenConfigured: true,
  pending: 0,
  filed: 2,
  issues: [
    {
      number: 12,
      url: 'https://github.com/o/r/issues/12',
      title: 'TypeError in chat list',
      count: 3,
      at: 1,
    },
    { number: 9, url: 'https://github.com/o/r/issues/9', title: null, count: 1, at: null },
  ],
  lastError: null,
};

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function fetchWith(extra: (u: string, init?: RequestInit) => Response | undefined) {
  return makeFetch({}, (u, init) => {
    if (u.includes('/api/issue-')) return extra(u, init) ?? null;
    return null;
  });
}

beforeEach(() => resetSettingsState());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Settings → Bug reports', () => {
  it('shows reports GitHub has not taken yet', async () => {
    vi.stubGlobal(
      'fetch',
      fetchWith(() => respond({ ...STATUS, enabled: true, pending: 2 })),
    );
    renderSettings('/settings/bugs');
    await waitFor(() =>
      expect(screen.getByTestId('issue-reporting-pending-value')).toHaveTextContent('2'),
    );
  });

  it('shows the latest 10 filed issues and folds the rest under Older', async () => {
    const issues = Array.from({ length: 15 }, (_, i) => ({
      number: 100 - i,
      url: `https://github.com/o/r/issues/${100 - i}`,
      title: `Issue ${100 - i}`,
      count: 1,
      at: 1000 - i,
    }));
    vi.stubGlobal(
      'fetch',
      fetchWith(() => respond({ ...STATUS, filed: 15, issues })),
    );
    renderSettings('/settings/bugs');
    expect(await screen.findByTestId('issue-reporting-issue-100')).toBeInTheDocument();
    expect(screen.getByTestId('issue-reporting-issue-91')).toBeInTheDocument();
    expect(screen.queryByTestId('issue-reporting-issue-90')).toBeNull();
    expect(screen.getByTestId('issue-reporting-older-summary')).toHaveTextContent('5');
    fireEvent.click(screen.getByTestId('issue-reporting-older-toggle'));
    expect(await screen.findByTestId('issue-reporting-issue-86')).toBeInTheDocument();
  });

  it('shows automatic filing off by default and turns it on', async () => {
    let enabled = false;
    const f = fetchWith((u, init) => {
      if (init?.method === 'PUT') {
        enabled = (JSON.parse(String(init.body)) as { enabled: boolean }).enabled;
      }
      return respond({ ...STATUS, enabled });
    });
    vi.stubGlobal('fetch', f);
    renderSettings('/settings/bugs');
    const toggle = (await screen.findByTestId('issue-reporting-toggle')) as HTMLInputElement;
    await waitFor(() =>
      expect(screen.getByTestId('issue-reporting-issue-12')).toHaveTextContent(
        'TypeError in chat list',
      ),
    );
    expect(screen.getByTestId('issue-reporting-issue-12')).toHaveTextContent('seen 3 times');
    expect(screen.getByTestId('issue-reporting-issue-9')).toHaveTextContent('#9');
    expect(screen.queryByTestId('issue-reporting-pending')).toBeNull();
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect((screen.getByTestId('issue-reporting-toggle') as HTMLInputElement).checked).toBe(true),
    );
    expect(enabled).toBe(true);
  });

  it('says so when it is on but the server has no token', async () => {
    vi.stubGlobal(
      'fetch',
      fetchWith(() => respond({ ...STATUS, enabled: true, tokenConfigured: false })),
    );
    renderSettings('/settings/bugs');
    expect(await screen.findByTestId('issue-reporting-no-token')).toBeInTheDocument();
  });

  it('previews the full payload, lets it be edited, and files only what is confirmed', async () => {
    let sent: Record<string, unknown> | null = null;
    vi.stubGlobal(
      'fetch',
      fetchWith((u, init) => {
        if (u.endsWith('/api/issue-reports')) {
          sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return respond({ ok: true, url: 'https://github.com/o/r/issues/5' });
        }
        return respond(STATUS);
      }),
    );
    renderSettings('/settings/bugs');
    expect(screen.queryByTestId('bug-form')).toBeNull();
    fireEvent.click(await screen.findByTestId('bug-open'));
    expect(screen.getByTestId('bug-form')).toBeInTheDocument();
    expect(screen.getByTestId('bug-surface')).toHaveValue('web');
    expect(screen.getByTestId('bug-send')).toBeDisabled();
    expect(sent).toBeNull();
    fireEvent.change(screen.getByTestId('bug-title'), { target: { value: 'Send is dead' } });
    fireEvent.change(screen.getByTestId('bug-description'), {
      target: { value: 'nothing happens' },
    });
    fireEvent.change(screen.getByTestId('bug-platform'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('bug-send'));
    expect(await screen.findByTestId('bug-filed')).toHaveTextContent('issues/5');
    expect(screen.queryByTestId('bug-form')).toBeNull();
    expect(sent).toMatchObject({
      title: 'Send is dead',
      surface: 'web',
      description: 'nothing happens',
      platform: '',
    });
  });

  it('cancelling the preview sends nothing', async () => {
    const f = fetchWith(() => respond(STATUS));
    vi.stubGlobal('fetch', f);
    renderSettings('/settings/bugs');
    fireEvent.click(await screen.findByTestId('bug-open'));
    fireEvent.click(screen.getByTestId('bug-cancel'));
    expect(screen.queryByTestId('bug-form')).toBeNull();
    expect(
      f.mock.calls.some(
        ([u, i]) => String(u).endsWith('/api/issue-reports') && i?.method === 'POST',
      ),
    ).toBe(false);
  });

  it('shows the reason when filing fails', async () => {
    vi.stubGlobal(
      'fetch',
      fetchWith((u) =>
        u.endsWith('/api/issue-reports') ? respond({ error: 'GitHub 403' }, 502) : respond(STATUS),
      ),
    );
    renderSettings('/settings/bugs');
    fireEvent.click(await screen.findByTestId('bug-open'));
    fireEvent.change(screen.getByTestId('bug-title'), { target: { value: 'x' } });
    fireEvent.click(screen.getByTestId('bug-send'));
    expect(await screen.findByTestId('bug-error')).toHaveTextContent('GitHub 403');
  });
});
