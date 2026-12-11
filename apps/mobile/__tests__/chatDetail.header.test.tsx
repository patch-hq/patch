// app/chats/[chatId].tsx — header + kebab menu + composer
// gating (spec/15 ## Chat detail; spec/06 ## Composer policy). The FlatList/
// scroll-restore/PanResponder-zoom-viewer/timeline-item-rendering pieces of
// this screen have their own dedicated test files
// (chatDetail.timeline.test.tsx / chatDetail.scroll.test.tsx /
// chatDetail.zoom.test.tsx) — this file covers the top chrome: back/call/
// kebab buttons, the folder/title line, the awaiting-permission pill, the
// OfflineBanner/HostOfflineBanner mount, and the composer
// gate for Manager / a regular chat.

import { GoalEditorSheet } from '../src/components/goal/GoalEditorSheet';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import {
  renderRN as renderRNUntracked,
  findHost,
  findAllHost,
  queryHost,
  byLabel,
  byTestId,
  hasText,
  actAsync,
  actSync,
  textOf,
} from './testUtils/render';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __pressBack } from './stubs/react-native';
import { openSheet } from './testUtils/status';
import { __resetRouterMock, __setLocalSearchParams, routerMock } from './stubs/expo-router';
import { __lastCopied } from './stubs/expo-clipboard';
import { toastText } from './helpers/errorTitle';
import { goalSetFixture } from './testUtils/goalSet';

const apiMocks = vi.hoisted(() => ({
  getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
  deleteChat: vi.fn(async () => ({ ok: true as const })),
  pinChat: vi.fn(async () => undefined),
  snoozeChat: vi.fn(async () => undefined),
  archiveChat: vi.fn(async () => undefined),
  hideChat: vi.fn(async () => undefined),
  disableChat: vi.fn(async () => undefined),
  rotateChat: vi.fn(async () => ({ ok: true as const })),
  createChat: vi.fn(async () => ({
    chatId: 'c_fresh',
    folder: '/home/tom/project',
    status: 'pending' as const,
  })),
  markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
}));
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

const wsMock = {
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
  reportFocus: vi.fn(),
  restoreFromCache: vi.fn(),
};
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));

const startVoiceCallMock = vi.fn();
const startCallMock = vi.fn(async () => {});
const startVideoCallMock = vi.fn(async () => {});
vi.mock('../src/lib/callVideo', () => ({ startVideoCall: startVideoCallMock }));
vi.mock('../src/lib/voiceCall', () => ({
  startVoiceCall: startVoiceCallMock,
  startCall: startCallMock,
}));

// A screen left mounted would answer later tests' store changes (it listens for
// its chat being archived elsewhere), so every render is torn down after its test.
const mounted: Array<ReturnType<typeof renderRNUntracked>> = [];
function renderRN(element: React.ReactElement): ReturnType<typeof renderRNUntracked> {
  const r = renderRNUntracked(element);
  mounted.push(r);
  return r;
}
afterEach(() => {
  for (const r of mounted.splice(0)) r.unmount();
});

let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  vi.clearAllMocks();
  (await import('./testUtils/settingsFixtures')).seedSettings();
  __resetRouterMock();
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
});

function seedChat(
  chatId: string,
  overrides: {
    pinned?: boolean;
    status?: 'active' | 'archived' | 'errored';
    snoozedUntil?: number | null;
    hostId?: string;
  } = {},
): void {
  useChatStore.getState().hydrate([
    {
      chatId,
      name: 'My Chat',
      folder: '~/project',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      ...overrides,
    },
  ]);
}

