// A full-screen viewer is a native window above the navigator: opening a screen from a notification
// or a link has to close it (spec/15 § Push notifications).

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/bootstrap', () => ({ bootstrap: vi.fn(async () => undefined) }));
vi.mock('../src/lib/crashReport', () => ({ startCrashCapture: vi.fn() }));
vi.mock('../src/lib/otaUpdates', () => ({
  checkForOtaUpdate: vi.fn(async () => undefined),
  startOtaUpdatePolling: () => () => undefined,
}));
vi.mock('../src/lib/nativeShare', () => ({ initShareIntent: vi.fn() }));

import RootLayout from '../app/_layout';
import { useChatStore } from '@patch/client';
import { ChatPreviews } from '../src/components/chat/ChatPreviews';
import { MessageAttachments } from '../src/components/chat/timeline/MessageAttachments';
import { openLink } from '../src/lib/openLink';
import { __setLastNotificationResponse } from './stubs/expo-notifications';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { serveLinks } from './testUtils/mediaLinks';
import { actSync, findAllHost, findHost, renderRN, update } from './testUtils/render';

const label = (name: string) => (i: { props: Record<string, unknown> }) =>
  i.props['accessibilityLabel'] === name;

function openImage(): ReturnType<typeof renderRN> {
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useChatStore.getState().applyEvent({
    type: 'chat.message',
    chatId: 'c1',
    seq: 1,
    role: 'user',
    content: '',
    attachments: [{ id: 'a1', name: 'x.png', mimeType: 'image/png', kind: 'image' }],
  });
  const chat = renderRN(
    <ChatPreviews chatId="c1">
      <MessageAttachments chatId="c1" entry={useChatStore.getState().timelines['c1']![0]!} />
    </ChatPreviews>,
  );
  actSync(() => findHost(chat.root, label('View x.png')).props.onPress());
  expect(viewers(chat)).toBe(1);
  return chat;
}

const viewers = (r: ReturnType<typeof renderRN>): number =>
  findAllHost(r.root, label('Close viewer')).length;

beforeEach(() => {
  __resetRouterMock();
  __setLastNotificationResponse(null);
  serveLinks();
});

describe('an open image viewer', () => {
  it.each(['c1', 'c2'])('closes when a notification for chat %s is tapped', (chatId) => {
    const layout = renderRN(<RootLayout />);
    const chat = openImage();
    __setLastNotificationResponse({
      notification: { request: { identifier: `n-${chatId}`, content: { data: { chatId } } } },
    });
    update(layout, <RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledWith(`/chats/${chatId}`);
    expect(viewers(chat)).toBe(0);
  });

  it('closes when a link opens a screen, and stays for one that does not', () => {
    const chat = openImage();
    actSync(() => openLink('tel:123'));
    expect(viewers(chat)).toBe(1);
    actSync(() => openLink('patch://chats/c2'));
    expect(viewers(chat)).toBe(0);
  });
});
