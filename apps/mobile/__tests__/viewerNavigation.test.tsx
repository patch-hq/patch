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
import { MessageAttachments } from '../src/components/chat/timeline/MessageAttachments';
import { openLink } from '../src/lib/openLink';
import { __setLastNotificationResponse } from './stubs/expo-notifications';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { serveLinks } from './testUtils/mediaLinks';
import { actSync, findAllHost, findHost, renderRN, update } from './testUtils/render';

const label = (name: string) => (i: { props: Record<string, unknown> }) =>
  i.props['accessibilityLabel'] === name;

function openImage(): ReturnType<typeof renderRN> {
  const chat = renderRN(
    <MessageAttachments
      chatId="c1"
      entry={{ attachments: [{ id: 'a1', name: 'x.png', mimeType: 'image/png', kind: 'image' }] }}
    />,
  );
  actSync(() => findHost(chat.root, label('View x.png')).props.onPress());
  expect(viewers(chat)).toBe(1);
  return chat;
}

const viewers = (r: ReturnType<typeof renderRN>): number =>
  findAllHost(r.root, label('Close image viewer')).length;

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