describe('chat-detail header', () => {
  it('draws no model label (the composer shows the model)', () => {
    seedChat('c1', { model: 'claude-opus-5-5' });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('chat-model'))).toBeNull();
  });

  it('shows the folder + derived title', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('chat-folder')))).toBe('project');
    expect(hasText(r.root, 'My Chat')).toBe(true);
  });

  // Todoist "Patch mobile show host": web's crumb reads `folder · host`; with
  // several registered hosts the phone's header must say which host the
  // chat runs on, each segment only when known.
  it('crumb reads `folder · host` when the chat has a known host', () => {
    seedChat('c1', { hostId: 'd1' });
    usePresenceStore.getState().setHostReport({
      type: 'host.host',
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      hostId: 'd1',
      hostName: 'hetzner',
      platform: 'linux',
      arch: 'x64',
      hostVersion: '0.1.400',
      updateAvailable: false,
      permissionModeDefault: 'default',
      runsManager: false,
      backends: [],
      components: [],
    });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    const crumb = findHost(r.root, byTestId('chat-folder'));
    expect(textOf(crumb)).toBe('project · hetzner');
    expect(crumb.props.numberOfLines).toBe(1);
  });

  it('crumb omits the host segment when the chat has no host yet', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('chat-folder')))).toBe('project');
  });

  // Todoist "Screenshot (Aug 28, 2026 17:35:21) can't see filename" reported a
  // second failure in the same frame: the crumb had NO numberOfLines, so
  // `/home/claude-dev/projects/portfolio` wrapped into a ~8-line, ~6-character
  // column inside its `flex: 1` box and squeezed the chat name — which IS
  // one-line — down to `R…`. The crumb is one line and reads the folder NAME
  // (`folderName`, spec/15 § Chat detail), the same rule the folder pickers use.
  it('the folder crumb is ONE line and shows the folder name, not the absolute path', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        name: 'Refactor the deploy script',
        folder: '/home/claude-dev/projects/portfolio',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    const crumb = findHost(r.root, byTestId('chat-folder'));
    expect(crumb.props.numberOfLines).toBe(1);
    expect(textOf(crumb)).toBe('portfolio');
    expect(hasText(r.root, '/home/claude-dev')).toBe(false);
    // And the title still gets the width it needs.
    expect(hasText(r.root, 'Refactor the deploy script')).toBe(true);
  });

  // User: "Manager chat says Manager twice" — a special thread's folder crumb is
  // the same word as its fixed title, so the crumb is not drawn at all.
  it('a special thread shows its title with NO folder crumb above it', () => {
    for (const id of [SPECIAL_THREAD_IDS.manager]) {
      useChatStore.getState()._reset();
      useChatStore.getState().hydrate([
        {
          chatId: id,
          name: null,
          folder: '/home/tom/Manager',
          chatStatus: { state: 'idle', since: 0 },
          status: 'active',
          pinned: false,
          pinnedAt: null,
          lastUpdated: 1,
        },
      ]);
      __setLocalSearchParams({ chatId: id });
      const r = renderRN(<ChatDetailScreen />);
      expect(queryHost(r.root, byTestId('chat-folder'))).toBeNull();
    }
  });

  it('the header is a fixed-height bar with no top padding of its own (the inset is counted once, at the root)', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    const header = findHost(r.root, byTestId('chat-header'));
    const style = header.props.style as { paddingTop?: number };
    expect(style.paddingTop ?? 0).toBe(0);
  });

  it('a brand-new chat (ensureChat, pre-chat.spawned) renders its real folder + title, not the row-less fallback', () => {
    // End-to-end half of the "New chat locked up on mobile" fix. The new-chat
    // flow seeds the row before navigating, so by the time this screen mounts
    // the chat is known even though the host has not spawned it yet: the
    // crumb is the chosen folder's name rather than "—", and the title is the folder
    // basename rather than the generic "Chat" (spec/15 § Chat detail — the
    // title falls back to the folder basename before the AI name lands).
    useChatStore.getState().ensureChat('c_new', '/home/tom/work');
    __setLocalSearchParams({ chatId: 'c_new' });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('chat-folder')))).toBe('work');
    expect(hasText(r.root, 'work')).toBe(true);
    expect(hasText(r.root, '—')).toBe(false);
    // And the screen requests a replay for it, which is what subscribes this
    // surface to the chat's detail events on the server. The cursor is derived
    // inside the ws client, so both it and the connect handler ask the same
    // question (see coldStartDeepLink.integration.test.tsx).
    expect(wsMock.requestHistory).toHaveBeenCalledWith('c_new');
  });

  it('a spawn rejection on a brand-new chat is VISIBLE, not a silent empty room (spec/12 § No fallbacks)', () => {
    // The optimistic row must never become a screen that just sits there. A
    // host that refuses the spawn emits chat.error, which is deliberately
    // NOT detail-gated on the server, so it arrives whether or not the replay
    // subscription landed — and it renders as the red `turn-error` alert row.
    useChatStore.getState().ensureChat('c_new', '/home/tom/work');
    useChatStore.getState().applyEvent({
      type: 'chat.error',
      chatId: 'c_new',
      seq: 0,
      error: { code: 'no_model_catalogue', message: 'that host has no last-used model' },
    });
    __setLocalSearchParams({ chatId: 'c_new' });
    const r = renderRN(<ChatDetailScreen />);
    expect(findHost(r.root, byTestId('turn-error'))).toBeTruthy();
    expect(hasText(r.root, 'that host has no last-used model')).toBe(true);
    expect(hasText(r.root, 'no_model_catalogue')).toBe(true);
  });

  // Home is the Chats tab, whatever chat the user hopped from: a chain of
  // chat -> chat links must not make back walk through the earlier chats
  // (spec/15 § Navigation shell).
  it('back button goes to the chat list, not the previous screen', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('Back')).props.onPress();
    expect(routerMock.dismissTo).toHaveBeenCalledWith('/(tabs)/chats');
    expect(routerMock.back).not.toHaveBeenCalled();
  });

  // Previous / next buttons step through the Chats tab's order
  // (spec/15 § Chat detail).
  describe('previous / next chat, in the ⋯ menu', () => {
    function seedThree(): void {
      const row = (chatId: string, lastUserActivity: number) => ({
        chatId,
        name: chatId,
        folder: '~/project',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active' as const,
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
        lastUserActivity,
      });
      // Newest user activity first within a folder: c3, c2, c1.
      useChatStore.getState().hydrate([row('c1', 1), row('c2', 2), row('c3', 3)]);
    }

    it('open the neighbour either side, replacing the open chat', () => {
      seedThree();
      __setLocalSearchParams({ chatId: 'c2' });
      const r = renderRN(<ChatDetailScreen />);
      findHost(r.root, byLabel('More')).props.onPress();
      findHost(r.root, byTestId('chat-next')).props.onPress();
      expect(routerMock.replace).toHaveBeenLastCalledWith('/chats/c1');
      actSync(() => findHost(r.root, byLabel('More')).props.onPress());
      findHost(r.root, byTestId('chat-prev')).props.onPress();
      expect(routerMock.replace).toHaveBeenLastCalledWith('/chats/c3');
    });

    it('are disabled at the ends of the list', () => {
      seedThree();
      __setLocalSearchParams({ chatId: 'c3' });
      const r = renderRN(<ChatDetailScreen />);
      findHost(r.root, byLabel('More')).props.onPress();
      expect(findHost(r.root, byTestId('chat-prev')).props.disabled).toBe(true);
      expect(findHost(r.root, byTestId('chat-next')).props.disabled).toBe(false);
    });

    it('are both disabled on a chat outside the live list', () => {
      seedChat('c1', { status: 'archived' });
      __setLocalSearchParams({ chatId: 'c1' });
      const r = renderRN(<ChatDetailScreen />);
      findHost(r.root, byLabel('More')).props.onPress();
      expect(findHost(r.root, byTestId('chat-prev')).props.disabled).toBe(true);
      expect(findHost(r.root, byTestId('chat-next')).props.disabled).toBe(true);
    });
  });

  it('the hardware back press goes to the chat list too', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    renderRN(<ChatDetailScreen />);
    expect(__pressBack()).toBe(true);
    expect(routerMock.dismissTo).toHaveBeenCalledWith('/(tabs)/chats');
    expect(routerMock.back).not.toHaveBeenCalled();
  });

  it('draws no status chips in the header (the status line owns them)', () => {
    seedChat('c1');
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm', args: {} },
    });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('chat-header')), 'waiting on you')).toBe(false);
    expect(queryHost(r.root, byTestId('header-workers'))).toBeNull();
  });

  it('the header holds only back, the title, find and More', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    const header = findHost(r.root, byTestId('chat-header'));
    const labels = findAllHost(header, (i) => i.props.accessibilityRole === 'button').map(
      (i) => i.props.accessibilityLabel as string,
    );
    expect(labels).toEqual(['Back', 'Chat name — tap to view in full', 'Find in chat', 'More']);
  });

  it('⋯ → Call starts a voice call for a regular chat', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    findHost(r.root, byTestId('call-menu-call')).props.onPress();
    expect(startCallMock).toHaveBeenCalledWith('c1');
  });

  it('⋯ has exactly one Call, with Video call, Hands-free and Voice settings beside it', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    const items = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem');
    expect(items.filter((i) => i.props.accessibilityLabel === 'Call')).toHaveLength(1);
    findHost(r.root, byTestId('chat-video-call')).props.onPress();
    expect(startVideoCallMock).toHaveBeenCalledWith('c1');
  });

  it('⋯ → Hands-free starts the call with the line left open', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    findHost(r.root, byTestId('call-menu-hands-free')).props.onPress();
    expect(startVoiceCallMock).toHaveBeenCalledWith('c1', 'hands-free');
  });

  it('⋯ → Voice settings opens the voice settings page', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    findHost(r.root, byTestId('call-menu-settings')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/settings/voice');
  });
});

