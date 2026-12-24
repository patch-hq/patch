// The Artifacts screens on the phone (spec/14 § Artifacts — The library).

import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDeviceCopies, outbox, useChatStore, usePresenceStore } from '@patch/client';
import ArtifactsScreen from '../app/artifacts/index';
import TemplateScreen from '../app/artifacts/[templateId]';
import { __resetArtifactViewer } from '../src/components/ArtifactViewer';
import { useArtifactViewerStore } from '../src/stores/artifactViewerStore';
import { __clearAllMmkv } from './stubs/mmkv';
import { __clearLastAlert, __getLastAlert } from './stubs/react-native';
import { __resetRouterMock, __setLocalSearchParams, routerMock } from './stubs/expo-router';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import {
  actAsync,
  byTestId,
  findHost,
  flush,
  hasText,
  queryHost,
  renderRN,
} from './testUtils/render';

const art = (id: string, title: string) => ({
  chatId: 'c1',
  chatName: 'Kitchen',
  artifactId: id,
  title,
  path: 'a.html',
  updatedAt: Date.now() - 600_000,
  url: `/api/chats/c1/artifact/${id}`,
  thumbUrl: `/api/chats/c1/artifact/${id}/thumb?r=1`,
});
const meal = {
  templateId: 't1',
  name: 'Meal',
  chatId: 'c1',
  hostId: 'h1',
  folder: '/work/kitchen',
  createdAt: 1,
  updatedAt: 1,
  used: 2,
  url: '/api/chats/_templates/artifact/t1',
  thumbUrl: '/api/chats/_templates/artifact/t1/thumb?r=1',
};
const lib = {
  listArtifacts: vi.fn(),
  listArtifactTemplates: vi.fn(),
  saveArtifactTemplate: vi.fn(),
  deleteArtifactTemplate: vi.fn(),
  archiveChatArtifacts: vi.fn(),
};

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const settle = async (): Promise<void> => {
  await actAsync(() => new Promise((r) => setTimeout(r, 5)));
  await flush();
};
const mount = async (el: React.ReactElement): Promise<R> => {
  const r = renderRN(el);
  mounted.push(r);
  await settle();
  return r;
};
const get = (r: R, id: string) => findHost(r.root, byTestId(id));
const press = async (r: R, id: string): Promise<void> => {
  await actAsync(() => get(r, id).props['onPress']());
  await settle();
};
const choose = async (r: R, row: string, item: string): Promise<void> => {
  await press(r, `${row}-more`);
  await press(r, item);
};

beforeEach(() => {
  __clearAllMmkv();
  __resetRouterMock();
  __clearLastAlert();
  __resetArtifactViewer();
  __setLocalSearchParams({ templateId: 't1' });
  useChatStore.getState()._reset();
  usePresenceStore.setState({ connection: 'connected' } as never);
  clearDeviceCopies();
  resetOutbox();
  mockClientApi(lib);
  lib.listArtifacts
    .mockReset()
    .mockResolvedValue({ total: 2, artifacts: [art('a1', 'Sunday roast'), art('a2', 'Lisbon')] });
  lib.listArtifactTemplates.mockReset().mockResolvedValue({ templates: [meal] });
  lib.saveArtifactTemplate.mockReset().mockResolvedValue({ templateId: 't2', name: 'Lisbon' });
  lib.deleteArtifactTemplate.mockReset().mockResolvedValue({ ok: true });
  lib.archiveChatArtifacts.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

describe('Artifacts', () => {
  it('lists every artifact with its chat, and a row opens it', async () => {
    const r = await mount(<ArtifactsScreen />);
    expect(hasText(get(r, 'artifact-row-a1'), 'Sunday roast')).toBe(true);
    expect(hasText(get(r, 'artifact-row-a1'), 'Kitchen')).toBe(true);
    await press(r, 'artifact-row-a1');
    expect(useArtifactViewerStore.getState().artifact).toMatchObject({
      title: 'Sunday roast',
      key: { chatId: 'c1', artifactId: 'a1' },
    });
  });

  it('archives from the menu and opens the chat', async () => {
    const r = await mount(<ArtifactsScreen />);
    lib.listArtifacts.mockResolvedValue({ total: 1, artifacts: [art('a2', 'Lisbon')] });
    await choose(r, 'artifact-row-a1', 'artifact-archive');
    expect(lib.archiveChatArtifacts).toHaveBeenCalledWith('c1', ['a1']);
    expect(queryHost(r.root, byTestId('artifact-row-a1'))).toBeNull();
    await choose(r, 'artifact-row-a2', 'artifact-open-chat');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
  });

  it('keeps one as a template and shows the templates', async () => {
    const r = await mount(<ArtifactsScreen />);
    await choose(r, 'artifact-row-a2', 'artifact-save-template');
    expect(lib.saveArtifactTemplate).toHaveBeenCalledWith('c1', 'a2');
    expect(hasText(get(r, 'template-row-t1'), '2 artifacts')).toBe(true);
    await press(r, 'template-row-t1');
    expect(routerMock.push).toHaveBeenCalledWith('/artifacts/t1');
  });

  it('says why the list was refused', async () => {
    lib.listArtifacts.mockRejectedValue(new Error('refused'));
    const r = await mount(<ArtifactsScreen />);
    expect(hasText(get(r, 'artifacts-error'), 'refused')).toBe(true);
  });
});

describe('A template', () => {
  it('opens in a new chat that is told which template it is', async () => {
    const r = await mount(<TemplateScreen />);
    expect(hasText(get(r, 'template-made'), 'Sunday roast')).toBe(true);
    await press(r, 'template-chat');
    const change = outbox.list().find((e) => e.kind === 'change' && e.name === 'chat.spawn');
    expect(change).toMatchObject({
      body: { hostId: 'h1', folder: '/work/kitchen', name: 'Meal template' },
    });
    expect((change as { body: { prompt: string } }).body.prompt).toContain('templateId t1');
  });

  it('asks before deleting', async () => {
    const r = await mount(<TemplateScreen />);
    await press(r, 'template-delete');
    const alert = __getLastAlert()!;
    expect(alert).toMatchObject({
      title: 'Delete Meal?',
      message: 'The 2 artifacts made from it stay.',
    });
    expect(lib.deleteArtifactTemplate).not.toHaveBeenCalled();
    await actAsync(() => alert.buttons![1]!.onPress!());
    await settle();
    expect(lib.deleteArtifactTemplate).toHaveBeenCalledWith('t1');
  });
});
