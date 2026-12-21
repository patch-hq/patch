// Render coverage for the Chats-tab row (spec/15 § Row tools). Pins:
//   - tap → router.push to the chat, long-press opens the row-actions sheet
//     (showChatLongPressSheet)
//   - active-row highlight (accentTint) vs inactive styling
//   - the row's place in its card, and its right-hand time
//   - the pinned-icon and folder-mono-font conditional branches
//   - useSettledPreview: the row holds its OLD preview steady for
//     PREVIEW_SETTLE_MS after the underlying preview changes, then updates —
//     so a burst of history entries doesn't flicker the row through every
//     intermediate message (see ChatRow.tsx's own comment on this).
//   - the swipe tray reads Pin, Snooze, Archive
//   - a snoozed row shows its wake time compactly in the right-hand slot

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  update,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  actSync,
  actAsync,
  touchRows,
} from './testUtils/render';
import { ChatRowItem, useSettledPreview } from '../src/components/ChatRow';
import { type ChatRow as ChatRowT, useChatStore } from '@patch/client';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { showChatLongPressSheet, showChatSnoozeSheet } from '../src/components/ChatLongPressSheet';
import { unsnoozeChat, toggleArchive, togglePin } from '../src/lib/chatRowActions';
import { fonts, lightColors, radii, typography } from '../src/lib/theme';
import { compactTime } from '../src/lib/compactTime';

/** A row drawn by its id from the store, as the list draws it. */
function show(row: ChatRowT): React.ReactElement {
  useChatStore.setState({ chats: { ...useChatStore.getState().chats, [row.chatId]: row } });
  return <ChatRowItem chatId={row.chatId} />;
}

// The title/preview Text nodes are picked out by their distinctive style
// rather than array index, because the StatusBadge itself renders an extra
// Text glyph ('✓') for a 'read' row — indexing would silently pick the wrong
// node depending on the row's badge state.
const byTitle = (i: { props: { style?: { fontFamily?: string } } }): boolean =>
  i.props.style?.fontFamily === typography.rowTitle.fontFamily;
const byPreview = (i: { props: { style?: { marginTop?: number } } }): boolean =>
  i.props.style?.marginTop === 2;

vi.mock('../src/components/ChatLongPressSheet', () => ({
  showChatLongPressSheet: vi.fn(),
  showChatSnoozeSheet: vi.fn(),
}));
vi.mock('../src/lib/chatRowActions', () => ({
  setChatHidden: vi.fn(),
  toggleArchive: vi.fn(),
  togglePin: vi.fn(),
  unsnoozeChat: vi.fn(),
}));

function makeRow(overrides: Partial<ChatRowT> = {}): ChatRowT {
  return {
    chatId: 'chat-1',
    hostId: 'd1',
    name: 'Weekend plan',
    folder: '/home/tom/projects/weekend',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 100,
    readSeq: 200, // > lastSeq → 'read' badge by default
    lastReply: 'Sounds good, see you then',
    pendingPermissions: [],
    lastSeq: 1,
    lastMessageSeq: 1,
    ...overrides,
  };
}

beforeEach(() => {
  useActiveChatStore.setState({ activeChatId: null });
  __resetRouterMock();
  vi.mocked(showChatLongPressSheet).mockClear();
  vi.mocked(showChatSnoozeSheet).mockClear();
  vi.mocked(toggleArchive).mockClear();
  vi.mocked(togglePin).mockClear();
  vi.mocked(unsnoozeChat).mockClear();
});

describe('ChatRowItem — waiting for sign-in', () => {
  const waiting = { state: 'waiting_for_sign_in', since: 1 };

  it('the badge of a waiting chat is a Sign in action that goes to Settings, not the chat', () => {
    const r = renderRN(show(makeRow({ chatStatus: waiting })));
    findHost(r.root, (i) => i.props.testID === 'row-signin-chat-1').props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/(tabs)/settings');
    expect(routerMock.push).not.toHaveBeenCalledWith('/chats/chat-1');
  });

  it('a chat that is not waiting has no Sign in action', () => {
    const r = renderRN(show(makeRow()));
    expect(queryHost(r.root, (i) => i.props.testID === 'row-signin-chat-1')).toBeNull();
  });
});

describe('ChatRowItem — navigation', () => {
  it('tapping the row body pushes to the chat detail route', () => {
    const row = makeRow();
    const r = renderRN(show(row));
    findHost(
      r.root,
      (i) =>
        i.props.accessibilityRole === 'button' &&
        i.props.accessibilityLabel?.startsWith('Open chat'),
    ).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/chat-1');
  });

  it('long-pressing the row body opens the row-actions sheet', () => {
    const row = makeRow();
    const r = renderRN(show(row));
    findHost(r.root, (i) =>
      i.props.accessibilityLabel?.startsWith('Open chat'),
    ).props.onLongPress();
    expect(showChatLongPressSheet).toHaveBeenCalledWith(row);
  });

  it('has no ⋯ kebab: long-press and the swipe tray are the row tools', () => {
    const r = renderRN(show(makeRow()));
    expect(
      queryHost(r.root, (i) => i.props.accessibilityLabel === 'Chat actions for Weekend plan'),
    ).toBeNull();
  });
});