describe('chat-detail — Tools (a page from the ⋯ menu, not a header wrench)', () => {
  it('there is no Tools icon in the header any more', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(() => findHost(r.root, byLabel('Tools'))).toThrow();
    expect(findAllHost(r.root, (i) => i.type === 'Icon' && i.props.name === 'Wrench')).toHaveLength(
      0,
    );
  });

  it('⋯ → Tools pushes the full-screen tools page for THIS chat', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem')
      .find((i) => hasText(i, 'Tools'))!
      .props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1/tools');
  });
});

describe('chat-detail — ⋯ menu items that act on the chat itself', () => {
  function pressItem(r: ReturnType<typeof renderRN>, label: string): void {
    actSync(() => findHost(r.root, byLabel('More')).props.onPress());
    actSync(() =>
      findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem')
        .find((i) => hasText(i, label))!
        .props.onPress(),
    );
  }

  it('Set goal… opens the goal editor', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(
      <>
        <ChatDetailScreen />
        <GoalEditorSheet />
      </>,
    );
    pressItem(r, 'Set goal…');
    expect(findHost(r.root, byTestId('goal-editor-sheet'))).toBeTruthy();
  });

  it('Copy chat ID puts the id on the clipboard', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    pressItem(r, 'Copy chat ID');
    await vi.waitFor(() => expect(__lastCopied()).toBe('c1'));
  });

  it('Hide asks the host to hide the chat', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    pressItem(r, 'Hide');
    expect(apiMocks.hideChat).toHaveBeenCalledWith('c1', true);
    expect(useChatStore.getState().chats.c1!.hidden).toBe(true);
  });

  it('Threads shows only for a chat with side threads, and opens its threads page', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findHost(r.root, byLabel('More')).props.onPress());
    const labels = (): string[] =>
      findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem').map((i) => textOf(i));
    expect(labels().some((l) => l.includes('Threads'))).toBe(false);
    actSync(() =>
      useChatStore.setState({
        branchGraphs: {
          c1: {
            activeBranchId: 'b0',
            branches: [
              {
                branchId: 'b1',
                parentBranchId: 'b0',
                forkFromSeq: 1,
                label: 't',
                createdAt: 1,
                sideThread: true,
              },
            ],
          },
        },
      }),
    );
    expect(labels().some((l) => l.includes('Threads'))).toBe(true);
    pressItem(r, 'Threads');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1/threads');
  });
});

