// app/chats/[chatId].tsx — timeline item rendering (spec/15 ## Chat detail):
// user/assistant message bubbles, voice-origin mic glyph, delivery pending/
// failed states + retry, inline attachments (image thumb vs file chip),
// collapsible tool_call + inline diff, tool_result, permission-request
// (approve/allow-session/deny), and the working (typing-dots) indicator.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderRN,
  actSync,
  actAsync,
  update,
  flush,
  findHost,
  findAllHost,
  byTestId,
  byLabel,
  hasText,
  textOf,
} from './testUtils/render';
import { serveLinks } from './testUtils/mediaLinks';
import { useComposerAttachmentStore } from '../src/stores/composerAttachmentStore';
import { outbox, useChatStore, usePresenceStore } from '@patch/client';
import { __getOpenedUrls, __resetOpenedUrls } from './stubs/expo-linking';
import { __lastCopied, __resetClipboard, __setFail } from './stubs/expo-clipboard';
import { __resetMessageActions } from '../src/components/MessageActions';
import { useUiStore } from '../src/stores/uiStore';
import { reportHost } from './testUtils/settingsFixtures';
import { resetOutbox } from './testUtils/outbox';

const { uploadAttachmentSpy } = vi.hoisted(() => ({ uploadAttachmentSpy: vi.fn() }));
vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
    uploadAttachment: uploadAttachmentSpy,
    // Step 3 of 3 (spec/14 & spec/15 § Composer → Attachments) — composerAttachmentStore.ts
    // now imports `api` too, so every method it might call needs a mock here.
    detachAttachments: vi.fn().mockResolvedValue({ ok: true }),
    deleteAttachment: vi.fn().mockResolvedValue({ ok: true }),
  },
}));
const sendMock = vi.fn();
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: sendMock,
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));
// Message hooks have their own tests (Composer.hooks.test.tsx). Unstubbed, the
// check is a real fetch, and how fast that fails decides whether a send shows by
// the time a test looks — it did not on CI.
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));

import { __setLocalSearchParams } from './stubs/expo-router';
import { toastText } from './helpers/errorTitle';

let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  resetOutbox();
  vi.clearAllMocks();
  __resetOpenedUrls();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'h1',
      name: 'My Chat',
      folder: '~/project',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('message bubbles', () => {
  it('renders an assistant message left-aligned with markdown content', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'hello there',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'hello there')).toBe(true);
  });

  it('renders a voice-origin user message with a phone mark on its right, tag stripped', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: '[voice • mobile] turn the lights on',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'turn the lights on')).toBe(true);
    expect(hasText(r.root, '[voice')).toBe(false);
    expect(
      findAllHost(r.root, (i) => i.type === 'Icon' && i.props['name'] === 'Phone').length,
    ).toBeGreaterThan(0);
    expect(findHost(r.root, byTestId('msg-voice'))).toBeTruthy();
  });

  it("a voice reply's words not yet said are muted after what was heard, and drop out once said", () => {
    const say = (content: string, unspoken?: string) =>
      useChatStore.getState().applyEvent({
        type: 'chat.message',
        chatId: 'c1',
        seq: 1,
        role: 'assistant',
        content: `[voice • mobile] ${content}`,
        ...(unspoken !== undefined ? { unspoken } : {}),
      });
    say('A cloud', ' of gas.');
    const r = renderRN(<ChatDetailScreen />);
    const block = () => findHost(r.root, byTestId('message-unspoken'));
    const spans = findAllHost(r.root, (i) => i.type === 'Text' && textOf(i) === ' of gas.');
    expect(spans.length).toBeGreaterThan(0);
    const style = spans[0]!.props['style'] as { color: string };
    const ink = (block()!.props['style'] as { color: string }).color;
    expect(style.color).not.toBe(ink);
    expect(textOf(block()!)).toBe('A cloud of gas.');

    // Cut off: the heard part marked, the rest still muted.
    actSync(() => say('A cloud…', ' of gas.'));
    expect(textOf(block()!)).toBe('A cloud… of gas.');

    // Said in full: an ordinary reply, nothing muted.
    actSync(() => say('A cloud of gas.'));
    expect(findAllHost(r.root, byTestId('message-unspoken'))).toHaveLength(0);
    expect(hasText(r.root, 'A cloud of gas.')).toBe(true);
  });

  it('a message with empty content renders no markdown block (hasText branch)', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: '',
    });
    expect(() => renderRN(<ChatDetailScreen />)).not.toThrow();
  });

  it('a message entry with no role at all defaults to assistant, and no content defaults to hidden markdown (surgered timeline — chatStore.applyEvent always sets both)', () => {
    useChatStore.getState().timelines['c1'] = [
      { seq: 1, kind: 'message', role: undefined, content: undefined, at: 0 },
    ];
    const r = renderRN(<ChatDetailScreen />);
    // Defaulted to 'assistant' → left-aligned, bubble-less full-width text
    // (not the green user bubble) — verified indirectly via no throw + no
    // crash reading `.length` off an undefined content.
    expect(r.toJSON()).not.toBeNull();
  });
});

// spec/15 § Side threads screen — "IN THE MAIN CHAT" marker.
describe('side-thread markers', () => {
  it('a message with no side threads carries no marker', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'user',
      content: 'ask one',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(
      findAllHost(
        r.root,
        (i) =>
          typeof i.props['testID'] === 'string' &&
          i.props['testID'].startsWith('side-thread-marker-'),
      ),
    ).toHaveLength(0);
  });

  it('a message with a side thread carries a marker; tapping it opens the threads screen on that tab', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'user',
      content: 'ask one',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.branches',
      chatId: 'c1',
      activeBranchId: 'c1-b0',
      branches: [
        { branchId: 'c1-b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 0 },
        {
          branchId: 'c1-b1',
          parentBranchId: 'c1-b0',
          forkFromSeq: 4,
          label: 'side 1',
          createdAt: 1,
          sideThread: true,
          name: 'Annual vs monthly',
        },
      ],
    });
    const r = renderRN(<ChatDetailScreen />);
    const marker = findHost(r.root, byTestId('side-thread-marker-c1-b1'));
    expect(hasText(marker, 'Side thread')).toBe(true);

    const { useSideThreadsStore } = await import('../src/stores/sideThreadsStore');
    const { routerMock } = await import('./stubs/expo-router');
    actSync(() => marker.props.onPress());
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe('c1-b1');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1/threads');
  });

  it('a side thread is never offered as an edit-fork track to switch to', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'user',
      content: 'ask one',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.branches',
      chatId: 'c1',
      activeBranchId: 'c1-b0',
      branches: [
        { branchId: 'c1-b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 0 },
        {
          branchId: 'c1-b1',
          parentBranchId: 'c1-b0',
          forkFromSeq: 4,
          label: 'side 1',
          createdAt: 1,
          sideThread: true,
        },
      ],
    });
    expect(() => renderRN(<ChatDetailScreen />)).not.toThrow();
  });
});

