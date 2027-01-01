import { test, expect, type Page } from '@playwright/test';
import { activeTab } from './support/layout';

// Messages a chat exchanges with other agents are cards in the transcript:
// "Sent to <chat>" for a `patch_send_to` this chat made, "From <chat>" for a
// reply another chat sent back, each with the text and the chat's name opening
// it. Real browser, real CSS, dev harness (no backend). The cards must read as
// cards (bordered, no coloured left-edge accent) and the link must open the chat.

const CHAT = 'chat_md';
const TARGET = 'chat_table'; // "Tea prices" in the harness
const SHOTS = process.env['PATCH_SHOTS_DIR'];

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((ev) => {
    (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
      .getState()
      .applyEvent(ev);
  }, event);
}

async function noLeftAccent(page: Page, testid: string): Promise<void> {
  const style = await page
    .getByTestId(testid)
    .first()
    .evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        left: s.borderLeftWidth,
        right: s.borderRightWidth,
        color: s.borderLeftColor,
        rc: s.borderRightColor,
      };
    });
  expect(style.left).toBe(style.right);
  expect(style.color).toBe(style.rc);
}

test.describe('messages exchanged with other agents', () => {
  test('a patch_send_to is one "Sent to" card that opens the target chat', async ({ page }) => {
    await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
    await emit(page, {
      type: 'chat.tool_call',
      chatId: CHAT,
      tool: 'mcp__patch__patch_send_to',
      callId: 'send-1',
      args: {
        chatId: TARGET,
        message:
          'Could you check the **Assam** price against last week and flag anything over 10%?',
      },
      seq: 9001,
    });
    await emit(page, {
      type: 'chat.tool_result',
      chatId: CHAT,
      tool: 'mcp__patch__patch_send_to',
      callId: 'send-1',
      result: { ok: true, queued: true },
      seq: 9002,
    });
    const card = page.getByTestId('agent-msg-sent');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Sent to');
    await expect(card.getByTestId('agent-msg-link')).toHaveText('Tea prices');
    await expect(card).toContainText('flag anything over 10%');
    await expect(page.getByText('Using patch send to')).toHaveCount(0);
    await noLeftAccent(page, 'agent-msg-sent');
    if (SHOTS) await card.screenshot({ path: `${SHOTS}/sent-to-card.png` });

    await card.getByTestId('agent-msg-link').click();
    // The harness routes in memory: the chat that opened is the one now on screen.
    await expect(activeTab(page)).toHaveText('Tea prices');
    await expect(page.getByTestId('agent-msg-link')).toHaveCount(0);
  });

  test('a message another chat sent here is one collapsed "From" row that opens that chat', async ({
    page,
  }) => {
    await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'user',
      origin: 'machine',
      content: `[from Tea prices; chat ${TARGET}] Assam is up 12% on last week.\n\nDarjeeling and Ceylon are flat.`,
      seq: 9101,
      createdAt: Date.now(),
    });
    const row = page.getByTestId('inbound-row');
    await expect(row).toBeVisible();
    await expect(row.getByTestId('inbound-chip')).toHaveText('From');
    await expect(row.getByTestId('inbound-name')).toHaveText('Tea prices');
    await expect(row).toContainText('Assam is up 12%');
    await expect(row).not.toContainText('[from');
    await expect(row).not.toContainText('Darjeeling');
    // One line while collapsed.
    const toggle = row.getByTestId('inbound-toggle');
    expect((await toggle.boundingBox())!.height).toBeLessThan(48);
    await noLeftAccent(page, 'inbound-row');
    if (SHOTS) await row.screenshot({ path: `${SHOTS}/from-chat-row.png` });

    await toggle.click();
    await expect(row.getByTestId('inbound-body')).toContainText('Darjeeling and Ceylon are flat.');
    await row.getByTestId('inbound-open-chat').click();
    // The harness routes in memory: the chat that opened is the one now on screen.
    await expect(activeTab(page)).toHaveText('Tea prices');
  });

  test('a batch of finished chats is one "Automatic" row, not a line per chat', async ({
    page,
  }) => {
    await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
    for (const [seq, name, reply] of [
      [9301, 'Fix the build', 'The build is green.'],
      [9302, 'Tidy the docs', 'Docs tidied.'],
    ] as const) {
      await emit(page, {
        type: 'chat.note',
        chatId: CHAT,
        seq,
        label: `Finished · ${name}`,
        text: `Chat: x\n\nLast reply:\n${reply}`,
      });
    }
    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'user',
      origin: 'machine',
      content: '2 chats finished in the last 30 min.',
      line: {
        type: 'trigger',
        source: 'finished_chats',
        detail: '2 chats finished in the last 30 min.',
        body: '2 chats finished in the last 30 min.',
      },
      seq: 9303,
      createdAt: Date.now(),
    });
    const row = page.getByTestId('inbound-row');
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('inbound-chip')).toHaveText('Automatic');
    await expect(row.getByTestId('inbound-name')).toHaveText('Chats finished');
    await expect(row).toContainText('Fix the build and Tidy the docs');
    await expect(page.locator('[data-line-type="note"]')).toHaveCount(0);
    await row.getByTestId('inbound-toggle').click();
    await expect(row.getByTestId('inbound-item')).toHaveCount(2);
    await expect(row.getByTestId('inbound-item').first()).toContainText('The build is green.');
    if (SHOTS) await row.screenshot({ path: `${SHOTS}/finished-batch-row.png` });
  });

  test('both directions together, in the transcript', async ({ page }) => {
    await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
    await emit(page, {
      type: 'chat.tool_call',
      chatId: CHAT,
      tool: 'mcp__patch__patch_send_to',
      callId: 'send-2',
      args: { chatId: TARGET, message: 'What did Assam cost last week?' },
      seq: 9201,
    });
    await emit(page, {
      type: 'chat.tool_result',
      chatId: CHAT,
      tool: 'mcp__patch__patch_send_to',
      callId: 'send-2',
      result: { ok: true, queued: true },
      seq: 9202,
    });
    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'user',
      origin: 'machine',
      content: `[from Tea prices; chat ${TARGET}] £4.20 per 100g.`,
      seq: 9203,
      createdAt: Date.now(),
    });
    await expect(page.getByTestId('agent-msg-sent')).toBeVisible();
    await expect(page.getByTestId('inbound-row')).toBeVisible();
    if (SHOTS) {
      await page.getByTestId('inbound-row').scrollIntoViewIfNeeded();
      await page.getByTestId('chat-stream').screenshot({ path: `${SHOTS}/both-cards.png` });
    }
  });
});