describe('chat-detail — title tap opens the full name in a modal', () => {
  // The RN Modal stub mirrors the real component: it renders NOTHING while
  // `visible` is false, so "closed" is asserted by absence, not by a
  // visible=false prop on a mounted node.
  it('is closed by default', () => {
    seedChat('c1', { pinned: false });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('chat-title-modal'))).toBeNull();
  });

  it('tapping the title/folder crumb opens it, showing the full folder + title', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        name: 'A chat name long enough that the header would have to clip it',
        folder: '/home/claude-dev/projects/some-very-long-project-folder-name',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('Chat name — tap to view in full')).props.onPress();
    expect(queryHost(r.root, byTestId('chat-title-modal'))).not.toBeNull();
    expect(hasText(r.root, '/home/claude-dev/projects/some-very-long-project-folder-name')).toBe(
      true,
    );
    expect(hasText(r.root, 'A chat name long enough that the header would have to clip it')).toBe(
      true,
    );
  });

  it('tapping the backdrop closes it again', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('Chat name — tap to view in full')).props.onPress();
    expect(queryHost(r.root, byTestId('chat-title-modal'))).not.toBeNull();
    findHost(r.root, byTestId('chat-title-modal-backdrop')).props.onPress();
    expect(queryHost(r.root, byTestId('chat-title-modal'))).toBeNull();
  });
});

