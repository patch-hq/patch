// Settings → Connected apps (spec/01 § App items): the list, and a key shown once.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { json, makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';

beforeEach(() => resetSettingsState());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('connects an app and shows its key', async () => {
  const app = {
    id: 'a1',
    name: 'To do',
    sendsAsUser: true,
    startsChats: true,
    createdAt: 1,
    items: 0,
  };
  const apps: object[] = [];
  let body: unknown;
  vi.stubGlobal(
    'fetch',
    makeFetch({}, (url, init) => {
      if (!url.endsWith('/api/apps')) return null;
      if (init?.method !== 'POST') return json({ apps });
      body = JSON.parse(init.body as string);
      apps.push(app);
      return json({ app, key: 'patchapp_abc' });
    }),
  );
  renderSettings('/settings/apps');
  await waitFor(() => expect(screen.getByTestId('apps-empty')).toBeTruthy());
  fireEvent.click(screen.getByTestId('app-add'));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'To do' } });
  fireEvent.click(screen.getByTestId('app-sends-as-user'));
  fireEvent.click(screen.getByTestId('app-starts-chats'));
  fireEvent.submit(screen.getByTestId('app-form'));
  await waitFor(() => expect(screen.getByLabelText('Key for To do')).toHaveValue('patchapp_abc'));
  expect(body).toEqual({ name: 'To do', sendsAsUser: true, startsChats: true });
  await waitFor(() =>
    expect(screen.getByTestId('app-a1')).toHaveTextContent(
      '0 items · Never used · Sends messages as you · Starts chats',
    ),
  );
});
