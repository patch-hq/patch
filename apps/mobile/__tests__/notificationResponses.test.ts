import { describe, it, expect, beforeEach, vi } from 'vitest';
import { __clearAllMmkv } from './stubs/mmkv';
import * as Notifications from './stubs/expo-notifications';
import * as delivery from '../src/lib/notificationDelivery';
import {
  initNotificationCategories,
  registerDynamicCategoryIfNeeded,
  presentWithDynamicCategory,
  registerNotificationResponseListener,
  getPendingRetry,
} from '../src/lib/notificationResponses';

vi.mock('../src/lib/notificationDelivery', () => ({
  sendBackgroundChatInput: vi.fn(),
  sendBackgroundPermissionDecision: vi.fn(),
  sendBackgroundQuestionAnswer: vi.fn(),
}));

const WORDS = 'Reno needs you: Bash: ls';

beforeEach(() => {
  __clearAllMmkv();
  Notifications.__clearScheduledNotifications();
  Notifications.__clearCategories();
  Notifications.__clearResponseListeners();
  Notifications.__clearDismissed();
  vi.clearAllMocks();
});

describe('initNotificationCategories', () => {
  it('registers the Reply and Approve/Deny categories', async () => {
    await initNotificationCategories();
    const reply = Notifications.__getCategory('patch_reply') as { actions: unknown[] };
    expect(reply.actions).toHaveLength(1);
    expect(reply.actions[0]).toMatchObject({ identifier: 'reply', buttonTitle: 'Reply' });

    const permission = Notifications.__getCategory('patch_permission') as { actions: unknown[] };
    expect(permission.actions).toEqual([
      { identifier: 'approve', buttonTitle: 'Approve', options: { opensAppToForeground: true } },
      { identifier: 'deny', buttonTitle: 'Deny', options: { opensAppToForeground: false } },
    ]);
  });
});

describe('registerDynamicCategoryIfNeeded', () => {
  it('rebuilds patch_dynamic for quickReplies', async () => {
    await registerDynamicCategoryIfNeeded({ kind: 'message', quickReplies: ['Yes', 'No'] });
    const dyn = Notifications.__getCategory('patch_dynamic') as {
      actions: { buttonTitle: string }[];
    };
    expect(dyn.actions.map((a) => a.buttonTitle)).toEqual(['Yes', 'No', 'Reply']);
  });

  it('is a no-op for a plain message or permission (static categories cover them)', async () => {
    await registerDynamicCategoryIfNeeded(undefined);
    await registerDynamicCategoryIfNeeded({ kind: 'permission', requestId: 'r1' });
    expect(Notifications.__getCategory('patch_dynamic')).toBeUndefined();
  });
});

describe('presentWithDynamicCategory', () => {
  const push = (data: Record<string, unknown>) => ({
    request: { identifier: 'push-1', content: { title: 'Patch', body: 'Logged in?', data } },
  });
  const actions = JSON.stringify({ kind: 'message', quickReplies: ["Done, it's logged in"] });

  it('rebuilds the category and replaces the push with a local copy carrying it', async () => {
    Notifications.__clearDismissed();
    Notifications.__clearScheduledNotifications();
    await presentWithDynamicCategory(push({ chatId: 'c1', actions, channelId: 'patch_quiet' }));
    const dyn = Notifications.__getCategory('patch_dynamic') as {
      actions: { buttonTitle: string }[];
    };
    expect(dyn.actions.map((a) => a.buttonTitle)).toEqual(["Done, it's logged in", 'Reply']);
    expect(Notifications.__getDismissed()).toContain('push-1');
    const [copy] = Notifications.__getScheduledNotifications();
    expect(copy?.content.categoryIdentifier).toBe('patch_dynamic');
    expect(copy?.content.body).toBe('Logged in?');
    expect((copy?.content.data as Record<string, unknown>)['represented']).toBe('1');
  });

  it('does not re-present its own copy', async () => {
    Notifications.__clearDismissed();
    Notifications.__clearScheduledNotifications();
    await presentWithDynamicCategory(push({ chatId: 'c1', actions, represented: '1' }));
    expect(Notifications.__getScheduledNotifications()).toHaveLength(0);
  });

  it('leaves a push on a static category alone', async () => {
    Notifications.__clearDismissed();
    Notifications.__clearScheduledNotifications();
    await presentWithDynamicCategory(
      push({ chatId: 'c1', actions: JSON.stringify({ kind: 'message' }) }),
    );
    expect(Notifications.__getDismissed()).toHaveLength(0);
    expect(Notifications.__getScheduledNotifications()).toHaveLength(0);
  });
});

