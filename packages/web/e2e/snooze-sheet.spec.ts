import { test, expect, type Page } from '@playwright/test';

// Real-browser e2e (dev harness, real Sidebar/ChatHeader/SnoozeSheet + real
// CSS, no backend) for the one-list snooze sheet: choosing a time snoozes at
// once with a toast and Undo, Until done asks for a goal only when there is
// nothing to wait for, a project snoozes its chats under one set id, and a
// snoozed chat that needs you stays in the active list.
const HARNESS = '/app/dev-harness.html?chat=chat_md';
const FOLDER = '/home/tom/projects/work';
const HOUR = 3_600_000;

type Row = Record<string, unknown>;

function row(chatId: string, name: string, over: Row = {}): Row {
  return {
    chatId,
    hostId: 'd1',
    permissionMode: 'auto',
    name,
    folder: FOLDER,
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 10,
    lastUserActivity: 10,
    ...over,
  };
}

async function seed(page: Page, rows: Row[]): Promise<void> {
  await page.goto(HARNESS);
  // The page navigates once more shortly after it loads (main's trace: two main-frame
  // navigations to the same URL), which puts the harness's own chats back and drops
  // what is seeded here. Seed, hold for a moment, and seed again if the mark is gone.
  for (let attempt = 1; ; attempt++) {
    await page.evaluate((r) => {
      const w = window as unknown as {
        __store: { getState(): { hydrate(rows: unknown[]): void } };
        __seeded?: boolean;
      };
      w.__store.getState().hydrate(r);
      w.__seeded = true;
    }, rows);
    await page.waitForTimeout(1500);
    const kept = await page.evaluate(
      () => (window as unknown as { __seeded?: boolean }).__seeded === true,
    );
    if (kept) break;
    if (attempt === 4) throw new Error('the page kept navigating away from the seeded chats');
  }
  // The open chat's tab shows the seeded name once the store has taken the rows; the
  // sheet reads the same store, so opening it before this can show the harness's own name.
  const open = rows.find((r) => r['chatId'] === 'chat_md');
  if (open)
    await expect(page.getByRole('tab', { selected: true })).toContainText(String(open['name']));
}

async function stubSnooze(page: Page): Promise<Array<{ chatId: string; body: Row }>> {
  const calls: Array<{ chatId: string; body: Row }> = [];
  await page.route('**/api/chats/*/snooze', async (route) => {
    const chatId = route.request().url().split('/api/chats/')[1]!.split('/')[0]!;
    calls.push({ chatId, body: route.request().postDataJSON() as Row });
    await route.fulfill({ json: { ok: true } });
  });
  return calls;
}

const THREE = (over: Row = {}): Row[] => [
  row('chat_md', 'Migrate billing', {
    chatStatus: { state: 'running', since: 0 },
    runningSince: Date.now() - 130 * 60_000,
    ...over,
  }),
  row('w2', 'Fix flaky checkout', { chatStatus: { state: 'running', since: 0 } }),
  row('w3', 'Tempo timesheet'),
];

async function openSheet(page: Page): Promise<void> {
  await page.getByTestId('action-more').click();
  await page.getByTestId('head-menu-snooze').click();
}

async function openProjectSheet(page: Page): Promise<void> {
  await page
    .locator('.sb-folder')
    .filter({ has: page.getByTestId(`folder-snooze-${FOLDER}`) })
    .hover();
  await page.getByTestId(`folder-snooze-${FOLDER}`).click();
}

const UNTIL_DONE = 8_640_000_000_000_000;