describe('chat-detail — composer vs read-only hint (spec/06 ## Composer policy)', () => {
  it('a regular chat keeps the full composer (a TextInput, not a readonly hint)', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, (i) => i.type === 'TextInput')).toHaveLength(1);
    expect(hasText(r.root, 'Read-only')).toBe(false);
  });

  it('Manager keeps the full composer', () => {
    seedChat(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Read-only')).toBe(false);
  });
});

describe('chat-detail — kebab menu', () => {
  function menuLabels(root: Parameters<typeof findAllHost>[0]): string[] {
    return findAllHost(root, (i) => i.props.accessibilityRole === 'menuitem').map(
      (i) => i.props.accessibilityLabel as string,
    );
  }
  function tapItem(root: Parameters<typeof findAllHost>[0], label: string): void {
    findAllHost(root, (i) => i.props.accessibilityRole === 'menuitem')
      .find((i) => hasText(i, label))!
      .props.onPress();
  }

  it('orders the items New chat, Call, Tools, Documents, Pin, Snooze, Archive, then Delete last', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    expect(menuLabels(r.root)).toEqual([
      'Previous',
      'Next',
      'Call',
      'Video call',
      'Hands-free',
      'Voice settings',
      'New chat',
      'Read everything aloud',
      'Reading speed 1×',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Add tasks',
      'Copy chat ID',
      'Pin chat',
      'Snooze…',
      'Snooze until done',
      'Hide',
      'Archive chat',
      'Move to…',
      'Delete',
    ]);
  });

  it('New chat opens the new-chat screen on the SAME folder and host, creating nothing yet', async () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        name: 'My Chat',
        hostId: 'd1',
        folder: '/home/tom/project',
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'auto',
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      },
    ]);
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'New chat');
    expect(apiMocks.createChat).not.toHaveBeenCalled();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/new-chat',
      params: { hostId: 'd1', folder: '/home/tom/project' },
    });
  });

  it('New chat on a chat whose host is not known yet says so rather than guessing', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'New chat');
    await Promise.resolve();
    expect(apiMocks.createChat).not.toHaveBeenCalled();
    const { useUiStore } = await import('../src/stores/uiStore');
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toMatch(/host not found/i);
  });

  it('Call in the menu starts the same voice call as the header button', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'Call');
    expect(startCallMock).toHaveBeenCalledWith('c1');
  });

  it('Archive chat archives through the same API the list uses and navigates back', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'Archive chat');
    await Promise.resolve();
    expect(apiMocks.archiveChat).toHaveBeenCalledWith('c1', true);
    expect(useChatStore.getState().chats['c1']!.status).toBe('archived');
    expect(routerMock.back).toHaveBeenCalled();
  });

  it('archiving from another surface takes the open chat back to the list', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    renderRN(<ChatDetailScreen />);
    expect(routerMock.back).not.toHaveBeenCalled();
    await actAsync(async () => {
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'c1',
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'bypassPermissions',
        status: 'archived',
        lastUpdated: 10_000,
      });
    });
    expect(routerMock.back).toHaveBeenCalledTimes(1);
  });

  it('an archive made on this screen goes back once, not twice', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    await actAsync(async () => {
      tapItem(r.root, 'Archive chat');
    });
    expect(routerMock.back).toHaveBeenCalledTimes(1);
  });

  it('Documents opens the chat-folder document browser', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'Documents');
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/chats/[chatId]/docs',
      params: { chatId: 'c1' },
    });
  });

  it('an archived chat offers Unarchive chat, which restores it and stays put', async () => {
    seedChat('c1', { status: 'archived' });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    expect(menuLabels(r.root)).toEqual([
      'Previous',
      'Next',
      'Call',
      'Video call',
      'Hands-free',
      'Voice settings',
      'New chat',
      'Read everything aloud',
      'Reading speed 1×',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Add tasks',
      'Copy chat ID',
      'Pin chat',
      'Snooze…',
      'Snooze until done',
      'Unarchive chat',
      'Move to…',
      'Delete',
    ]);
    tapItem(r.root, 'Unarchive chat');
    await Promise.resolve();
    expect(apiMocks.archiveChat).toHaveBeenCalledWith('c1', false);
    expect(routerMock.back).not.toHaveBeenCalled();
  });

  it('Manager shows the menu with what applies: New chat, Call, Tools, Documents, Clear context', () => {
    seedChat(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    expect(menuLabels(r.root)).toEqual([
      'Previous',
      'Next',
      'Call',
      'Video call',
      'Hands-free',
      'Voice settings',
      'Manager settings',
      'Auto-notify',
      'New chat',
      'Read everything aloud',
      'Reading speed 1×',
      'Tools',
      'Documents',
      'Set goal…',
      'Loop or wake…',
      'Add tasks',
      'Copy chat ID',
      'Clear context',
    ]);
  });

  it('Auto manager switch on the Manager chat turns it off through the same route as web', async () => {
    seedChat(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byTestId('manager-auto')).props.onValueChange(false);
    await Promise.resolve();
    expect(apiMocks.disableChat).toHaveBeenCalledWith(SPECIAL_THREAD_IDS.manager, true);
    expect(useChatStore.getState().chats[SPECIAL_THREAD_IDS.manager]!.disabled).toBe(true);
    expect(findHost(r.root, byTestId('manager-auto')).props.value).toBe(false);
  });

  it('Clear context on Manager calls rotateChat through the same route as web', async () => {
    seedChat(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'Clear context');
    await Promise.resolve();
    expect(apiMocks.rotateChat).toHaveBeenCalledWith(SPECIAL_THREAD_IDS.manager);
  });

  it('New chat from Manager opens the folder picker (its folder is not a project)', () => {
    seedChat(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    tapItem(r.root, 'New chat');
    expect(apiMocks.createChat).not.toHaveBeenCalled();
    expect(routerMock.push).toHaveBeenCalledWith('/new-chat');
  });

  it('opens on tap and Delete removes the chat + navigates back', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    // AnchoredMenu should now render its items.
    expect(hasText(r.root, 'Delete')).toBe(true);
    const del = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem').find((i) =>
      hasText(i, 'Delete'),
    )!;
    del.props.onPress();
    await Promise.resolve();
    expect(apiMocks.deleteChat).toHaveBeenCalledWith('c1');
    expect(routerMock.back).toHaveBeenCalled();
    expect(useChatStore.getState().chats['c1']).toBeUndefined();
  });

  it('Pin chat pins an unpinned chat', async () => {
    seedChat('c1', { pinned: false });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    const pin = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem').find((i) =>
      hasText(i, 'Pin chat'),
    )!;
    pin.props.onPress();
    await Promise.resolve();
    expect(apiMocks.pinChat).toHaveBeenCalledWith('c1', true);
    expect(useChatStore.getState().chats['c1']!.pinned).toBe(true);
  });

  it('Unpin chat unpins a pinned chat', async () => {
    seedChat('c1', { pinned: true });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    const unpin = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem').find((i) =>
      hasText(i, 'Unpin chat'),
    )!;
    unpin.props.onPress();
    await Promise.resolve();
    expect(apiMocks.pinChat).toHaveBeenCalledWith('c1', false);
  });

  it('dismisses without acting when the backdrop is tapped', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    findHost(r.root, byLabel('Dismiss menu')).props.onPress();
    expect(apiMocks.deleteChat).not.toHaveBeenCalled();
    expect(apiMocks.pinChat).not.toHaveBeenCalled();
  });

  // Snooze from the chat detail (spec/15 ## Chat detail; spec/04 § Snooze).
  // The kebab hands off to the SAME preset sheet the Chats-tab row tools open,
  // so there is one preset ladder on the phone, not two.
  it('Snooze opens the Snooze sheet without committing anything', async () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    const snooze = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem').find((i) =>
      hasText(i, 'Snooze…'),
    )!;
    snooze.props.onPress();
    expect(apiMocks.snoozeChat).not.toHaveBeenCalled();

    // The sheet lives at the app root, not in this screen — render it against
    // the same (shared) store to prove the hand-off actually landed.
    const { SnoozeSheet, useSnoozeSheetStore } = await import('../src/components/SnoozeSheet');
    const sheet = renderRN(<SnoozeSheet />);
    expect(hasText(sheet.root, '1 hour')).toBe(true);
    useSnoozeSheetStore.getState().close();
  });

  it('a snoozed chat offers Unsnooze, clearing it in one tap', async () => {
    seedChat('c1', { snoozedUntil: Date.now() + 60 * 60_000 });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byLabel('More')).props.onPress();
    expect(hasText(r.root, 'Snooze…')).toBe(false);
    const unsnooze = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem').find(
      (i) => hasText(i, 'Unsnooze'),
    )!;
    unsnooze.props.onPress();
    await Promise.resolve();
    expect(apiMocks.snoozeChat).toHaveBeenCalledWith('c1', null);
    expect(useChatStore.getState().chats['c1']!.snoozedUntil).toBeNull();
  });

  it('a snoozed chat names its wake time in a banner above the transcript', () => {
    seedChat('c1', { snoozedUntil: Date.now() + 60 * 60_000 });
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-snoozed')), 'Snoozed until')).toBe(true);
  });

  it('mounts the status bars above the transcript (goal, tasks, archived)', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        name: 'My Chat',
        hostId: 'd1',
        folder: '~/project',
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'auto',
        status: 'archived',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
        goalSet: goalSetFixture(),
        todos: [{ text: 'Port TaskBar', status: 'in_progress' }],
      },
    ]);
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-goal')), 'Ship it')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('status-tasks')), 'Port TaskBar')).toBe(true);
    expect(findHost(r.root, byTestId('status-archived'))).toBeTruthy();
  });

  it('an unsnoozed chat has no banner', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    expect(() => findHost(r.root, byTestId('status-snoozed'))).toThrow();
  });
});