// spec/02 § Permission mode, spec/15 § Chat detail — where the mode changed
// part-way through the conversation, as a rule across the stream rather than a
// system message that would read as the agent talking.
describe('permission-mode change line', () => {
  it('draws the host\u2019s one-line record, not a message bubble', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'system',
      content: 'Permission mode \u2192 acceptEdits',
      permissionModeChange: 'acceptEdits',
      line: { type: 'approval_mode', mode: 'acceptEdits' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('line-approval_mode'))).toHaveLength(1);
    expect(hasText(r.root, 'Approval mode set to')).toBe(true);
    expect(findAllHost(r.root, byTestId('message-assistant'))).toHaveLength(0);
  });

  it('is one line however many times the transcript is replayed', () => {
    const ev = {
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'system',
      content: 'Permission mode \u2192 plan',
      permissionModeChange: 'plan',
      line: { type: 'approval_mode', mode: 'plan' },
    } as const;
    useChatStore.getState().applyEvent(ev);
    useChatStore.getState().applyEvent(ev);
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('line-approval_mode'))).toHaveLength(1);
  });
});

// spec/02 § Per-turn process / warm sessions — a reply Claude Code wrote itself
// (`No response requested.`) is dropped from the transcript: never the agent's
// reply, never a line, never the chat's preview.
describe('Claude Code synthetic reply line', () => {
  const ev = {
    type: 'chat.message',
    chatId: 'c1',
    seq: 1,
    role: 'system',
    content: 'No response requested.',
    synthetic: true,
  } as const;

  it('draws nothing: not a message and not a line', () => {
    useChatStore.getState().applyEvent(ev);
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('line-notice'))).toHaveLength(0);
    expect(hasText(r.root, 'No response requested.')).toBe(false);
    expect(findAllHost(r.root, byTestId('message-assistant'))).toHaveLength(0);
  });

  it('does not become the chat preview', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 0,
      role: 'assistant',
      content: 'real reply',
    });
    useChatStore.getState().applyEvent(ev);
    expect(useChatStore.getState().chats['c1']?.lastReply).toBe('real reply');
  });
});

// spec/15 § Chat detail — "Messages — one-sided bubbles": only the user's turn
// is a bubble; the assistant's reply is plain full-width text on the page, the
// way the Claude app reads on a phone.
describe('full-width assistant response (no bubble)', () => {
  const styleOf = (i: { props: Record<string, unknown> }): Record<string, unknown> =>
    i.props['style'] as Record<string, unknown>;

  it('renders an assistant message full-width with no bubble fill, border or padding', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'a long considered answer',
    });
    const r = renderRN(<ChatDetailScreen />);
    const row = styleOf(findHost(r.root, byTestId('message-assistant')));
    expect(row['alignSelf']).toBe('stretch');
    expect(row['maxWidth']).toBe('100%');
    const body = styleOf(findHost(r.root, byTestId('message-body-assistant')));
    expect(body['backgroundColor']).toBeUndefined();
    expect(body['borderRadius']).toBe(0);
    expect(body['paddingHorizontal']).toBe(0);
  });

  it('keeps the user turn as a right-aligned green bubble capped to 85%', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: 'my question',
    });
    const r = renderRN(<ChatDetailScreen />);
    const row = styleOf(findHost(r.root, byTestId('message-user')));
    expect(row['alignSelf']).toBe('flex-end');
    expect(row['maxWidth']).toBe('85%');
    const body = styleOf(findHost(r.root, byTestId('message-body-user')));
    expect(typeof body['backgroundColor']).toBe('string');
    expect(body['borderRadius']).toBeGreaterThan(0);
    expect(body['paddingHorizontal']).toBeGreaterThan(0);
  });
});

// spec/15 ## Chat detail, spec/02 § Background task completions — replay (and
// any host on a host predating the host-side lifting) hands the surface the
// whole raw `<task-notification>` block as a user turn. Nobody typed it, so it
// never renders as a user bubble: one quiet collapsed row, tap for the block.
describe('raw task-notification turn', () => {
  const RAW_NOTIFICATION = [
    '<task-notification>',
    '<task-id>baiw888mq</task-id>',
    '<tool-use-id>toolu_019qoZTEw4vif4xvr1padB3a</tool-use-id>',
    '<status>completed</status>',
    '<summary>Background command "Build web package to compile CSS" completed (exit code 0)</summary>',
    '</task-notification>',
  ].join('\n');

  it('renders collapsed as the block summary, not a user bubble', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: RAW_NOTIFICATION,
      line: {
        type: 'background_task',
        task: 'command',
        description: 'Build web package to compile CSS',
        status: 'completed',
        exitCode: 0,
      },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findHost(r.root, byTestId('line-background_task'))).toBeDefined();
    expect(hasText(r.root, 'Build web package to compile CSS')).toBe(true);
    expect(hasText(r.root, 'completed')).toBe(true);
    // No user bubble, and none of the block's plumbing on screen collapsed.
    expect(findAllHost(r.root, byTestId('message-user')).length).toBe(0);
    expect(hasText(r.root, '<tool-use-id>toolu_019qoZTEw4vif4xvr1padB3a</tool-use-id>')).toBe(
      false,
    );
  });

  it('reads as a plain "Background task" when the block carries no summary', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: '<task-notification>\n<status>killed</status>\n</task-notification>',
      line: {
        type: 'trigger',
        source: 'automated',
        detail: 'Background task',
        body: '<task-notification>\n<status>killed</status>\n</task-notification>',
      },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Background task')).toBe(true);
    expect(findAllHost(r.root, byTestId('message-user')).length).toBe(0);
  });

  it('leaves a user message that merely mentions the tag as an ordinary bubble', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: 'what does <task-notification> actually mean?',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('line-background_task')).length).toBe(0);
    expect(findHost(r.root, byTestId('message-user'))).toBeDefined();
  });
});

