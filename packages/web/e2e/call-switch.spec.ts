import { test, expect, type Page } from '@playwright/test';

// Real-browser e2e (dev harness, real CSS, no backend) for spec/07 § Switching a call's chat: when
// the host moves a call to another chat the call bar says `Switched to <chat>` until that chat is
// ready, and the device holding the call opens the chat the call is on.
const CALL = '/app/dev-harness.html?chat=thread_manager&voice=call';

type Store = { getState(): Record<string, (...args: unknown[]) => void> };

async function act(page: Page, fn: string, ...args: unknown[]) {
  await page.evaluate(
    ([f, a]) => {
      const handle = (window as unknown as Record<string, Store>)['__voiceStore']!;
      handle.getState()[f as string]!(...(a as unknown[]));
    },
    [fn, args] as const,
  );
}

/** The host's next record of the call, now on another chat. */
const moveTo = (page: Page, chatId: string) =>
  act(
    page,
    'applyCallRecord',
    {
      callId: 'harness-call',
      kind: 'agent',
      chatId,
      state: 'live',
      surfaceId: 'harness-self',
      surfaceKind: 'web',
      sessionId: null,
      startedAt: 1,
      rev: 2,
    },
    'harness-self',
  );

test.describe('a call that switches chat', () => {
  test('the bar says Switched to the new chat until it is ready, and the holder opens that chat', async ({
    page,
  }) => {
    await page.goto(CALL);
    const status = page.getByTestId('voice-bar-status');
    await expect(status).toHaveAttribute('data-status', 'Listening');
    await moveTo(page, 'chat_forked');
    await expect(status).toHaveAttribute('data-status', /^Switched to /);
    // The chat's name is readable, not clipped to the slot's width.
    const word = status.locator('.cb-status-word');
    expect(await word.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // The device holding the call is now looking at the chat the call is on.
    await expect(page.getByTestId('voice-bar-chat')).toHaveClass(/here/);
    // The new chat's voice answered and listens again: the notice goes.
    await act(page, 'setCallPhase', 'thinking');
    await act(page, 'setCallPhase', 'listening');
    await expect(status).toHaveAttribute('data-status', 'Listening');
  });
});
