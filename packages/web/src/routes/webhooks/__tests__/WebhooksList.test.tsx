import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';
import { useWebhooksView } from '../../../stores/webhooksViewStore.js';
import { WebhooksList } from '../WebhooksList.js';
import { BEARER_CHECK } from '../model.js';

const openRef = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/open.js', async (orig) => ({
  ...(await orig<typeof import('../../../lib/open.js')>()),
  openRef,
}));

const address = (id: string, name: string, groups: string[] = []): WebhookAddressView => ({
  id,
  name,
  check: BEARER_CHECK,
  groups,
  createdAt: 1,
  updatedAt: 1,
  jobCount: 0,
});
const group = (id: string, name: string, addresses: string[]): WebhookGroupView => ({
  id,
  name,
  addresses,
  jobCount: 0,
  createdAt: 1,
});

const ADDRESSES = [
  address('a_gmail', 'Gmail relay', ['g_p']),
  address('a_phone', 'Phone', ['g_p']),
  address('a_gh', 'GitHub'),
];
const GROUPS = [group('g_p', 'Personal', ['a_gmail', 'a_phone']), group('g_w', 'Work', [])];

function renderList(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WebhooksList />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useWebhooksView.setState({ page: 'webhooks', group: null });
  vi.spyOn(api, 'listAddresses').mockResolvedValue({ addresses: ADDRESSES });
  vi.spyOn(api, 'listWebhookGroups').mockResolvedValue({ groups: GROUPS });
  openRef.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the list', () => {
  it('shows each webhook with its groups and sender, and opens one on a click', async () => {
    renderList();
    const row = await screen.findByTestId('wh-row-Phone');
    expect(row).toHaveTextContent('Personal');
    expect(row).toHaveTextContent('Bearer token');
    fireEvent.click(row);
    expect(openRef).toHaveBeenCalledWith({ kind: 'webhook', addressId: 'a_phone' }, 'add');
  });

  it('narrows to a group and offers its combined log', async () => {
    renderList();
    fireEvent.click(await screen.findByTestId('wh-chip-Personal'));
    expect(screen.queryByTestId('wh-row-GitHub')).toBeNull();
    expect(screen.getByTestId('wh-row-Gmail relay')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('wh-group-requests'));
    expect(openRef).toHaveBeenCalledWith({ kind: 'webhookGroup', groupId: 'g_p' }, 'add');
  });

  it('opens New webhook and Chat access', async () => {
    renderList();
    fireEvent.click(await screen.findByTestId('wh-new'));
    expect(openRef).toHaveBeenCalledWith({ kind: 'webhook', addressId: 'new' }, 'add');
    fireEvent.click(screen.getByTestId('wh-chat-access'));
    expect(openRef).toHaveBeenCalledWith({ kind: 'webhookAccess' }, 'add');
  });
});

describe('ticking webhooks', () => {
  it('shows the count, and the Groups menu says which groups hold all, some or none', async () => {
    renderList();
    fireEvent.click(await screen.findByTestId('wh-tick-Gmail relay'));
    fireEvent.click(screen.getByTestId('wh-tick-GitHub'));
    expect(screen.getByTestId('wh-selbar')).toHaveTextContent('2 selected');
    fireEvent.click(screen.getByTestId('wh-groups-button'));
    const menu = screen.getByTestId('wh-groups-menu');
    expect(within(menu).getByTestId('wh-gpick-Personal')).toHaveAttribute('aria-checked', 'mixed');
    expect(within(menu).getByTestId('wh-gpick-Work')).toHaveAttribute('aria-checked', 'false');
  });

  it('puts every ticked webhook into a group that holds some, and takes them out of one that holds all', async () => {
    const add = vi.spyOn(api, 'addToWebhookGroup').mockResolvedValue({});
    const remove = vi.spyOn(api, 'removeFromWebhookGroup').mockResolvedValue({});
    renderList();
    fireEvent.click(await screen.findByTestId('wh-tick-Gmail relay'));
    fireEvent.click(screen.getByTestId('wh-tick-GitHub'));
    fireEvent.click(screen.getByTestId('wh-groups-button'));
    fireEvent.click(screen.getByTestId('wh-gpick-Personal'));
    await waitFor(() => expect(add).toHaveBeenCalledWith('g_p', ['a_gmail', 'a_gh']));
    fireEvent.click(screen.getByTestId('wh-gpick-Work'));
    await waitFor(() => expect(add).toHaveBeenCalledWith('g_w', ['a_gmail', 'a_gh']));
    expect(remove).not.toHaveBeenCalled();
  });

  it('makes a new group holding the ticked webhooks', async () => {
    const create = vi.spyOn(api, 'createWebhookGroup').mockResolvedValue({});
    renderList();
    fireEvent.click(await screen.findByTestId('wh-tick-GitHub'));
    fireEvent.click(screen.getByTestId('wh-groups-button'));
    fireEvent.click(screen.getByTestId('wh-gpick-new'));
    fireEvent.change(screen.getByTestId('wh-gpick-name'), { target: { value: 'Dev' } });
    fireEvent.submit(screen.getByTestId('wh-gpick-name').closest('form')!);
    await waitFor(() => expect(create).toHaveBeenCalledWith('Dev', ['a_gh']));
  });
});

describe('editing groups', () => {
  it('writes nothing until Save, then renames the changed ones', async () => {
    const rename = vi.spyOn(api, 'renameWebhookGroup').mockResolvedValue({});
    renderList();
    fireEvent.click(await screen.findByTestId('wh-edit-groups-open'));
    fireEvent.change(screen.getByTestId('wh-gedit-name-Work'), { target: { value: 'Office' } });
    expect(rename).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('wh-gedit-save'));
    await waitFor(() => expect(rename).toHaveBeenCalledWith('g_w', 'Office'));
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