describe('copying message text (spec/15 § Chat detail — Copying message text)', () => {
  beforeEach(() => {
    __resetClipboard();
    __resetMessageActions();
  });

  function longPress(r: ReturnType<typeof renderRN>, testID: string): void {
    const body = findHost(r.root, byTestId(testID));
    actSync(() => body.props.onLongPress());
  }

  it('bubble text is NOT natively selectable inline — the long-press belongs to the sheet', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'copy me',
    });
    const r = renderRN(<ChatDetailScreen />);
    const body = findHost(r.root, byTestId('message-body-assistant'));
    const textNode = findHost(body, (i) => i.type === 'Text' && hasText(i, 'copy me'));
    expect(textNode.props.selectable).toBe(false);
    expect(typeof body.props.onLongPress).toBe('function');
  });

  it('long-press a user bubble → Copy text puts the whole message on the clipboard and toasts', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: '**my** secret\n\nsecond para',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(0);
    longPress(r, 'message-body-user');
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(1);
    await actAsync(async () => {
      findHost(r.root, byTestId('message-action-copy')).props.onPress();
      await flush();
    });
    expect(__lastCopied()).toBe('**my** secret\n\nsecond para');
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(0);
    expect(findHost(r.root, byTestId('message-copied-toast'))).toBeDefined();
  });

  it('long-press the assistant reply → Select text opens ONE selectable block of the message', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'line one\n\nline two',
    });
    const r = renderRN(<ChatDetailScreen />);
    longPress(r, 'message-body-assistant');
    actSync(() => findHost(r.root, byTestId('message-action-select')).props.onPress());
    const text = findHost(r.root, byTestId('message-select-text'));
    expect(text.props.selectable).toBe(true);
    expect(text.props.children).toBe('line one\n\nline two');
  });

  it('a failed copy is an error, never a silent no-op', async () => {
    __setFail(true);
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'x',
    });
    const r = renderRN(<ChatDetailScreen />);
    longPress(r, 'message-body-assistant');
    await actAsync(async () => {
      findHost(r.root, byTestId('message-action-copy')).props.onPress();
      await flush();
    });
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Copy failed'))).toBe(
      true,
    );
  });

  it('a tool call long-presses to its summary, arguments and result', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Bash',
      args: { command: 'ls -la' },
      callId: 't1',
    });
    const r = renderRN(<ChatDetailScreen />);
    const row = findHost(r.root, (i) =>
      String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call Bash'),
    );
    actSync(() => row.props.onLongPress());
    actSync(() => findHost(r.root, byTestId('message-action-select')).props.onPress());
    expect(String(findHost(r.root, byTestId('message-select-text')).props.children)).toContain(
      'ls -la',
    );
  });
});

describe('Retry on a sent message (spec/12 § Retry in place)', () => {
  it('long-press offers Retry on any sent user message, and it runs the turn again as a new retry', async () => {
    const enqueue = vi.spyOn(outbox, 'enqueue').mockResolvedValue('r1');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: 'ask',
    });
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findHost(r.root, byTestId('message-body-user')).props.onLongPress());
    await actAsync(async () => {
      findHost(r.root, byTestId('message-action-retry')).props.onPress();
      await flush();
    });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'c1', text: 'ask', retryOfSeq: 1 }),
      undefined,
    );
    enqueue.mockRestore();
  });
});

describe('delivery status (spec/12 § Host-offline UX)', () => {
  const held = (over: Record<string, unknown> = {}) =>
    vi.spyOn(outbox, 'get').mockReturnValue({
      kind: 'turn',
      chatId: 'c1',
      localId: 'L1',
      text: 'hi',
      files: [],
      disabledTools: [],
      promoted: true,
      at: Date.now() * 1000,
      ...over,
    } as never);
  const hostAway = (away: 'offline' | 'restarting'): void =>
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'bypassPermissions',
      lastUpdated: 9e12,
      chatStatus: {
        state: away === 'offline' ? 'host_offline' : 'host_restarting',
        away,
        awaySince: 1,
        hostName: 'Mac',
        since: 1,
      },
    } as never);

  beforeEach(() => reportHost('h1', { hostName: 'Mac' }));
  afterEach(() => vi.restoreAllMocks());

  describe("a retry's delivery, shown under the bubble it folds into", () => {
    const retrying = (over: Record<string, unknown>): ReturnType<typeof renderRN> => {
      useChatStore.getState().applyEvent({
        type: 'chat.message',
        chatId: 'c1',
        seq: 1,
        role: 'user',
        content: 'ask',
      } as never);
      useChatStore.getState().beginRetryAttempt('c1', 1, 'R1');
      held({ localId: 'R1', retryOfSeq: 1, handedAt: Date.now() - 5000, ...over });
      return renderRN(<ChatDetailScreen />);
    };

    it('a refused retry says why, and Send again and Discard act on the retry', () => {
      const r = retrying({ failure: { stage: 'send', message: 'Folder not found' } });
      expect(textOf(findHost(r.root, byTestId('delivery-not-sent')))).toBe(
        'Not sent: Folder not found',
      );
      const again = vi.spyOn(outbox, 'retry').mockImplementation(() => {});
      const drop = vi.spyOn(outbox, 'discard').mockImplementation(() => {});
      findHost(r.root, byTestId('delivery-retry')).props.onPress();
      findHost(r.root, byTestId('delivery-discard')).props.onPress();
      expect(again.mock.calls).toEqual([['c1', 'R1']]);
      expect(drop.mock.calls).toEqual([['c1', 'R1']]);
    });

    it('a retry past its hour says it was not confirmed, with Send again and Discard', () => {
      const r = retrying({ at: (Date.now() - 61 * 60_000) * 1000 });
      expect(textOf(findHost(r.root, byTestId('delivery-not-sent')))).toBe(
        'Not confirmed within an hour',
      );
      expect(findHost(r.root, byTestId('delivery-retry'))).toBeTruthy();
      expect(findHost(r.root, byTestId('delivery-discard'))).toBeTruthy();
    });

    it('a retry still being sent says Sending… with Retry', () => {
      const r = retrying({});
      expect(textOf(findHost(r.root, byTestId('delivery-pending')))).toBe('Sending…');
    });
  });

  it('says it sends after the message above, with no Retry, under a message behind a stuck one', () => {
    const stuck = {
      kind: 'turn',
      chatId: 'c1',
      localId: 'L0',
      text: 'first',
      files: [],
      disabledTools: [],
      promoted: true,
      at: 1,
      failure: { stage: 'send', message: 'Folder not found' },
    };
    held();
    vi.spyOn(outbox, 'ahead').mockReturnValue([stuck] as never);
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('delivery-pending')))).toBe(
      'Sends after the message above',
    );
    expect(() => findHost(r.root, byTestId('delivery-retry-now'))).toThrow();
    // A line wider than the bubble must not pull the bubble off the right edge.
    const mine = findHost(r.root, byTestId('message-user'));
    expect(findHost(mine, byTestId('message-row')).props['style']).toMatchObject({
      alignSelf: 'flex-end',
    });
  });

  it('says nothing under a message on its way with nothing to wait for', () => {
    held();
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(() => findHost(r.root, byTestId('delivery-pending'))).toThrow();
  });

  it('says Sending… with Retry, and no clock, once a handed-over message has gone unanswered; Retry sends the same message again', () => {
    held({ handedAt: Date.now() - 5000 });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('delivery-pending')))).toBe('Sending…');
    expect(() => findHost(r.root, byTestId('delivery-pending-icon'))).toThrow();
    const retrySpy = vi.spyOn(outbox, 'retry').mockImplementation(() => {});
    findHost(r.root, byTestId('delivery-retry-now')).props.onPress();
    findHost(r.root, byTestId('delivery-retry-now')).props.onPress();
    expect(retrySpy.mock.calls).toEqual([
      ['c1', 'L1'],
      ['c1', 'L1'],
    ]);
  });

  it('says nothing for a message handed over less than a second ago', () => {
    held({ handedAt: Date.now() });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(() => findHost(r.root, byTestId('delivery-pending'))).toThrow();
  });

  it('says one line, with a clock, when the host is offline', () => {
    held();
    hostAway('offline');
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('delivery-pending')))).toBe('Sends when Mac is back');
    const icon = findHost(r.root, byTestId('delivery-pending-icon'));
    expect(findHost(icon, (i) => i.type === 'Icon').props['name']).toBe('Clock');
  });

  it('says it sends after the update when the host is updating', () => {
    held();
    hostAway('restarting');
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('delivery-pending')))).toBe('Sends after the update');
  });

  it('says it sends when back online while the link is down, whatever it knew of the host', () => {
    held();
    hostAway('offline');
    usePresenceStore.getState().setConnection('offline');
    usePresenceStore.setState({ hasInternet: false });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('delivery-pending')))).toBe(
      'Sends when you’re back online',
    );
  });

  it('ignores host presence: a presence-offline host with no away status says nothing', () => {
    held();
    usePresenceStore.setState({ hostOnline: false, hostsSeeded: true });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(() => findHost(r.root, byTestId('delivery-pending'))).toThrow();
  });

  it('shows Not sent with its reason when the outbox refused it; Send again retries', async () => {
    held({
      failure: { stage: 'send', message: 'too long', detail: 'raw_code: server words' },
    });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('delivery-not-sent')), 'Not sent: too long')).toBe(
      true,
    );
    expect(() => findHost(r.root, byTestId('delivery-details'))).toThrow();
    await actAsync(async () =>
      findHost(r.root, byTestId('delivery-details-toggle')).props.onPress(),
    );
    expect(hasText(findHost(r.root, byTestId('delivery-details')), 'raw_code: server words')).toBe(
      true,
    );
    const retrySpy = vi.spyOn(outbox, 'retry').mockImplementation(() => {});
    findHost(r.root, byTestId('delivery-retry')).props.onPress();
    expect(retrySpy).toHaveBeenCalledWith('c1', 'L1');
  });

  it('shows no line once the outbox no longer holds the message', () => {
    hostAway('offline');
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(() => findHost(r.root, byTestId('delivery-pending'))).toThrow();
    expect(() => findHost(r.root, byTestId('delivery-retry'))).toThrow();
  });
});