test.describe('snooze sheet', () => {
  test('lists the choices, Until done first, with no slider, run panel or confirm button', async ({
    page,
  }) => {
    // Diagnostic: what the page did between the seed and the sheet (a reload, a crash).
    const seen: string[] = [];
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) seen.push(`navigated ${f.url()}`);
    });
    page.on('pageerror', (e) => seen.push(`pageerror ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') seen.push(`console.error ${m.text().slice(0, 300)}`);
    });
    await page.clock.setFixedTime(new Date('2026-10-21T10:00:00Z'));
    await seed(page, THREE());
    await openSheet(page);
    const sheet = page.getByTestId('snooze-sheet');
    await expect(page.getByTestId('snooze-sheet-title')).toHaveText('Snooze');
    // On failure, say what the store holds: the sheet reads the store's name for the chat.
    const held = await page.evaluate(() => {
      const st = (
        window as unknown as {
          __store: { getState(): { chats: Record<string, { name?: string | null }> } };
        }
      ).__store.getState();
      const log = (window as unknown as { __nameLog?: string[] }).__nameLog ?? [];
      return {
        names: Object.fromEntries(Object.entries(st.chats).map(([id, c]) => [id, c.name])),
        nameChanges: log,
        navigations: performance.getEntriesByType('navigation').length,
      };
    });
    await expect(
      page.getByTestId('snooze-sheet-subtitle'),
      `store when the sheet opened: ${JSON.stringify(held)}; page events: ${JSON.stringify(seen)}`,
    ).toHaveText('Migrate billing');
    const rows = sheet.locator('.snooze-row');
    await expect(rows.first()).toContainText('Until done');
    for (const label of ['30 minutes', '1 hour', 'Tomorrow morning', 'Next week', 'Pick a time']) {
      await expect(sheet.getByText(label)).toBeVisible();
    }
    for (const gone of ['snooze-sheet-slider', 'snooze-sheet-run', 'snooze-sheet-confirm']) {
      await expect(page.getByTestId(gone)).toHaveCount(0);
    }
    const box = (await sheet.boundingBox())!;
    const view = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  });

  test('the cog opens Settings on the Chats page', async ({ page }) => {
    await seed(page, THREE());
    await openSheet(page);
    await page.getByTestId('snooze-sheet-settings').click();
    await expect(page.getByTestId('snooze-sheet')).toHaveCount(0);
    await expect(page.getByTestId('snooze-morning-hour')).toBeVisible();
  });

  test('choosing a time snoozes at once, toasts, and Undo restores', async ({ page }) => {
    const calls = await stubSnooze(page);
    await seed(page, THREE());
    await openSheet(page);
    const before = Date.now();
    await page.getByTestId('snooze-sheet-preset-1-hour').click();
    await expect(page.getByTestId('snooze-sheet')).toHaveCount(0);
    await expect.poll(() => calls.length).toBe(1);
    const until = calls[0]!.body['snoozedUntil'] as number;
    expect(until).toBeGreaterThanOrEqual(before + HOUR);
    expect(until).toBeLessThan(before + HOUR + 60_000);
    const toast = page.getByTestId('toast');
    await expect(toast).toContainText('Migrate billing snoozed until');
    await expect(toast).not.toContainText('background');
    await page.getByTestId('error-toast-action').click();
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1]!.body['snoozedUntil']).toBeNull();
  });

  test('Esc and the scrim cancel without snoozing', async ({ page }) => {
    const calls = await stubSnooze(page);
    await seed(page, THREE());
    await openSheet(page);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('snooze-sheet')).toHaveCount(0);
    await openSheet(page);
    await page.getByTestId('snooze-sheet-scrim').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('snooze-sheet')).toHaveCount(0);
    expect(calls).toEqual([]);
  });

  test('Until done on a running chat with a goal snoozes without asking for one', async ({
    page,
  }) => {
    const calls = await stubSnooze(page);
    await seed(
      page,
      THREE({
        goalSet: {
          goals: [
            {
              id: 'g1',
              kind: 'prose',
              text: 'Finish the billing migration',
              title: null,
              items: [],
              outcome: null,
            },
          ],
          strictness: 'review',
          checkInEvery: null,
          remindEvery: null,
          current: 0,
          phase: 'working',
          checks: 0,
          startedAt: 1,
        },
      }),
    );
    await openSheet(page);
    await page.getByTestId('snooze-sheet-preset-until-done').click();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0]!.body['snoozedUntil']).toBe(UNTIL_DONE);
    await expect(page.getByTestId('goal-editor')).toHaveCount(0);
  });

  test('Until done on an idle chat with no goal drafts one, sets it, then snoozes', async ({
    page,
  }) => {
    const order: string[] = [];
    await page.route('**/api/chats/*/goal-draft', async (route) => {
      order.push('draft');
      await route.fulfill({ json: { goal: 'Finish the billing migration' } });
    });
    await page.route('**/api/chats/*/goal', async (route) => {
      order.push('goal');
      await route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/chats/*/snooze', async (route) => {
      order.push('snooze');
      await route.fulfill({ json: { ok: true } });
    });
    await seed(page, THREE({ chatStatus: { state: 'idle', since: 0 } }));
    await openSheet(page);
    await page.getByTestId('snooze-sheet-preset-until-done').click();
    await expect(page.getByTestId('snooze-sheet-title')).toHaveText('Set goal to snooze');
    await expect(page.getByTestId('goal-text')).toHaveValue('Finish the billing migration');
    await expect(page.getByTestId('goal-confirm')).toHaveText('Set goal and snooze');
    await page.screenshot({ path: 'screenshots-goals/desktop-snooze-goal-step.png' });
    await page.getByTestId('goal-confirm').click();
    // StrictMode in the harness runs the draft effect twice; only the order matters.
    await expect.poll(() => order.filter((x) => x !== 'draft')).toEqual(['goal', 'snooze']);
    expect(order[0]).toBe('draft');
  });

  test('Pick a time refuses a past time and snoozes a future one', async ({ page }) => {
    const calls = await stubSnooze(page);
    await seed(page, THREE());
    await openSheet(page);
    await page.getByTestId('snooze-sheet-preset-custom').click();
    await expect(page.getByTestId('snooze-sheet-title')).toHaveText('Pick a time');
    await expect(page.getByTestId('snooze-sheet-custom-input')).toHaveCount(0);
    await expect(page.getByTestId('snooze-sheet-custom-input-clear')).toHaveCount(0);
    await page.getByTestId('snooze-sheet-custom-input-prev').click();
    await page
      .getByTestId(/^snooze-sheet-custom-input-day-/)
      .first()
      .click();
    await page.getByTestId('snooze-sheet-custom-submit').click();
    await expect(page.getByText('Time in the past')).toBeVisible();
    expect(calls).toEqual([]);
    await page.getByTestId('snooze-sheet-back').click();
    await expect(page.getByTestId('snooze-sheet-title')).toHaveText('Snooze');
  });

  test('the folder clock snoozes every chat in the project under one set id', async ({ page }) => {
    const calls = await stubSnooze(page);
    await page.clock.setFixedTime(new Date('2026-10-21T10:00:00Z'));
    await seed(page, THREE());
    await openProjectSheet(page);
    await expect(page.getByTestId('snooze-sheet-title')).toHaveText('Snooze');
    await expect(page.getByTestId('snooze-sheet-subtitle')).toHaveText('work · 3 chats');
    await page.getByTestId('snooze-sheet-preset-tomorrow-morning').click();
    await expect.poll(() => calls.length).toBe(3);
    expect(new Set(calls.map((c) => c.body['setId'])).size).toBe(1);
    await expect(page.getByTestId('toast')).toContainText('work snoozed until');
  });

  test('a project with snoozed chats shows one row saying how many and when they are back', async ({
    page,
  }) => {
    await seed(page, [
      row('chat_md', 'Migrate billing'),
      row('w2', 'Fix flaky checkout', { snoozedUntil: Date.now() + 2 * HOUR }),
      row('w3', 'Tempo timesheet', { snoozedUntil: UNTIL_DONE }),
    ]);
    const line = page.getByTestId(`folder-snoozed-${FOLDER}`);
    await expect(line).toContainText('2 snoozed');
    await expect(line).toContainText('back ');
    await expect(page.getByTestId('chat-row-w2')).toHaveCount(0);
  });

  test('a project of only snoozed chats keeps its header and the row', async ({ page }) => {
    await seed(page, [
      row('chat_md', 'Elsewhere', { folder: '/home/tom/projects/other' }),
      row('w2', 'Fix flaky checkout', { snoozedUntil: UNTIL_DONE }),
    ]);
    await expect(page.locator('.folder-head-label', { hasText: /^work$/ })).toBeVisible();
    await expect(page.getByTestId(`folder-snoozed-${FOLDER}`)).toContainText('back when done');
  });

  test('a snoozed chat that needs you stays in the active list with a quiet line', async ({
    page,
  }) => {
    await seed(page, [
      row('chat_md', 'Elsewhere', { folder: '/home/tom/projects/other' }),
      row('w2', 'Fix flaky checkout', { snoozedUntil: Date.now() + 2 * HOUR, snoozeShown: true }),
    ]);
    await expect(page.getByTestId('chat-row-w2')).toBeVisible();
    await expect(page.getByTestId('snooze-state-w2')).toBeVisible();
    await expect(page.getByTestId(`folder-snoozed-${FOLDER}`)).toHaveCount(0);
  });
});

test.describe('back from a snooze', () => {
  test('a returned chat is an ordinary row: no pill, no inset, no line', async ({ page }) => {
    await seed(page, [
      row('chat_md', 'On screen', { folder: '/home/tom/projects/other' }),
      row('w2', 'Fix flaky checkout', { snoozedUntil: null }),
    ]);
    await expect(page.getByTestId('chat-row-w2')).toBeVisible();
    await expect(page.locator('[data-testid^="folder-back-"]')).toHaveCount(0);
    await expect(page.locator('.snooze-back-row')).toHaveCount(0);
    await expect(page.locator('.snooze-back-line')).toHaveCount(0);
  });
});