describe('ChatRowItem — active-row highlight', () => {
  it('is NOT highlighted when a different chat is active', () => {
    useActiveChatStore.setState({ activeChatId: 'some-other-chat' });
    const row = makeRow();
    const r = renderRN(show(row));
    // The row's own styled surface is the Animated.View the swipe gesture
    // moves — trays behind it are separate sibling Views, not this node.
    const outer = findHost(r.root, byTestId('chat-row-surface'));
    expect(outer.props.style.backgroundColor).toBe(lightColors.paperRaised);
  });

  it('IS highlighted (accentTint bg) when this row is the active chat', () => {
    useActiveChatStore.setState({ activeChatId: null });
    const inactive = renderRN(show(makeRow()));
    const inactiveStyle = findHost(inactive.root, byTestId('chat-row-surface')).props.style;
    expect(inactiveStyle.backgroundColor).toBe(lightColors.paperRaised);

    useActiveChatStore.setState({ activeChatId: 'chat-1' });
    const active = renderRN(show(makeRow()));
    const activeStyle = findHost(active.root, byTestId('chat-row-surface')).props.style;
    expect(activeStyle.backgroundColor).toBe(lightColors.accentTint);
  });
});

describe('ChatRowItem — pinned + folder conditionals', () => {
  it('renders a Pin icon when pinned, and none when not', () => {
    // Scoped to the row surface: the swipe trays behind it also carry a Pin
    // icon (the Pin/Unpin tray button), which would otherwise double-count.
    const pinned = renderRN(show(makeRow({ pinned: true })));
    const pinnedSurface = findHost(pinned.root, byTestId('chat-row-surface'));
    expect(
      findHost(pinnedSurface, (i) => i.type === 'Icon' && i.props.name === 'Pin'),
    ).toBeDefined();

    const unpinned = renderRN(show(makeRow({ pinned: false })));
    const unpinnedSurface = findHost(unpinned.root, byTestId('chat-row-surface'));
    expect(
      unpinnedSurface.findAll(
        (i) => typeof i.type === 'string' && i.type === 'Icon' && i.props.name === 'Pin',
      ).length,
    ).toBe(0);
  });

  it('renders the preview in the body face at the meta size, folder or not — never mono', () => {
    for (const folder of ['/x/y', '']) {
      const r = renderRN(show(makeRow({ folder })));
      const preview = findHost(r.root, byPreview);
      expect(preview.props.style.fontSize).toBe(typography.meta.fontSize);
      expect(preview.props.style.fontFamily).toBe(fonts.body);
    }
  });
});

describe('ChatRowItem — badge-derived title colour', () => {
  it('shows the muted ink3 title colour for a read (idle, already-visited) row', () => {
    const readRow = makeRow({
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 1,
      lastSeq: 1,
      lastMessageSeq: 1,
      readSeq: 2,
    }); // read
    const r = renderRN(show(readRow));
    const title = findHost(r.root, byTitle);
    expect(title.props.style.color).toBe(lightColors.ink3);
  });

  it('shows the full ink title colour for a non-read (unread/done) row', () => {
    const doneRow = makeRow({
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 2,
      lastSeq: 2,
      lastMessageSeq: 2,
      readSeq: 1,
    }); // done
    const r = renderRN(show(doneRow));
    const title = findHost(r.root, byTitle);
    expect(title.props.style.color).toBe(lightColors.ink);
  });
});