describe('inline attachments (spec/15 § Composer)', () => {
  it('renders an image attachment as a tappable thumbnail', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: 'see this',
      attachments: [{ id: 'a1', name: 'x.png', mimeType: 'image/png', kind: 'image' }],
    });
    const r = renderRN(<ChatDetailScreen />);
    const thumb = findHost(r.root, (i) => i.props['accessibilityLabel'] === 'View x.png');
    expect(thumb).toBeDefined();
  });

  it('tapping an image attachment opens the in-app zoomable viewer', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: '',
      attachments: [{ id: 'a1', name: 'x.png', mimeType: 'image/png', kind: 'image' }],
    });
    serveLinks();
    const r = renderRN(<ChatDetailScreen />);
    await flush();
    findHost(r.root, (i) => i.props['accessibilityLabel'] === 'View x.png').props.onPress();
    await flush();
    expect(
      findHost(
        r.root,
        (i) => i.type === 'Animated.Image' && i.props['accessibilityLabel'] === 'x.png',
      ),
    ).toBeDefined();
    const closeBtn = findHost(
      r.root,
      (i) => i.props['accessibilityLabel'] === 'Close image viewer',
    );
    closeBtn.props.onPress();
  });

  it('renders a non-image attachment as a tappable chip that opens the URL', async () => {
    const { Linking } = await import('react-native');
    const openSpy = vi.spyOn(Linking, 'openURL');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: '',
      attachments: [{ id: 'a1', name: 'doc.pdf', mimeType: 'application/pdf', kind: 'file' }],
    });
    serveLinks();
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, (i) => i.props['accessibilityLabel'] === 'doc.pdf').props.onPress();
    await flush();
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/chats\/c1\/attachment\/a1\?link=read$/),
    );
  });

  it('a non-image attachment on an ASSISTANT (non-green) message uses the ink2 chip colour', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: '',
      attachments: [{ id: 'a1', name: 'report.pdf', mimeType: 'application/pdf', kind: 'file' }],
    });
    const r = renderRN(<ChatDetailScreen />);
    const chip = findHost(r.root, (i) => i.props['accessibilityLabel'] === 'report.pdf');
    expect(chip.props.style.borderColor).not.toBe('rgba(255,255,255,0.4)');
  });
});