describe('chat-detail — KeyboardAvoidingView behavior prop (iOS vs Android)', () => {
  it('pads on iOS', async () => {
    const { Platform } = await import('react-native');
    const prev = Platform.OS;
    Platform.OS = 'ios';
    try {
      seedChat('c1');
      __setLocalSearchParams({ chatId: 'c1' });
      const r = renderRN(<ChatDetailScreen />);
      const kav = findHost(r.root, (i) => i.type === 'KeyboardAvoidingView');
      expect(kav.props.behavior).toBe('padding');
    } finally {
      Platform.OS = prev;
    }
  });

  it('no behavior override off-iOS (Android window is adjustResize)', () => {
    seedChat('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    const r = renderRN(<ChatDetailScreen />);
    const kav = findHost(r.root, (i) => i.type === 'KeyboardAvoidingView');
    expect(kav.props.behavior).toBeUndefined();
  });
});

describe('chat-detail has no swipe to change chat', () => {
  it('the screen surface takes no pan gestures', () => {
    useChatStore.getState().hydrate(
      ['c1', 'c2'].map((id, i) => ({
        chatId: id,
        name: id,
        folder: '~/project',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active' as const,
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
        lastUserActivity: 10 - i,
      })),
    );
    __setLocalSearchParams({ chatId: 'c1' });
    const s = findHost(renderRN(<ChatDetailScreen />).root, byTestId('chat-surface'));
    expect(s.props['onPanResponderRelease']).toBeUndefined();
    expect(s.props['onMoveShouldSetPanResponderCapture']).toBeUndefined();
  });
});
