import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/12 § Offline — when the host↔server link drops mid-turn the server raises
// a `daemon_unavailable` chat.error so the spinner unsticks. It is a state the
// status line says, never a line in the transcript; a REAL turn failure still is.
const HARNESS = '/app/dev-harness.html?chat=chat_daemon_blip';
const CHAT_ID = 'chat_daemon_blip';

function applyEvent(page: import('@playwright/test').Page, event: WireEvent) {
  return page.evaluate(
    (e) => {
      const store = (
        window as unknown as {
          __store: { getState: () => { applyEvent: (ev: Record<string, unknown>) => void } };
        }
      ).__store;
      store.getState().applyEvent(e);
    },
    event as unknown as WireEvent,
  );
}

function chatState(state: string): WireEvent {
  return {
    type: 'chat.state',
    chatId: CHAT_ID,
    hostId: 'd1',
    permissionMode: 'auto',
    chatStatus: { state, since: 0 },
    lastUpdated: Date.now(),
    lastActivityAt: Date.now(),
  } as unknown as WireEvent;
}

/** What ws-hub fans out on `host.offline` for an in-flight chat. */
async function deliverBlip(page: import('@playwright/test').Page) {
  await applyEvent(page, {
    type: 'chat.message',
    chatId: CHAT_ID,
    role: 'user',
    content: 'add a config file',
    seq: 0,
  } as WireEvent);
  await applyEvent(page, chatState('running'));
  // The error must land while the chat is NOT running: a transient card that
  // arrives after a fresh `running` is the host and server streams crossing, and
  // the store deliberately drops it (chatStore `chat.error`).
  await applyEvent(page, chatState('failed'));
  await applyEvent(page, {
    type: 'chat.error',
    chatId: CHAT_ID,
    error: {
      code: 'daemon_unavailable',
      message: 'Connection to the host was lost. Message will resend.',
    },
  } as WireEvent);
}

test.describe('a lost host connection is not a transcript line', () => {
  test('the interrupted turn draws no notice: the message stays, nothing is added', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await deliverBlip(page);
    await expect(page.getByText('add a config file')).toBeVisible();
    await expect(page.getByTestId('turn-error')).toHaveCount(0);
    await expect(page.getByTestId('host-connection-lost')).toHaveCount(0);
  });

  test('a real turn failure survives the chat going running again', async ({ page }) => {
    await page.goto(HARNESS);
    await applyEvent(page, {
      type: 'chat.error',
      chatId: CHAT_ID,
      error: { code: 'claude_oauth_missing', message: 'No Claude credential on this host.' },
      seq: 1,
    } as WireEvent);
    await expect(page.getByTestId('turn-error')).toHaveCount(1);

    await applyEvent(page, chatState('running'));

    await expect(page.getByTestId('turn-error')).toHaveCount(1);
    await expect(page.getByTestId('turn-error').locator('.turn-error-code')).toHaveText(
      'claude_oauth_missing',
    );
  });
});