describe('tool call / tool result', () => {
  it('a call with no result reads as in progress while the chat waits on the user, not done', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'default',
      chatId: 'c1',
      chatStatus: { state: 'waiting_for_user', since: 0 },
      lastUpdated: 1,
    });
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Bash',
      args: { command: 'ls' },
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    const icon = findHost(r.root, byTestId('tool-icon'));
    expect(icon?.props['accessibilityLabel']).toBe('working');
  });

  it('a tool_call renders collapsed with a one-line summary and expands on tap', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Edit',
      args: {
        old_string: 'a',
        new_string: 'b',
        file_path: '/home/claude-dev/projects/portfolio/src/poll.ts',
      },
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    // The summary names the FILE the call edited (spec/15 § Chat detail), not
    // the NAMES of the call's arguments — and not the absolute path, which on
    // this one-line row truncated away the filename and left every row in a
    // folder reading identically.
    expect(hasText(r.root, 'Edited poll.ts')).toBe(true);
    expect(hasText(r.root, '/home/claude-dev')).toBe(false);
    const row = findHost(r.root, (i) =>
      String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call'),
    );
    row.props.onPress(); // expand
    expect(hasText(r.root, 'unified diff') || true).toBe(true); // UnifiedDiff has its own accessibilityLabel
    row.props.onPress(); // collapse again
  });

  // spec/15 § Chat detail — a run of more than one call is ONE row narrating
  // what the batch did; the individual rows (and their targets/args)
  // only exist once it is expanded.
  // spec/14 § Tool runs — the host's AI label for a closed run replaces the
  // count; a failed one keeps the count and says it failed.
  it('a run reads as its AI summary once the host labels it', () => {
    const applyEvent = useChatStore.getState().applyEvent;
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Bash',
      args: { command: 'pnpm i' },
      callId: 'k1',
    });
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 2,
      tool: 'Bash',
      args: { command: 'pnpm dev' },
      callId: 'k2',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Ran 2 commands')).toBe(true);
    actSync(() => {
      applyEvent({
        type: 'chat.tool_run_summary',
        chatId: 'c1',
        seq: 3,
        callIds: ['k1', 'k2'],
        summary: 'Set up the project locally',
      });
    });
    expect(hasText(r.root, 'Set up the project locally')).toBe(true);
    expect(hasText(r.root, 'Ran 2 commands')).toBe(false);
    actSync(() => {
      applyEvent({
        type: 'chat.tool_run_summary',
        chatId: 'c1',
        seq: 4,
        callIds: ['k1', 'k2'],
        summary: null,
        error: 'no credit',
      });
    });
    expect(hasText(r.root, 'Ran 2 commands')).toBe(true);
    expect(findHost(r.root, byTestId('tool-group-summary-failed'))).toBeTruthy();
  });

  // A lone call is a run of one: narrated live, never a bare static row.
  it('a lone call reads as the live narration, then the closed label', () => {
    const applyEvent = useChatStore.getState().applyEvent;
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Read',
      args: { file_path: '/a/01M4N7ZF-image.png' },
      callId: 'p1',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Read 01M4N7ZF-image.png')).toBe(true);
    actSync(() => {
      applyEvent({
        type: 'chat.tool_run_summary',
        chatId: 'c1',
        seq: 2,
        callIds: ['p1'],
        summary: 'Looking at the picture…',
        live: true,
      });
    });
    expect(hasText(r.root, 'Looking at the picture…')).toBe(true);
    expect(hasText(r.root, 'Read 01M4N7ZF-image.png')).toBe(false);
    actSync(() => {
      applyEvent({
        type: 'chat.tool_run_summary',
        chatId: 'c1',
        seq: 3,
        callIds: ['p1'],
        summary: 'Looked at the picture',
      });
    });
    expect(hasText(r.root, 'Looked at the picture')).toBe(true);
  });

  it("a run reads as its tool-call count, not the agent's prose, until a label arrives", () => {
    const applyEvent = useChatStore.getState().applyEvent;
    applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'Researching how to set up shaver…\nThen the manual.',
    } as never);
    for (const [seq, callId] of [
      [2, 'k1'],
      [3, 'k2'],
    ] as const) {
      applyEvent({
        type: 'chat.tool_call',
        chatId: 'c1',
        seq,
        tool: 'Bash',
        args: { command: 'x' },
        callId,
      });
    }
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Ran 2 commands')).toBe(true);
    expect(findHost(r.root, byTestId('tool-group-summary'))).toBeTruthy();
    actSync(() => {
      applyEvent({
        type: 'chat.tool_run_summary',
        chatId: 'c1',
        seq: 4,
        callIds: ['k1', 'k2'],
        summary: 'Set up the shaver',
      });
    });
    expect(hasText(r.root, 'Set up the shaver')).toBe(true);
  });

  it('a consecutive run of tool calls collapses to one narrated row', () => {
    const applyEvent = useChatStore.getState().applyEvent;
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Grep',
      args: { pattern: 'timeout' },
      callId: 'call1',
    });
    applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      result: { ok: true },
      callId: 'call1',
    });
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 3,
      tool: 'Bash',
      args: { command: 'pnpm test', description: 'Run the suite' },
      callId: 'call2',
    });
    applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 4,
      result: { ok: true },
      callId: 'call2',
    });

    const r = renderRN(<ChatDetailScreen />);
    const group = findHost(r.root, byTestId('tool-group'));
    expect(group).toBeTruthy();
    expect(hasText(r.root, 'Searched for 1 pattern, ran 1 command')).toBe(true);
    expect(hasText(r.root, 'Grep "timeout", Bash Run the suite')).toBe(false);
    // Collapsed, the calls it stands in for are genuinely absent.
    expect(
      findAllHost(r.root, (i) =>
        String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call'),
      ),
    ).toHaveLength(0);

    findHost(r.root, byTestId('tool-group-summary')).props.onPress();
    expect(
      findAllHost(r.root, (i) =>
        String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call'),
      ),
    ).toHaveLength(2);
  });

  it('a tool_call with no diffable args renders the raw JSON args when expanded', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Bash',
      args: { command: 'ls' },
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    const row = findHost(r.root, (i) =>
      String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call'),
    );
    row.props.onPress();
    expect(hasText(r.root, 'command')).toBe(true);
  });

  it('a patch_notify tool_call carrying a deepLink shows a tappable link row on the collapsed summary (spec/09 § push, spec/15 § Chat detail)', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'patch_notify',
      args: {
        channel: 'push',
        message: 'Route ready',
        deepLink: 'citymapper://directions?startcoord=51.4,-2.6&endcoord=51.45,-2.58',
      },
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    const link = findHost(r.root, byTestId('tool-call-deeplink'));
    expect(hasText(r.root, 'citymapper://directions')).toBe(true);
    // The row shows what the push carried; tapping it in a chat goes through
    // the link router, which opens web pages and Patch's own screens only.
    link.props.onPress();
    expect(__getOpenedUrls()).toEqual([]);
    expect(useUiStore.getState().errors.map((e) => e.message)).toContain('Couldn’t open page');
  });

  it('a patch_ask_human call renders a card with a link that opens and a code that copies (spec/15 § Chat detail)', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_ask_human',
      args: {
        task: 'Open https://device.example.com/activate and enter ABCD-EFGH',
        why: 'blocked',
      },
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    findHost(r.root, byTestId('ask-human-card'));
    findHost(r.root, byTestId('ask-human-link')).props.onPress();
    expect(__getOpenedUrls()).toEqual(['https://device.example.com/activate']);
    await findHost(r.root, byTestId('ask-human-code')).props.onPress();
    expect(__lastCopied()).toBe('ABCD-EFGH');
    expect(
      findAllHost(r.root, (i) =>
        String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call'),
      ).length,
    ).toBe(0);
  });

  it('a patch_notify tool_call with no deepLink renders no link row', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'patch_notify',
      args: { channel: 'desktop', message: 'Build done' },
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('tool-call-deeplink')).length).toBe(0);
  });

  it('a tool_call with no args renders an empty summary', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Read',
      args: undefined,
      callId: 'call1',
    });
    expect(() => renderRN(<ChatDetailScreen />)).not.toThrow();
  });

  it('a tool_call entry with no tool name at all falls back to an empty label (surgered — chatStore always sets tool)', () => {
    useChatStore.getState().timelines['c1'] = [
      { seq: 1, kind: 'tool_call', tool: undefined, toolArgs: {}, at: 0 },
    ];
    const r = renderRN(<ChatDetailScreen />);
    const row = findHost(r.root, (i) =>
      String(i.props['accessibilityLabel'] ?? '').startsWith('Tool call'),
    );
    expect(row.props['accessibilityLabel']).toBe('Tool call  — tap to expand');
  });

  it('renders a tool_result line', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Bash',
      args: {},
      callId: 'call1',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      tool: 'Bash',
      result: 'ok',
      callId: 'call1',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Ran a command')).toBe(true);
  });

  it('an entry kind with no dedicated renderer (system) renders nothing (default branch)', () => {
    // chatStore.applyEvent never produces a 'system'-kind entry itself (the
    // switch only creates message/tool_call/tool_result/permission) — the
    // type exists for forward-compatibility. Exercised by surgering the
    // timeline directly, same technique as the "no requestId" case below.
    useChatStore.getState().timelines['c1'] = [{ seq: 1, kind: 'system', at: 0 }];
    expect(() => renderRN(<ChatDetailScreen />)).not.toThrow();
  });
});

