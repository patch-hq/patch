// The compact message box under an open artifact: type, Send, and the turn goes
// to the chat the artifact belongs to — nothing else on offer.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { galleryOf, type Preview } from '@patch/client';
import { PreviewViewer } from '../src/components/preview/PreviewViewer';
import { actAsync, actSync, byTestId, findHost, renderRN } from './testUtils/render';
import { __clearAllMmkv } from './stubs/mmkv';
import { __setCurrentRoute } from './stubs/expo-router';
import { __emitKeyboardEvent } from './stubs/react-native';
import {
  ArtifactViewerHost,
  __resetArtifactViewer,
  openArtifactViewer,
} from '../src/components/ArtifactViewer';

const sendMessage = vi.fn();
vi.mock('../src/lib/outbox', () => ({ sendMessage: (...a: unknown[]) => sendMessage(...a) }));

beforeEach(() => {
  __clearAllMmkv();
  __resetArtifactViewer();
  __setCurrentRoute('chats/[chatId]', { chatId: 'c9' });
  sendMessage.mockReset();
});

describe('QuickMessageBox in the artifact viewer', () => {
  it('sends the typed text to the viewer chat and clears the box', async () => {
    const r = renderRN(<ArtifactViewerHost />);
    await actAsync(() => openArtifactViewer('http://h/api/chats/c9/artifact/a', 'Page'));
    const input = findHost(r.root, byTestId('quick-message-input'));
    await actAsync(() => input.props.onChangeText('  hello  '));
    await actAsync(() => findHost(r.root, byTestId('quick-message-send')).props.onPress());
    expect(sendMessage).toHaveBeenCalledWith('c9', 'hello', []);
    expect(findHost(r.root, byTestId('quick-message-input')).props.value).toBe('');
  });

  it('cannot send an empty box', async () => {
    const r = renderRN(<ArtifactViewerHost />);
    await actAsync(() => openArtifactViewer('http://h/api/chats/c9/artifact/a', 'Page'));
    const send = findHost(r.root, byTestId('quick-message-send'));
    expect(send.props.onPress).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  const pageUrl = 'http://h/api/chats/c9/artifact/a';
  const page: Preview = { kind: 'page', url: pageUrl, name: 'Page', file: null };
  it.each([
    ['artifact-viewer-frame', <ArtifactViewerHost />],
    ['preview-frame', <PreviewViewer chatId="c9" gallery={galleryOf(page, () => {})} />],
  ])('in %s sits above the navigation bar, and the open keyboard', async (frame, viewer) => {
    const was = Platform.OS;
    Platform.OS = 'android';
    try {
      const r = renderRN(viewer);
      await actAsync(() => openArtifactViewer(pageUrl, 'Page'));
      findHost(r.root, byTestId('quick-message'));
      const bottom = (): unknown => findHost(r.root, byTestId(frame)).props.style.paddingBottom;
      expect(bottom()).toBe(10);
      actSync(() => __emitKeyboardEvent('keyboardDidShow', { endCoordinates: { height: 300 } }));
      expect(bottom()).toBe(310);
      actSync(() => __emitKeyboardEvent('keyboardDidHide'));
      expect(bottom()).toBe(10);
    } finally {
      Platform.OS = was;
    }
  });
});
