// Settings → Report a problem (spec/21): describe, tick, preview, then open a
// pre-filled GitHub issue with the chosen logs zipped. Nothing is collected
// until an item is ticked, and nothing leaves until Open on GitHub.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { json, makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';

const INFO = {
  repo: 'example/patch',
  reporter: 'Browser',
  developerLogging: true,
  versions: [
    { label: 'Server', version: '1.1.10', nativeVersion: null },
    { label: 'Android phone', version: '1.1.10', nativeVersion: '1.1.7' },
  ],
  sources: [
    {
      id: 'device:p1',
      kind: 'device',
      label: 'Developer log · Android phone',
      name: 'Pixel 10',
      file: 'android-phone.log',
      current: false,
    },
    {
      id: 'host:h1',
      kind: 'host',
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

function setup(over: { info?: unknown; log?: (body: Record<string, unknown>) => Response } = {}) {
  const posts: Record<string, unknown>[] = [];
  const f = makeFetch({}, (u, init) => {
    if (u.endsWith('/api/problem-report')) return json(over.info ?? INFO);
    if (u.endsWith('/api/problem-report/log')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      posts.push(body);
      return over.log ? over.log(body) : json({ ...LOG, source: body.source });
    }
    return null;
  });
  vi.stubGlobal('fetch', f);
  const opened: string[] = [];
  vi.spyOn(window, 'open').mockImplementation((url) => {
    opened.push(String(url));
    return null;
  });
  return { posts, opened };
}

beforeEach(() => {
  resetSettingsState();
  URL.createObjectURL = vi.fn(() => 'blob:zip');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Settings → Report a problem', () => {
  it('collects nothing until a log is ticked, then previews exactly what is sent', async () => {
    const t = setup();
    renderSettings('/settings/report');
    const tick = await screen.findByTestId('report-tick-host.log');
    expect(t.posts).toEqual([]);
    expect(screen.getByTestId('report-tick-versions')).toBeChecked();
    expect(tick).not.toBeChecked();

    fireEvent.click(tick);
    await waitFor(() =>
      expect(screen.getByTestId('report-item-host.log')).toHaveTextContent('1 line '),
    );
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]).toMatchObject({ source: 'host:h1', hours: 2 });
    expect(String(t.posts[0]!.salt)).toMatch(/^[0-9a-f]{32}$/);

    fireEvent.click(screen.getByTestId('report-preview-host.log'));
    expect(screen.getByTestId('report-preview-text')).toHaveTextContent('turn failed');
    fireEvent.click(screen.getByTestId('report-leave-out'));
    expect(screen.queryByTestId('report-preview')).toBeNull();
    expect(screen.getByTestId('report-tick-host.log')).not.toBeChecked();
  });

  it('previews the versions table with no device names', async () => {
    setup();
    renderSettings('/settings/report');
    fireEvent.click(await screen.findByTestId('report-preview-versions'));
    const text = screen.getByTestId('report-preview-text').textContent ?? '';
    expect(text).toContain('| Android phone | 1.1.10 (app 1.1.7) |');
    expect(text).toContain('Reported from: Browser');
    expect(text).not.toContain('Pixel 10');
  });

  it('a new window re-collects every ticked log', async () => {
    const t = setup();
    renderSettings('/settings/report');
    fireEvent.click(await screen.findByTestId('report-tick-host.log'));
    await waitFor(() => expect(t.posts).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '6 hours' }));
    await waitFor(() => expect(t.posts).toHaveLength(2));
    expect(t.posts[1]).toMatchObject({ source: 'host:h1', hours: 6 });
    expect(t.posts[1]!.salt).toBe(t.posts[0]!.salt);
  });

  it('a log that cannot be collected says why and is left out', async () => {
    setup({
      log: () => json({ error: 'device_timeout', message: 'Android phone did not upload' }, 504),
    });
    renderSettings('/settings/report');
    fireEvent.click(await screen.findByTestId('report-tick-android-phone.log'));
    await waitFor(() =>
      expect(screen.getByTestId('report-item-android-phone.log')).toHaveTextContent(
        'did not upload',
      ),
    );
    expect(screen.getByTestId('report-tick-android-phone.log')).not.toBeChecked();
  });

  it('opens a pre-filled issue on the server’s repo, downloads the zip, then says to drag it in', async () => {
    const t = setup();
    renderSettings('/settings/report');
    expect(await screen.findByTestId('report-open')).toBeDisabled();
    fireEvent.change(screen.getByTestId('report-title'), { target: { value: 'Call drops' } });
    fireEvent.change(screen.getByTestId('report-description'), {
      target: { value: 'After a minute.' },
    });
    fireEvent.click(screen.getByTestId('report-tick-host.log'));
    await waitFor(() => expect(screen.getByTestId('report-open')).toBeEnabled());
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByTestId('report-open'));

    await screen.findByTestId('report-opened');
    expect(click).toHaveBeenCalled();
    expect(t.opened).toHaveLength(1);
    const url = new URL(t.opened[0]!);
    expect(url.origin + url.pathname).toBe('https://github.com/example/patch/issues/new');
    expect(url.searchParams.get('title')).toBe('Call drops');
    const body = url.searchParams.get('body') ?? '';
    expect(body).toMatch(/^After a minute\./);
    expect(body).toContain('### Versions');
    expect(body).toMatch(
      /### Logs\n\npatch-report-\d{4}-\d{2}-\d{2}\.zip, the last 2 hours, scrubbed: host\.log/,
    );
    expect(screen.getByTestId('report-opened')).toHaveTextContent('Drag patch-report-');

    fireEvent.click(screen.getByTestId('report-done'));
    expect(screen.getByTestId('report-title')).toHaveValue('');
  });

  it('while developer logging is off, device logs are disabled and the command is given', async () => {
    setup({
      info: {
        ...INFO,
        developerLogging: false,
        sources: INFO.sources.map((s) =>
          s.kind === 'device' ? { ...s, unavailable: 'Developer logging is off' } : s,
        ),
      },
    });
    renderSettings('/settings/report');
    expect(await screen.findByTestId('report-logging-off')).toHaveTextContent(
      'patch settings set developer-logging on',
    );
    expect(screen.getByTestId('report-tick-android-phone.log')).toBeDisabled();
    expect(screen.getByTestId('report-tick-host.log')).toBeEnabled();
  });
});