describe('useSettledPreview — settles instead of flickering through history', () => {
  it('holds the previous preview for PREVIEW_SETTLE_MS, then adopts the new one', async () => {
    vi.useFakeTimers();
    try {
      function Probe({ row }: { row: ChatRowT }): React.ReactElement {
        const shown = useSettledPreview(row);
        return React.createElement('Text', null, shown);
      }
      const r = renderRN(<Probe row={makeRow({ lastReply: 'first' })} />);
      expect((r.toJSON() as { children: string[] }).children[0]).toBe('first');

      update(r, <Probe row={makeRow({ lastReply: 'second' })} />);
      // Immediately after the update the OLD value must still show.
      expect((r.toJSON() as { children: string[] }).children[0]).toBe('first');

      await actAsync(async () => {
        vi.advanceTimersByTime(250);
      });
      expect((r.toJSON() as { children: string[] }).children[0]).toBe('second');
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the pending settle timer when the target changes again before it fires', async () => {
    vi.useFakeTimers();
    try {
      function Probe({ row }: { row: ChatRowT }): React.ReactElement {
        const shown = useSettledPreview(row);
        return React.createElement('Text', null, shown);
      }
      const r = renderRN(<Probe row={makeRow({ lastReply: 'a' })} />);
      update(r, <Probe row={makeRow({ lastReply: 'b' })} />);
      vi.advanceTimersByTime(100); // not yet settled
      update(r, <Probe row={makeRow({ lastReply: 'c' })} />); // re-targets + cancels 'b's timer
      await actAsync(async () => {
        vi.advanceTimersByTime(250);
      });
      // Lands on the LATEST target, never on the superseded 'b'.
      expect((r.toJSON() as { children: string[] }).children[0]).toBe('c');
    } finally {
      vi.useRealTimers();
    }
  });
});

// The RN stub's PanResponder.create() returns the config object itself as
// `panHandlers` (see that stub's comment) — a test can call
// `surface.props.onPanResponderMove(event, gesture)` directly rather than
// simulating real touch negotiation. `translateX` in the surface's own
// `transform` style is the live AnimatedValueImpl, so `.getValue()` reads
// exactly where the row has animated to.
describe('ChatRowItem — swipe-to-reveal tray (spec/15 § Row tools)', () => {
  function surfaceOf(r: ReturnType<typeof renderRN>): ReturnType<typeof findHost> {
    return findHost(r.root, byTestId('chat-row-surface'));
  }
  function translateXOf(r: ReturnType<typeof renderRN>): number {
    const style = surfaceOf(r).props.style as {
      transform: [{ translateX: { getValue(): number } }];
    };
    return style.transform[0].translateX.getValue();
  }

  it('starts closed (translateX 0)', () => {
    const r = renderRN(show(makeRow()));
    expect(translateXOf(r)).toBe(0);
  });

  it('does not claim the gesture for a mostly-vertical drag (leaves scrolling to the FlatList)', () => {
    const r = renderRN(show(makeRow()));
    const claims = surfaceOf(r).props.onMoveShouldSetPanResponder({}, { dx: 5, dy: 40 }) as boolean;
    expect(claims).toBe(false);
  });

  it('claims the gesture for a clearly horizontal drag past the deadzone', () => {
    const r = renderRN(show(makeRow()));
    const claims = surfaceOf(r).props.onMoveShouldSetPanResponder({}, { dx: 30, dy: 2 }) as boolean;
    expect(claims).toBe(true);
  });

  it('dragging right past the open threshold and releasing snaps open (reveals the left tray)', () => {
    const r = renderRN(show(makeRow()));
    actSync(() => {
      surfaceOf(r).props.onPanResponderGrant();
      surfaceOf(r).props.onPanResponderMove({}, { dx: 120, dy: 0 });
      surfaceOf(r).props.onPanResponderRelease({}, { dx: 120, dy: 0 });
    });
    expect(translateXOf(r)).toBe(168); // TRAY_WIDTH = 3 * 56
  });

  it('dragging right but releasing under the threshold springs back closed', () => {
    const r = renderRN(show(makeRow()));
    actSync(() => {
      surfaceOf(r).props.onPanResponderGrant();
      surfaceOf(r).props.onPanResponderMove({}, { dx: 30, dy: 0 });
      surfaceOf(r).props.onPanResponderRelease({}, { dx: 30, dy: 0 });
    });
    expect(translateXOf(r)).toBe(0);
  });

  it('dragging left past the threshold snaps open the other way (reveals the right tray)', () => {
    const r = renderRN(show(makeRow()));
    actSync(() => {
      surfaceOf(r).props.onPanResponderGrant();
      surfaceOf(r).props.onPanResponderMove({}, { dx: -120, dy: 0 });
      surfaceOf(r).props.onPanResponderRelease({}, { dx: -120, dy: 0 });
    });
    expect(translateXOf(r)).toBe(-168);
  });

  // Both edges carry an identical tray (spec/15 § Row tools — a swipe from
  // either side reveals the same three actions), so a label lookup is scoped
  // to ONE tray to avoid matching its mirror on the other edge.
  function leftTrayOf(r: ReturnType<typeof renderRN>): ReturnType<typeof findHost> {
    touchRows(r.root);
    return findHost(r.root, byTestId('swipe-tray-left'));
  }

  it('the revealed tray Archive button calls the SAME toggleArchive the row-actions sheet uses, then closes', () => {
    const r = renderRN(show(makeRow({ status: 'active' })));
    findHost(leftTrayOf(r), (i) => i.props.accessibilityLabel === 'Archive chat').props.onPress();
    expect(toggleArchive).toHaveBeenCalledWith(makeRow({ status: 'active' }));
    expect(translateXOf(r)).toBe(0);
  });

  it('shows "Unarchive chat" on an already-archived row', () => {
    const r = renderRN(show(makeRow({ status: 'archived' })));
    expect(() =>
      findHost(leftTrayOf(r), (i) => i.props.accessibilityLabel === 'Unarchive chat'),
    ).not.toThrow();
  });

  // The icon itself flips too — an open box for the way back, not the closed
  // Archive glyph used to put a chat away.
  it('renders the open-box PackageOpen icon (not Archive) on an already-archived row', () => {
    const r = renderRN(show(makeRow({ status: 'archived' })));
    expect(() => findHost(leftTrayOf(r), (i) => i.props.name === 'PackageOpen')).not.toThrow();
  });

  it('the tray Pin button calls the SAME togglePin the row-actions sheet uses', () => {
    const r = renderRN(show(makeRow({ pinned: false })));
    findHost(leftTrayOf(r), (i) => i.props.accessibilityLabel === 'Pin chat').props.onPress();
    expect(togglePin).toHaveBeenCalledWith(makeRow({ pinned: false }));
  });

  it('the tray Snooze button opens the snooze preset sheet when not snoozed', () => {
    const r = renderRN(show(makeRow({ snoozedUntil: null })));
    findHost(leftTrayOf(r), (i) => i.props.accessibilityLabel === 'Snooze chat').props.onPress();
    expect(showChatSnoozeSheet).toHaveBeenCalledWith(makeRow({ snoozedUntil: null }));
  });

  it('the tray Snooze button unsnoozes directly (via unsnoozeChat) when already snoozed', () => {
    const row = makeRow({ snoozedUntil: Date.now() + 60_000 });
    const r = renderRN(show(row));
    findHost(leftTrayOf(r), (i) => i.props.accessibilityLabel === 'Unsnooze chat').props.onPress();
    expect(unsnoozeChat).toHaveBeenCalledWith(row.chatId);
  });
});

describe('ChatRowItem — tray order', () => {
  it('draws no swipe trays until a touch lands on the row', () => {
    const r = renderRN(show(makeRow()));
    expect(findAllHost(r.root, byTestId('swipe-tray-left'))).toHaveLength(0);
    touchRows(r.root);
    expect(findAllHost(r.root, byTestId('swipe-tray-left'))).toHaveLength(1);
  });

  it("reads Pin, Snooze, Archive — the long-press sheet's first three, in order", () => {
    const r = renderRN(show(makeRow()));
    touchRows(r.root);
    const labels = findAllHost(
      findHost(r.root, byTestId('swipe-tray-left')),
      (i) =>
        typeof i.props.accessibilityLabel === 'string' && i.props.accessibilityRole === 'button',
    ).map((i) => i.props.accessibilityLabel as string);
    expect(labels).toEqual(['Pin chat', 'Snooze chat', 'Archive chat']);
  });
});

describe('ChatRowItem — place in its card', () => {
  const corners = (position: 'only' | 'first' | 'middle' | 'last'): number[] => {
    const style = findHost(
      renderRN(<ChatRowItem chatId="chat-1" position={position} />).root,
      byTestId('chat-row-surface'),
    ).props.style;
    return [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomLeftRadius,
      style.borderBottomRightRadius,
    ];
  };

  it('rounds the outer corners of a card only', () => {
    useChatStore.setState({ chats: { 'chat-1': makeRow() } });
    expect(corners('only')).toEqual([radii.lg, radii.lg, radii.lg, radii.lg]);
    expect(corners('first')).toEqual([radii.lg, radii.lg, 0, 0]);
    expect(corners('middle')).toEqual([0, 0, 0, 0]);
    expect(corners('last')).toEqual([0, 0, radii.lg, radii.lg]);
  });
});

describe('ChatRowItem — right-hand time', () => {
  it("is the user's last activity by default", () => {
    const at = Date.now() - 2 * 60 * 60_000;
    const r = renderRN(show(makeRow({ chatId: 'c1', lastUserActivity: at })));
    expect(findHost(r.root, byTestId('row-time-c1')).children).toContain(compactTime(at));
  });

  it('is what the screen passes, and draws nothing when that is empty', () => {
    const row = makeRow({ chatId: 'c2' });
    useChatStore.setState({ chats: { c2: row } });
    const given = renderRN(<ChatRowItem chatId="c2" trailing="14:00" />);
    expect(findHost(given.root, byTestId('row-time-c2')).children).toContain('14:00');
    const none = renderRN(<ChatRowItem chatId="c2" trailing="" />);
    expect(queryHost(none.root, byTestId('row-time-c2'))).toBeNull();
  });
});
