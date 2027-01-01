// Settings → Memories (design/settings-redesign): the Memory switch; the
// account's memories read from the server a page at a time — searchable,
// filtered by type and project, grouped by project — and one memory's page:
// its text saved or deleted through the server, read again when it says
// memories changed (spec/02 § Memories).

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import {
  ACCOUNT_MEMORY_SCOPE,
  DEFAULT_SHARED_SETTINGS,
  type MemoryDetail as MemoryText,
  type MemorySummary,
} from '@patch/wire';
import { MemoryDetail } from '../src/components/settings/MemoriesSection';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  byLabel,
  textOf,
  actAsync,
} from './testUtils/render';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { resetHosts, seedSettings } from './testUtils/settingsFixtures';
import { usePresenceStore } from '@patch/client';
import { useMemoriesStore } from '../src/stores/memoriesStore';
import { api } from '../src/api/rest';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

mockClientApi({
  setPreferences: vi.fn(async (patch: Record<string, unknown>) => ({
    preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
  })),
  memories: vi.fn(),
  memory: vi.fn(),
  editMemory: vi.fn(),
  deleteMemory: vi.fn(),
});

const PORTFOLIO = 'github.com/tom/portfolio';
const PATCH = 'github.com/tom/patch';
const summary = (p: Partial<MemorySummary> & { id: string }): MemorySummary => ({
  scope: PORTFOLIO,
  file: `${p.id}.md`,
  name: '',
  description: '',
  memoryType: 'user',
  updatedAt: new Date(new Date().getFullYear(), 8, 13).getTime(),
  ...p,
});
const nav = summary({
  id: 'nav',
  name: 'Android nav bar',
  description: 'never hide the system bar',
  memoryType: 'feedback',
});
const phone = summary({ id: 'phone', name: 'Tom’s phone', description: 'Android, ntfy for links' });
const deploy = summary({
  id: 'deploy',
  name: 'Deploy order',
  scope: PATCH,
  memoryType: 'project',
});

const everything = [nav, phone, deploy];
function serve(all: MemorySummary[] = everything): void {
  vi.mocked(api.memories).mockImplementation(async (q) => {
    const match = all.filter(
      (m) =>
        (q.scope === undefined || m.scope === q.scope) &&
        (q.type === undefined || m.memoryType === q.type) &&
        (q.q === undefined || q.q === '' || `${m.name} ${m.description}`.includes(q.q)),
    );
    const scopes = [...new Set(all.map((m) => m.scope))].map((scope) => ({
      scope,
      count: all.filter((m) => m.scope === scope).length,
    }));
    return {
      entries: match.slice(q.offset ?? 0, (q.offset ?? 0) + 2),
      total: match.length,
      scopes,
    };
  });
}

let mounted: ReactTestRenderer[] = [];
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await actAsync(() => {
    r = renderRN(el);
  });
  mounted.push(r);
  return r;
}

beforeEach(() => {
  __clearLastAlert();
  __resetRouterMock();
  resetHosts();
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, harnessMemoryEnabled: true } });
  for (const f of [api.memories, api.memory, api.editMemory, api.deleteMemory]) {
    vi.mocked(f).mockReset();
  }
  serve();
});
afterEach(() => {
  for (const r of mounted) r.unmount();
  mounted = [];
});

function pressAlert(text: string): void {
  __getLastAlert()!
    .buttons!.find((b) => b.text === text)!
    .onPress?.();
}

const shown = (r: ReactTestRenderer): string[] =>
  findAllHost(r.root, (i) => /^memory-[a-z]+$/.test(String(i.props.testID))).map((i) =>
    String(i.props.accessibilityLabel),
  );