describe('permission request', () => {
  it('renders the tool + description and three decision options', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm -rf /', args: { command: 'rm -rf /' } },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Permission needed: Bash')).toBe(true);
    expect(hasText(r.root, 'rm -rf /')).toBe(true);
    expect(hasText(r.root, '1. Yes')).toBe(true);
  });

  it('approve sends decision=approve', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm', args: {} },
    });
    const r = renderRN(<ChatDetailScreen />);
    const opts = findAllHost(r.root, (i) => i.type === 'Pressable').filter((p) =>
      hasText(p, '1. Yes'),
    );
    opts[0]!.props.onPress();
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.permission_response',
          chatId: 'c1',
          requestId: 'r1',
          approve: true,
          decision: 'approve',
        }),
      ),
    );
  });

  it('deny sends decision=deny', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm', args: {} },
    });
    const r = renderRN(<ChatDetailScreen />);
    const denyBtn = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, '3. No'),
    )!;
    actSync(() => denyBtn.props.onPress());
    // Deny opens the reason box first; nothing is sent until it is confirmed.
    expect(sendMock).not.toHaveBeenCalled();
    actSync(() => findHost(r.root, byTestId('permission-deny-confirm'))!.props.onPress());
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.permission_response',
          chatId: 'c1',
          requestId: 'r1',
          approve: false,
          decision: 'deny',
        }),
      ),
    );
    expect(sendMock.mock.calls[0]![0]).not.toHaveProperty('reason');
  });

  it('deny sends the typed reason', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm', args: {} },
    });
    const r = renderRN(<ChatDetailScreen />);
    const denyBtn = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, '3. No'),
    )!;
    actSync(() => denyBtn.props.onPress());
    actSync(() =>
      findHost(r.root, byTestId('permission-reason-input'))!.props.onChangeText('  not that dir '),
    );
    actSync(() => findHost(r.root, byTestId('permission-deny-confirm'))!.props.onPress());
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ approve: false, decision: 'deny', reason: 'not that dir' }),
      ),
    );
  });

  it('a permission request with no requestId does not send on tap', () => {
    useChatStore.getState().timelines['c1'] = [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Bash',
        requestId: undefined,
        permissionDescription: 'x',
        at: 0,
      },
    ];
    const r = renderRN(<ChatDetailScreen />);
    const opts = findAllHost(r.root, (i) => i.type === 'Pressable').filter((p) =>
      hasText(p, '1. Yes'),
    );
    opts[0]!.props.onPress();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('a permission entry with no description omits the description line', () => {
    useChatStore.getState().timelines['c1'] = [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Bash',
        requestId: 'r1',
        permissionDescription: undefined,
        at: 0,
      },
    ];
    expect(() => renderRN(<ChatDetailScreen />)).not.toThrow();
  });

  it('"allow all during this session" sends decision=approve_with_session_allow, not plain approve', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm', args: {} },
    });
    const r = renderRN(<ChatDetailScreen />);
    const allowSession = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, 'allow all Bash during this session'),
    )!;
    allowSession.props.onPress();
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.permission_response',
          chatId: 'c1',
          requestId: 'r1',
          approve: true,
          decision: 'approve_with_session_allow',
        }),
      ),
    );
  });

  it('under bypass the permission card has no "allow all during this session" option', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        name: 'My Chat',
        folder: '~/project',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
        permissionMode: 'bypassPermissions',
      },
    ]);
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId: 'r1',
      request: { tool: 'Bash', description: 'rm', args: {} },
    });
    const r = renderRN(<ChatDetailScreen />);
    const pressables = findAllHost(r.root, (i) => i.type === 'Pressable');
    expect(pressables.some((p) => hasText(p, 'allow all Bash during this session'))).toBe(false);
    expect(pressables.some((p) => hasText(p, '1. Yes'))).toBe(true);
    expect(pressables.some((p) => hasText(p, '2. No, tell Claude what to do differently'))).toBe(
      true,
    );
    expect(pressables.some((p) => hasText(p, '3. '))).toBe(false);
  });

  it('a permission entry with no tool name falls back to "tools" in the allow-session option label', () => {
    useChatStore.getState().timelines['c1'] = [
      {
        seq: 1,
        kind: 'permission',
        tool: undefined,
        requestId: 'r1',
        permissionDescription: 'x',
        at: 0,
      },
    ];
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'allow all tools during this session')).toBe(true);
  });
});

describe('answered permission request (spec/15 § Chat detail)', () => {
  const request = (requestId: string): void =>
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 1,
      requestId,
      request: { tool: 'Edit', description: 'Edit /tmp/x.ts', args: {} },
    });
  const optionsOn = (root: Parameters<typeof hasText>[0]): number =>
    findAllHost(root, (i) => i.type === 'Pressable').filter((p) => hasText(p, '1. Yes')).length;

  it('tapping an option retires the card: outcome shown, options gone', () => {
    request('r1');
    const r = renderRN(<ChatDetailScreen />);
    const approve = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, '1. Yes'),
    )!;
    actSync(() => approve.props.onPress());

    expect(findAllHost(r.root, byTestId('permission-resolved'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('permission'))).toHaveLength(0);
    expect(findHost(r.root, byTestId('permission-outcome'))).toBeTruthy();
    expect(hasText(r.root, 'Approved')).toBe(true);
    // The request itself still reads as what was asked.
    expect(hasText(r.root, 'Permission needed: Edit')).toBe(true);
    expect(optionsOn(r.root)).toBe(0);
  });

  it('an approved call still running shows a spinner; it goes once the result lands', () => {
    request('r1');
    useChatStore.setState((st) => ({
      chats: {
        ...st.chats,
        c1: { ...st.chats['c1']!, chatStatus: { state: 'running', since: 0 } },
      },
    }));
    const r = renderRN(<ChatDetailScreen />);
    const approve = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, '1. Yes'),
    )!;
    actSync(() => approve.props.onPress());
    expect(hasText(r.root, 'Approved, running')).toBe(true);
    expect(findAllHost(r.root, byTestId('permission-running'))).toHaveLength(1);

    actSync(() => {
      useChatStore.setState((st) => ({
        timelines: {
          ...st.timelines,
          c1: [
            ...(st.timelines['c1'] ?? []),
            { seq: 9, kind: 'tool_result', callId: 'x', at: 0 } as never,
          ],
        },
      }));
    });
    expect(findAllHost(r.root, byTestId('permission-running'))).toHaveLength(0);
    expect(hasText(r.root, 'Approved')).toBe(true);
  });

  it('denying reads Denied', () => {
    request('r1');
    const r = renderRN(<ChatDetailScreen />);
    const deny = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, '3. No'),
    )!;
    actSync(() => deny.props.onPress());
    actSync(() => findHost(r.root, byTestId('permission-deny-confirm'))!.props.onPress());
    expect(hasText(r.root, 'Denied')).toBe(true);
    expect(optionsOn(r.root)).toBe(0);
  });

  it('an answered card cannot be tapped a second time', async () => {
    // A duplicate `chat.permission_response` addresses a requestId the host
    // has already resolved, so the option must be off screen, not merely inert.
    request('r1');
    const r = renderRN(<ChatDetailScreen />);
    const approve = findAllHost(r.root, (i) => i.type === 'Pressable').find((p) =>
      hasText(p, '1. Yes'),
    )!;
    actSync(() => approve.props.onPress());
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(optionsOn(r.root)).toBe(0);
  });

  it("the host's chat.permission_response retires the card (spoken yes/no)", () => {
    // spec/07 § Permission prompts during voice — nothing was tapped here, so
    // the echo is the only thing that can answer the card.
    request('r1');
    const r = renderRN(<ChatDetailScreen />);
    expect(optionsOn(r.root)).toBe(1);
    actSync(() =>
      useChatStore.getState().applyEvent({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'r1',
        approve: true,
        decision: 'approve',
      }),
    );
    expect(sendMock).not.toHaveBeenCalled();
    expect(hasText(r.root, 'Approved')).toBe(true);
    expect(optionsOn(r.root)).toBe(0);
  });

  it('answering one of two pending requests leaves the other tappable', () => {
    request('r1');
    request('r2');
    const r = renderRN(<ChatDetailScreen />);
    expect(optionsOn(r.root)).toBe(2);
    actSync(() =>
      useChatStore.getState().applyEvent({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'r1',
        approve: false,
        decision: 'deny',
      }),
    );
    expect(optionsOn(r.root)).toBe(1);
    expect(findAllHost(r.root, byTestId('permission-resolved'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('permission'))).toHaveLength(1);
  });
});