describe('registerNotificationResponseListener', () => {
  async function fireResponse(response: {
    actionIdentifier: string;
    userText?: string;
    notification: {
      request: {
        identifier: string;
        content: { title?: string; data?: Record<string, unknown> };
      };
    };
  }): Promise<void> {
    Notifications.__emitNotificationResponse(response);
    // handleResponse is async (fire-and-forget from the listener) — let it settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('Reply on a plain message sends a chat reply and marks the notification Sent', async () => {
    vi.mocked(delivery.sendBackgroundChatInput).mockResolvedValue('sent');
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: {
        request: {
          identifier: 'notif-1',
          content: { title: 'Patch', data: { chatId: 'c1' } },
        },
      },
    });

    expect(delivery.sendBackgroundChatInput).toHaveBeenCalledWith('c1', 'on my way', {
      localId: expect.any(String),
    });
    expect(Notifications.__getScheduledNotification('notif-1')).toMatchObject({
      content: { title: 'Patch', body: 'Sent' },
    });
  });

  it('a Sent notification keeps its chat and channel, so reading the chat clears it', async () => {
    vi.mocked(delivery.sendBackgroundChatInput).mockResolvedValue('sent');
    registerNotificationResponseListener();
    const actions = JSON.stringify({ kind: 'message', quickReplies: ['Yes'] });

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: {
        request: {
          identifier: 'notif-sent',
          content: { title: 'Patch', data: { chatId: 'c1', channelId: 'patch_quiet', actions } },
        },
      },
    });

    const sent = Notifications.__getScheduledNotification('notif-sent');
    // The chat id is what dismissChatNotifications and a body tap read.
    expect(sent?.content.data).toEqual({ chatId: 'c1', channelId: 'patch_quiet' });
    // Without a channel Android posts it to the fallback "Miscellaneous" channel.
    expect(sent?.trigger).toEqual({ channelId: 'patch_quiet' });
  });

  it('a Not sent notification stays on the push channel', async () => {
    vi.mocked(delivery.sendBackgroundChatInput).mockResolvedValue('failed');
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: {
        request: { identifier: 'notif-ns', content: { title: 'Patch', data: { chatId: 'c1' } } },
      },
    });

    expect(Notifications.__getScheduledNotification('notif-ns')?.trigger).toEqual({
      channelId: 'patch_messages_v2',
    });
  });

  it('a failed Reply keeps the notification up with the retry prompt and the text', async () => {
    vi.mocked(delivery.sendBackgroundChatInput).mockResolvedValue('failed');
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: { request: { identifier: 'notif-2', content: { data: { chatId: 'c1' } } } },
    });

    expect(Notifications.__getScheduledNotification('notif-2')).toMatchObject({
      content: { body: 'Not sent — tap to retry' },
    });
    expect(getPendingRetry('notif-2')).toMatchObject({
      retryAs: 'reply',
      chatId: 'c1',
      text: 'on my way',
    });
  });

  it('retrying a Reply resends it under the same message id, so a reply that did arrive is not run twice', async () => {
    // "Not sent" can be wrong: the host took the reply and only the ack was
    // late. The host takes a message once per id, so the retry must carry the
    // id the first attempt used. A fresh id each time ran the agent twice.
    vi.mocked(delivery.sendBackgroundChatInput)
      .mockResolvedValueOnce('failed')
      .mockResolvedValueOnce('sent');
    registerNotificationResponseListener();
    const content = { data: { chatId: 'c1' } };

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: { request: { identifier: 'notif-r', content } },
    });
    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'notif-r', content } },
    });

    const calls = vi.mocked(delivery.sendBackgroundChatInput).mock.calls;
    expect(calls).toHaveLength(2);
    const first = (calls[0]![2] as { localId?: string }).localId;
    expect(first).toEqual(expect.any(String));
    expect((calls[1]![2] as { localId?: string }).localId).toBe(first);
    expect(getPendingRetry('notif-r')).toBeNull();
  });

  it('a restricted run’s quick reply is sent as restricted, and so is its retry', async () => {
    vi.mocked(delivery.sendBackgroundChatInput)
      .mockResolvedValueOnce('failed')
      .mockResolvedValueOnce('sent');
    registerNotificationResponseListener();
    const actions = JSON.stringify({ kind: 'message', restrictedReplies: ['Yes'] });
    const request = { identifier: 'notif-q', content: { data: { chatId: 'c1', actions } } };

    await fireResponse({ actionIdentifier: 'quickreply-0', notification: { request } });
    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request },
    });

    const calls = vi.mocked(delivery.sendBackgroundChatInput).mock.calls;
    expect(calls.map(([, text, opts]) => [text, opts?.restricted])).toEqual([
      ['Yes', true],
      ['Yes', true],
    ]);
  });

  it('a send that throws (device not linked, socket refused) is a failed send with a retry, not a lost tap', async () => {
    vi.mocked(delivery.sendBackgroundChatInput).mockRejectedValue(new Error('not linked'));
    vi.mocked(delivery.sendBackgroundPermissionDecision).mockRejectedValue(new Error('refused'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: { request: { identifier: 'notif-t1', content: { data: { chatId: 'c1' } } } },
    });
    await fireResponse({
      actionIdentifier: 'deny',
      notification: {
        request: {
          identifier: 'notif-t2',
          content: {
            body: WORDS,
            data: {
              chatId: 'c1',
              actions: JSON.stringify({ kind: 'permission', requestId: 'r1' }),
            },
          },
        },
      },
    });

    expect(Notifications.__getScheduledNotification('notif-t1')).toMatchObject({
      content: { body: 'Not sent — tap to retry' },
    });
    expect(getPendingRetry('notif-t1')).toMatchObject({ retryAs: 'reply', text: 'on my way' });
    expect(getPendingRetry('notif-t2')).toMatchObject({ retryAs: 'permission' });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('tapping the body of a failed notification retries with the same text', async () => {
    vi.mocked(delivery.sendBackgroundChatInput)
      .mockResolvedValueOnce('failed')
      .mockResolvedValueOnce('sent');
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'reply',
      userText: 'on my way',
      notification: { request: { identifier: 'notif-3', content: { data: { chatId: 'c1' } } } },
    });
    expect(getPendingRetry('notif-3')).not.toBeNull();

    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'notif-3', content: { data: { chatId: 'c1' } } } },
    });

    expect(delivery.sendBackgroundChatInput).toHaveBeenCalledTimes(2);
    expect(delivery.sendBackgroundChatInput).toHaveBeenLastCalledWith('c1', 'on my way', {
      localId: expect.any(String),
    });
    expect(getPendingRetry('notif-3')).toBeNull();
    expect(Notifications.__getScheduledNotification('notif-3')).toMatchObject({
      content: { body: 'Sent' },
    });
  });

  it('a body tap on an ordinary (non-failed) notification does nothing here', async () => {
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'notif-4', content: { data: { chatId: 'c1' } } } },
    });

    expect(delivery.sendBackgroundChatInput).not.toHaveBeenCalled();
    expect(delivery.sendBackgroundPermissionDecision).not.toHaveBeenCalled();
    expect(Notifications.__getScheduledNotification('notif-4')).toBeUndefined();
  });

  it('Approve dismisses the notification on success', async () => {
    vi.mocked(delivery.sendBackgroundPermissionDecision).mockResolvedValue('sent');
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'approve',
      notification: {
        request: {
          identifier: 'notif-5',
          content: {
            body: WORDS,
            data: {
              chatId: 'c1',
              actions: JSON.stringify({ kind: 'permission', requestId: 'r1' }),
            },
          },
        },
      },
    });

    expect(delivery.sendBackgroundPermissionDecision).toHaveBeenCalledWith(
      'c1',
      'r1',
      'approve',
      WORDS,
    );
    expect(Notifications.__getDismissed()).toContain('notif-5');
  });

  it('an answer the server refuses is not retried: a tap opens the chat', async () => {
    vi.mocked(delivery.sendBackgroundPermissionDecision).mockResolvedValue('refused');
    registerNotificationResponseListener();
    const actions = JSON.stringify({ kind: 'permission', requestId: 'r1' });
    await fireResponse({
      actionIdentifier: 'approve',
      notification: {
        request: {
          identifier: 'notif-f',
          content: { body: 'Forged', data: { chatId: 'c1', actions } },
        },
      },
    });
    expect(getPendingRetry('notif-f')).toBeNull();
    expect(Notifications.__getScheduledNotification('notif-f')).toMatchObject({
      content: { body: 'Open the chat to answer this', data: { chatId: 'c1' } },
    });
  });

  it('Deny that fails to deliver keeps the notification with a retry, and retrying resends deny', async () => {
    vi.mocked(delivery.sendBackgroundPermissionDecision)
      .mockResolvedValueOnce('failed')
      .mockResolvedValueOnce('sent');
    registerNotificationResponseListener();

    const content = {
      body: WORDS,
      data: { chatId: 'c1', actions: JSON.stringify({ kind: 'permission', requestId: 'r1' }) },
    };
    await fireResponse({
      actionIdentifier: 'deny',
      notification: { request: { identifier: 'notif-6', content } },
    });
    expect(getPendingRetry('notif-6')).toMatchObject({ retryAs: 'permission', decision: 'deny' });

    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'notif-6', content } },
    });
    expect(delivery.sendBackgroundPermissionDecision).toHaveBeenLastCalledWith(
      'c1',
      'r1',
      'deny',
      WORDS,
    );
    expect(Notifications.__getDismissed()).toContain('notif-6');
    expect(getPendingRetry('notif-6')).toBeNull();
  });

  it('an option button answers the question and marks Sent', async () => {
    vi.mocked(delivery.sendBackgroundQuestionAnswer).mockResolvedValue('sent');
    registerNotificationResponseListener();

    const actions = {
      kind: 'question',
      requestId: 'r1',
      questionText: 'Which bed?',
      options: ['North', 'South'],
    };
    await fireResponse({
      actionIdentifier: 'option-1',
      notification: {
        request: {
          identifier: 'notif-7',
          content: { body: WORDS, data: { chatId: 'c1', actions: JSON.stringify(actions) } },
        },
      },
    });

    expect(delivery.sendBackgroundQuestionAnswer).toHaveBeenCalledWith(
      'c1',
      'r1',
      'Which bed?',
      'South',
      WORDS,
    );
    expect(Notifications.__getScheduledNotification('notif-7')).toMatchObject({
      content: { body: 'Sent' },
    });
  });

  it('a quickreply button sends its text as a reply', async () => {
    vi.mocked(delivery.sendBackgroundChatInput).mockResolvedValue('sent');
    registerNotificationResponseListener();

    const actions = { kind: 'message', quickReplies: ['Yes', 'Snooze 10 min'] };
    await fireResponse({
      actionIdentifier: 'quickreply-0',
      notification: {
        request: {
          identifier: 'notif-8',
          content: { body: WORDS, data: { chatId: 'c1', actions: JSON.stringify(actions) } },
        },
      },
    });

    expect(delivery.sendBackgroundChatInput).toHaveBeenCalledWith('c1', 'Yes', {
      localId: expect.any(String),
    });
  });

  it('a failed question_answer retries as a question answer, not a plain reply', async () => {
    vi.mocked(delivery.sendBackgroundQuestionAnswer)
      .mockResolvedValueOnce('failed')
      .mockResolvedValueOnce('sent');
    registerNotificationResponseListener();

    const actions = {
      kind: 'question',
      requestId: 'r1',
      questionText: 'Which bed?',
      options: ['North'],
    };
    const content = { body: WORDS, data: { chatId: 'c1', actions: JSON.stringify(actions) } };
    await fireResponse({
      actionIdentifier: 'option-0',
      notification: { request: { identifier: 'notif-9', content } },
    });
    expect(getPendingRetry('notif-9')).toMatchObject({ retryAs: 'question_answer' });

    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'notif-9', content } },
    });
    expect(delivery.sendBackgroundQuestionAnswer).toHaveBeenLastCalledWith(
      'c1',
      'r1',
      'Which bed?',
      'North',
      WORDS,
    );
    expect(delivery.sendBackgroundChatInput).not.toHaveBeenCalled();
    expect(getPendingRetry('notif-9')).toBeNull();
  });

  it('a corrupted on-disk retry map is read as empty rather than thrown', async () => {
    const { store } = await import('../src/lib/credential');
    store().set('patch.notificationRetry.v1', 'not json');
    expect(getPendingRetry('anything')).toBeNull();
  });

  it('a body tap with no pending retry at all is an ordinary open, not a retry', async () => {
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'never-seen', content: { data: { chatId: 'c1' } } } },
    });
    expect(delivery.sendBackgroundChatInput).not.toHaveBeenCalled();
  });

  it('an unrecognised action on a notification with no data at all is ignored, not a crash', async () => {
    registerNotificationResponseListener();

    await fireResponse({
      actionIdentifier: 'something-unknown',
      notification: { request: { identifier: 'notif-10', content: {} } },
    });
    expect(delivery.sendBackgroundChatInput).not.toHaveBeenCalled();
    expect(delivery.sendBackgroundPermissionDecision).not.toHaveBeenCalled();
    expect(delivery.sendBackgroundQuestionAnswer).not.toHaveBeenCalled();
    expect(Notifications.__getScheduledNotification('notif-10')).toBeUndefined();
  });
});