describe('Memories page', () => {
  it('the Memory switch writes the shared harnessMemoryEnabled (spec/01 § Settings)', async () => {
    const r = await render(<SettingsPageView pageId="memories" />);
    const toggle = findHost(r.root, byTestId('harness-memory-enabled'));
    expect(toggle.props.value).toBe(true);
    await actAsync(() => toggle.props.onValueChange(false));
    expect(api.setPreferences).toHaveBeenCalledWith({ harnessMemoryEnabled: false });
  });

  it('groups a page by project with counts, and shows the rest on request', async () => {
    const r = await render(<SettingsPageView pageId="memories" />);
    expect(shown(r)).toEqual(['Android nav bar', 'Tom’s phone']);
    expect(textOf(findHost(r.root, byTestId(`memories-group-${PORTFOLIO}-count`)))).toBe('2');
    expect(textOf(findHost(r.root, byTestId('memories-more')))).toBe('Show more (1 left)');
    await actAsync(() => findHost(r.root, byTestId('memories-more')).props.onPress());
    expect(shown(r)).toEqual(['Android nav bar', 'Tom’s phone', 'Deploy order']);
    expect(queryHost(r.root, byTestId('memories-more'))).toBeNull();
  });

  it('search and the type chips ask the server, and say when nothing matches', async () => {
    const r = await render(<SettingsPageView pageId="memories" />);
    await actAsync(() => findHost(r.root, byTestId('memories-type-feedback')).props.onPress());
    expect(shown(r)).toEqual(['Android nav bar']);
    await actAsync(() => findHost(r.root, byTestId('memories-search')).props.onChangeText('zz'));
    expect(textOf(findHost(r.root, byTestId('memories-empty')))).toBe('No matches');
  });

  it('a project chip narrows to that project', async () => {
    const r = await render(<SettingsPageView pageId="memories" />);
    await actAsync(() => findHost(r.root, byTestId(`memories-project-${PATCH}`)).props.onPress());
    expect(shown(r)).toEqual(['Deploy order']);
  });

  it('reads again when the server says memories changed', async () => {
    const r = await render(<SettingsPageView pageId="memories" />);
    expect(shown(r)).toHaveLength(2);
    serve([deploy]);
    await actAsync(() => useMemoriesStore.getState().changed());
    expect(shown(r)).toEqual(['Deploy order']);
  });

  it('says there are none, and says when the read fails', async () => {
    serve([]);
    let r = await render(<SettingsPageView pageId="memories" />);
    expect(textOf(findHost(r.root, byTestId('memories-empty')))).toBe('No memories yet');
    vi.mocked(api.memories).mockRejectedValue(new Error('offline'));
    r = await render(<SettingsPageView pageId="memories" />);
    expect(textOf(findHost(r.root, byTestId('memories-error')))).toContain('offline');
  });

  it('a refused first read has Retry that asks again', async () => {
    vi.mocked(api.memories).mockRejectedValue(new Error('offline'));
    const r = await render(<SettingsPageView pageId="memories" />);
    expect(textOf(findHost(r.root, byTestId('memories-error')))).toContain('offline');
    serve([deploy]);
    await actAsync(() => findHost(r.root, byLabel('Retry')).props.onPress());
    expect(shown(r)).toEqual(['Deploy order']);
    expect(queryHost(r.root, byTestId('memories-error'))).toBeNull();
  });

  it('waits for the link, with no Retry, while nothing has been read', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    vi.mocked(api.memories).mockReturnValue(new Promise(() => {}));
    const r = await render(<SettingsPageView pageId="memories" />);
    expect(textOf(findHost(r.root, byTestId('memories-error')))).toBe(
      "Opens when you're back online",
    );
    expect(queryHost(r.root, byLabel('Retry'))).toBeNull();
    usePresenceStore.setState({ connection: 'connected' });
  });

  it('tapping a memory opens it by id', async () => {
    const r = await render(<SettingsPageView pageId="memories" />);
    findHost(r.root, byTestId('memory-nav')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/memory',
      params: { id: 'nav' },
    });
  });
});