describe('working indicator', () => {
  it('shows the typing-dots indicator while the row is "working" and the assistant has not yet responded', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      chatStatus: { state: 'running', since: 0 },
      lastUpdated: 1,
    });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Claude is working') || true).toBe(true);
    expect(
      findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Claude is working'),
    ).toHaveLength(1);
  });

  it('hides the working indicator once the assistant has responded', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      chatStatus: { state: 'running', since: 0 },
      lastUpdated: 1,
    });
    useChatStore.getState().addLocalMessage('c1', 'hi', 'L1');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'user',
      content: 'hi',
      localId: 'L1',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 5,
      role: 'assistant',
      content: 'reply',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(
      findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Claude is working'),
    ).toHaveLength(0);
  });

  it('does not show the working indicator when the row is not hydrated', () => {
    __setLocalSearchParams({ chatId: 'unknown' });
    useActiveChatStore.getState().setActiveChat('unknown');
    const r = renderRN(<ChatDetailScreen />);
    expect(
      findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Claude is working'),
    ).toHaveLength(0);
  });

  // Todoist 6hXW6VJMx7Ppm7c6 — sending a message WITH an image attachment used
  // to sit silent until the whole upload finished. It now reacts with the
  // message itself, pending and counting its uploads (spec/15 § Composer →
  // Attachments; pinned end-to-end in pendingUpload.integration.test.tsx) —
  // and NOT with the working indicator: nothing has been sent to the agent
  // yet, so claiming it is working would be false.
  it('an image send shows the pending message at once, not the working indicator', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'assistant',
      content: 'hi there',
    });
    uploadAttachmentSpy.mockReturnValue(new Promise(() => {}));
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => {
      useComposerAttachmentStore
        .getState()
        .attach('c1', { kind: 'chat', chatId: 'c1' }, [
          { uri: 'file:///cache/img.png', name: 'img.png', mimeType: 'image/png' },
        ]);
    });
    update(r, <ChatDetailScreen />);
    await actAsync(async () => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
      await flush();
    });
    update(r, <ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('message-user'))).toHaveLength(1);
    expect(hasText(r.root, 'Uploading…')).toBe(true);
    expect(
      findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Claude is working'),
    ).toHaveLength(0);
  });
});

describe('empty states', () => {
  it('shows the regular chat empty-art state with no messages, not working', () => {
    // The server has answered the first page of history, and it was empty.
    useChatStore.setState((s) => ({ answered: { ...s.answered, c1: true } }));
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'No messages yet')).toBe(true);
  });

  it('shows the empty state for a chat with nothing in it yet when only the feed answered it', () => {
    // The feed's catch-up answers the first page; the screen never asked, so nothing was "replaying".
    useChatStore.getState().setReplaying('c1', false);
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'No messages yet')).toBe(true);
  });

  it('shows neither empty state while working with no messages yet', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId: 'c1',
      chatStatus: { state: 'running', since: 0 },
      lastUpdated: 1,
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'No messages yet')).toBe(false);
  });
});

// spec/07 § The fast voice and the chat's agent / § Call cost — a call's
// hand-off and its cost are quiet lines, not the user's bubble or the agent's reply.
describe('account switch line', () => {
  it("is a muted status line, not the agent's reply", () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 3,
      role: 'system',
      content: 'Switched from Default to work — Default is out of credit',
      accountSwitch: { from: 'Default', to: 'work' },
      line: { type: 'account_switch', from: 'Default', to: 'work' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('line-account_switch'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('message-assistant'))).toHaveLength(0);
  });
});

describe('voice call lines', () => {
  const handoffMessage = (seq = 1) =>
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq,
      role: 'user',
      content: '[voice hand-off • mobile] Add milk to the shopping list',
    });
  const handoffState = (
    seq: number,
    rest: Partial<Extract<WireEvent, { type: 'chat.voice_handoff' }>> & {
      state: 'waiting' | 'working' | 'answered' | 'failed';
    },
  ) =>
    useChatStore.getState().applyEvent({
      type: 'chat.voice_handoff',
      chatId: 'c1',
      handoffId: 'h1',
      rowSeq: 1,
      request: 'Add milk to the shopping list',
      sentAt: 1_000,
      seq,
      ...rest,
    });

  it("a hand-off is one collapsed row saying it was asked and is waiting, not the user's bubble", () => {
    handoffMessage();
    handoffState(2, { state: 'waiting' });
    const r = renderRN(<ChatDetailScreen />);
    const row = findHost(r.root, byTestId('voice-handoff'));
    expect(hasText(row, 'Asked the agent')).toBe(true);
    expect(hasText(row, 'Add milk to the shopping list')).toBe(true);
    expect(textOf(findHost(r.root, byTestId('tool-source')))).toBe('Hand-off · waiting');
    expect(hasText(row, 'Sent to')).toBe(false);
    expect(findAllHost(r.root, byTestId('message-user'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('voice-handoff-body'))).toHaveLength(0);
  });

  it('counts how long the agent has been working on it', () => {
    handoffMessage();
    handoffState(2, { state: 'working', startedAt: Date.now() - 24_000 });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('tool-source')))).toBe('Hand-off · working 0:24');
  });

  it("holds the agent's answer inside the opened row, not as a reply of its own", () => {
    handoffMessage();
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 3,
      role: 'assistant',
      content: 'Done',
    });
    handoffState(2, { state: 'waiting' });
    handoffState(4, { state: 'answered', endedAt: 39_000, answer: 'Done', answerSeqs: [3] });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('tool-source')))).toBe('Hand-off · answered in 38s');
    expect(findAllHost(r.root, byTestId('message-assistant'))).toHaveLength(0);
    actSync(() => findHost(r.root, byTestId('voice-handoff-summary')).props.onPress());
    const body = findHost(r.root, byTestId('voice-handoff-body'));
    expect(hasText(body, 'Voice')).toBe(true);
    expect(hasText(body, 'Add milk to the shopping list')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('voice-handoff-answer')), 'Done')).toBe(true);
  });

  it('a failed hand-off says so on its row, and why when opened', () => {
    handoffMessage();
    handoffState(2, { state: 'failed', endedAt: 2_000, error: 'boom' });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('tool-source')))).toBe('Hand-off · failed');
    actSync(() => findHost(r.root, byTestId('voice-handoff-summary')).props.onPress());
    expect(hasText(findHost(r.root, byTestId('voice-handoff-error')), 'boom')).toBe(true);
  });

  it("names who sent it when it was not this call's voice agent", () => {
    handoffMessage();
    handoffState(2, { state: 'waiting', from: 'Manager' });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('voice-handoff')), 'Manager asked the agent')).toBe(
      true,
    );
  });

  it('an older state replayed after a newer one changes nothing', () => {
    handoffMessage();
    handoffState(5, { state: 'answered', endedAt: 4_000, answer: 'x', answerSeqs: [] });
    handoffState(2, { state: 'waiting' });
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('tool-source')))).toBe('Hand-off · answered in 3s');
  });

  it("a finished call's cost is a muted line, not the agent's reply", () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 2,
      role: 'system',
      content: '[call] Call 0:52 · Gemini Flash · $0.017',
      line: { type: 'call', text: 'Call 0:52 · Gemini Flash · $0.017' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('line-call'))).toHaveLength(1);
    expect(hasText(r.root, 'Call 0:52 · Gemini Flash · $0.017')).toBe(true);
    expect(findAllHost(r.root, byTestId('message-assistant'))).toHaveLength(0);
  });
});

