// lib/homeActions.ts — a tap on a home-screen widget is sent without the app, the widget is
// told how it ended, and the chats are read again (spec/15 § Home-screen widgets).

import { beforeEach, expect, it, vi } from 'vitest';

const order = vi.hoisted((): string[] => []);
const delivery = vi.hoisted(() => ({
  sendBackgroundChatInput: vi.fn(async () => 'sent'),
  sendBackgroundQuestionAnswer: vi.fn(async () => 'sent'),
  sendBackgroundPermissionDecision: vi.fn(async () => 'sent'),
}));
vi.mock('../src/lib/notificationDelivery', () => delivery);
const actionSettled = vi.hoisted(() => vi.fn(async () => void order.push('settled')));
vi.mock('../src/lib/ready/homeWidgets', () => ({ homeWidgetsModule: () => ({ actionSettled }) }));
const refreshReadySurfaces = vi.hoisted(() => vi.fn(async () => void order.push('refreshed')));
vi.mock('../src/lib/ready/readySurfaces', () => ({ refreshReadySurfaces }));
const dismissChatNotifications = vi.hoisted(() => vi.fn(async () => 1));
vi.mock('../src/lib/chatNotifications', () => ({ dismissChatNotifications }));
vi.mock('react-native', () => ({ AppRegistry: { registerHeadlessTask: vi.fn() } }));

import { performHomeAction } from '../src/lib/homeActions';

const approve = {
  actionId: 'r1/approve',
  by: 'approval',
  chatId: 'c1',
  requestId: 'r1',
  decision: 'approve',
  notice: 'Shop needs you: Permission: Bash · ls',
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
});

it('sends an approval with the words it was given on, then settles and reads the chats again', async () => {
  await performHomeAction(approve);
  expect(delivery.sendBackgroundPermissionDecision).toHaveBeenCalledWith(
    'c1',
    'r1',
    'approve',
    approve.notice,
  );
  expect(actionSettled).toHaveBeenCalledWith('r1/approve', 'sent');
  expect(order).toEqual(['settled', 'refreshed']);
  expect(dismissChatNotifications).toHaveBeenCalledWith('c1');
});

it('sends a reply under its own id, so a retry is not taken twice', async () => {
  await performHomeAction({ actionId: 'home-1', by: 'reply', chatId: 'c1', text: 'yes' });
  expect(delivery.sendBackgroundChatInput).toHaveBeenCalledWith('c1', 'yes', { localId: 'home-1' });
});

it('answers a question by its request', async () => {
  await performHomeAction({
    actionId: 'home-2',
    by: 'question',
    chatId: 'c1',
    text: 'Friday',
    requestId: 'q1',
    questionText: 'Which night?',
    notice: 'n',
  });
  expect(delivery.sendBackgroundQuestionAnswer).toHaveBeenCalledWith(
    'c1',
    'q1',
    'Which night?',
    'Friday',
    'n',
  );
});

it('a refused answer keeps the notification and shows the chats as they now are', async () => {
  delivery.sendBackgroundPermissionDecision.mockResolvedValueOnce('refused');
  await performHomeAction(approve);
  expect(actionSettled).toHaveBeenCalledWith('r1/approve', 'refused');
  expect(dismissChatNotifications).not.toHaveBeenCalled();
  expect(refreshReadySurfaces).toHaveBeenCalled();
});

it.each([
  ['times out', () => Promise.resolve('failed')],
  ['throws', () => Promise.reject(new Error('not linked'))],
])('a send that %s is told to the widget as failed', async (_name, send) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  delivery.sendBackgroundPermissionDecision.mockImplementationOnce(send);
  await performHomeAction(approve);
  expect(actionSettled).toHaveBeenCalledWith('r1/approve', 'failed');
});