describe('a memory’s page', () => {
  const detail: MemoryText = { ...nav, body: 'Leave the system navigation bar alone.' };
  beforeEach(() => {
    vi.mocked(api.memory).mockResolvedValue(detail);
    vi.mocked(api.editMemory).mockResolvedValue({ ok: true });
    vi.mocked(api.deleteMemory).mockResolvedValue({ ok: true });
  });

  it('shows type · project · date and the text to edit', async () => {
    const r = await render(<MemoryDetail id="nav" />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Android nav bar');
    expect(textOf(findHost(r.root, byTestId('memory-meta')))).toBe('feedback · portfolio · 13 Sep');
    expect(findHost(r.root, byTestId('memory-body')).props.value).toBe(detail.body);
    expect(findHost(r.root, byTestId('memory-save')).props.disabled).toBe(true);
  });

  it('Save sends the new text to the server and stays', async () => {
    const r = await render(<MemoryDetail id="nav" />);
    await actAsync(() => findHost(r.root, byTestId('memory-body')).props.onChangeText('New.'));
    await actAsync(() => findHost(r.root, byTestId('memory-save')).props.onPress());
    expect(api.editMemory).toHaveBeenCalledWith('nav', 'New.');
    expect(routerMock.back).not.toHaveBeenCalled();
    expect(queryHost(r.root, byTestId('memory-error'))).toBeNull();
  });

  it('a refusal is shown in the server’s own words', async () => {
    vi.mocked(api.editMemory).mockRejectedValue(
      Object.assign(new Error('409'), { body: { message: 'memory is read-only' } }),
    );
    const r = await render(<MemoryDetail id="nav" />);
    await actAsync(() => findHost(r.root, byTestId('memory-body')).props.onChangeText('New.'));
    await actAsync(() => findHost(r.root, byTestId('memory-save')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('memory-error')))).toBe('memory is read-only');
  });

  it('Delete asks first, then goes back once the server has removed it', async () => {
    const r = await render(<MemoryDetail id="nav" />);
    await actAsync(() => findHost(r.root, byTestId('memory-delete')).props.onPress());
    expect(__getLastAlert()?.title).toBe('Delete Android nav bar?');
    expect(__getLastAlert()?.message).toContain('every host');
    pressAlert('Cancel');
    expect(api.deleteMemory).not.toHaveBeenCalled();
    await actAsync(() => findHost(r.root, byTestId('memory-delete')).props.onPress());
    await actAsync(() => pressAlert('Delete'));
    expect(api.deleteMemory).toHaveBeenCalledWith('nav');
    expect(routerMock.back).toHaveBeenCalledTimes(1);
  });

  it('keeps what is being typed when the memory is read again, else takes the new text', async () => {
    const r = await render(<MemoryDetail id="nav" />);
    vi.mocked(api.memory).mockResolvedValue({ ...detail, body: 'Elsewhere.' });
    await actAsync(() => useMemoriesStore.getState().changed());
    expect(findHost(r.root, byTestId('memory-body')).props.value).toBe('Elsewhere.');
    await actAsync(() => findHost(r.root, byTestId('memory-body')).props.onChangeText('Mine.'));
    vi.mocked(api.memory).mockResolvedValue({ ...detail, body: 'Again.' });
    await actAsync(() => useMemoriesStore.getState().changed());
    expect(findHost(r.root, byTestId('memory-body')).props.value).toBe('Mine.');
  });

  it('a memory the server no longer holds says so', async () => {
    vi.mocked(api.memory).mockRejectedValue(new Error('no such memory'));
    const r = await render(<MemoryDetail id="gone" />);
    expect(textOf(findHost(r.root, byTestId('memory-gone')))).toBe('no such memory');
  });

  it('labels the account’s own memories About you', async () => {
    vi.mocked(api.memory).mockResolvedValue({ ...detail, scope: ACCOUNT_MEMORY_SCOPE });
    const r = await render(<MemoryDetail id="nav" />);
    expect(textOf(findHost(r.root, byTestId('memory-meta')))).toContain('About you');
  });
});