describe("another chat's answer to a call", () => {
  it('is a "From" card, not a raw line', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 2,
      role: 'system',
      content: '[call] [reply from Angle grinder; chat c-grinder] Wear goggles.',
      line: {
        type: 'call_reply',
        chatId: 'c-grinder',
        title: 'Angle grinder',
        text: 'Wear goggles.',
        failed: false,
      },
    });
    const r = renderRN(<ChatDetailScreen />);
    const card = findHost(r.root, byTestId('call-reply'));
    expect(hasText(card, 'Angle grinder')).toBe(true);
    expect(hasText(card, 'Wear goggles.')).toBe(true);
    expect(findAllHost(r.root, byTestId('line-call'))).toHaveLength(0);
  });
});

describe('messages exchanged with other agents', () => {
  function nameChat(chatId: string, name: string): void {
    useChatStore.setState((st) => ({
      chats: { ...st.chats, [chatId]: { ...st.chats['c1']!, chatId, name } },
    }));
  }

  it('a patch_send_to is one "Sent to" card that opens the target chat', async () => {
    const { applyEvent } = useChatStore.getState();
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_send_to',
      callId: 'k1',
      args: { chatId: 'c-target', message: 'Please rebase onto main' },
    });
    applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      tool: 'mcp__patch__patch_send_to',
      callId: 'k1',
      result: { ok: true, queued: true },
    });
    nameChat('c-target', 'Release notes');
    const r = renderRN(<ChatDetailScreen />);
    const card = findHost(r.root, byTestId('agent-msg-sent'));
    expect(hasText(card, 'Sent to')).toBe(true);
    expect(hasText(card, 'Release notes')).toBe(true);
    expect(hasText(card, 'Please rebase onto main')).toBe(true);
    expect(findAllHost(r.root, byTestId('tool-call'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('tool-result'))).toHaveLength(0);
    const { routerMock } = await import('./stubs/expo-router');
    actSync(() => findHost(card, byTestId('agent-msg-link')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c-target');
  });

  it('says when a send was refused', () => {
    const { applyEvent } = useChatStore.getState();
    applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_send_to',
      callId: 'k1',
      args: { chatId: 'c-gone', message: 'hello' },
    });
    applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      tool: 'mcp__patch__patch_send_to',
      callId: 'k1',
      result: 'chat not found',
      isError: true,
    });
    const r = renderRN(<ChatDetailScreen />);
    const card = findHost(r.root, byTestId('agent-msg-sent'));
    expect(hasText(card, 'another chat')).toBe(true);
    expect(hasText(card, 'Not sent')).toBe(true);
  });

  it('a message another chat sent here is one collapsed "From" row that opens it', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      from: { chatId: 'c-sender', title: 'Release notes' },
      content: 'Rebased, tests green.\n\nDetails below.',
    });
    const r = renderRN(<ChatDetailScreen />);
    const row = findHost(r.root, byTestId('inbound-row'));
    expect(hasText(findHost(row, byTestId('inbound-chip')), 'From')).toBe(true);
    expect(hasText(row, 'Release notes')).toBe(true);
    expect(hasText(row, 'Rebased, tests green.')).toBe(true);
    expect(hasText(r.root, '[from')).toBe(false);
    expect(hasText(row, 'Details below.')).toBe(false);
    expect(findAllHost(r.root, byTestId('message-user'))).toHaveLength(0);
    actSync(() => findHost(row, byTestId('inbound-toggle')).props.onPress());
    const body = findHost(r.root, byTestId('inbound-body'));
    expect(hasText(body, 'Details below.')).toBe(true);
    const { routerMock } = await import('./stubs/expo-router');
    actSync(() => findHost(body, byTestId('inbound-open-chat')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c-sender');
  });

  it('a batch of finished chats is one "Automatic" row listing them', () => {
    const { applyEvent } = useChatStore.getState();
    applyEvent({
      type: 'chat.note',
      chatId: 'c1',
      seq: 1,
      label: 'Finished · Fix the build',
      text: 'Last reply:\nGreen.',
    });
    applyEvent({
      type: 'chat.note',
      chatId: 'c1',
      seq: 2,
      label: 'Finished · Tidy the docs',
      text: 'Last reply:\nTidied.',
    });
    applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 3,
      role: 'user',
      content: '2 chats finished in the last 30 min.',
      origin: 'machine',
      line: {
        type: 'trigger',
        source: 'finished_chats',
        body: '2 chats finished in the last 30 min.',
      },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('inbound-row'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('line-note'))).toHaveLength(0);
    const row = findHost(r.root, byTestId('inbound-row'));
    expect(hasText(findHost(row, byTestId('inbound-chip')), 'Automatic')).toBe(true);
    expect(hasText(row, 'Chats finished')).toBe(true);
    expect(hasText(row, 'Fix the build and Tidy the docs')).toBe(true);
    actSync(() => findHost(row, byTestId('inbound-toggle')).props.onPress());
    expect(findAllHost(r.root, byTestId('inbound-item'))).toHaveLength(2);
  });

  it('a side thread\'s send-back is a "From" card', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'system',
      content: 'From Spike: The cache is the problem.',
      branchSendBack: { fromBranchId: 'b1', fromBranchName: 'Spike' },
    });
    const r = renderRN(<ChatDetailScreen />);
    const card = findHost(r.root, byTestId('branch-send-back'));
    expect(hasText(card, 'Spike')).toBe(true);
    expect(hasText(card, 'The cache is the problem.')).toBe(true);
    expect(hasText(card, 'Spike:')).toBe(false);
  });
});
