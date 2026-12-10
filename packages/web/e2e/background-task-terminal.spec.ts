import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';
import { shownByGroup } from './support/layout';

// spec/14 § Main chat panel — Status list: clicking a running task
// opens the terminal, as a tab, on that task's live output.
//
// `?ws=fake` is what makes this reachable in the harness: a terminal session
// only reaches `live` once the host answers `patch.terminal.open` with a
// `patch.terminal.ready`, and until it is live nothing can be run in it. The
// fake socket answers that one frame and records everything on `__wsSent`,
// which is how the outbound command is asserted here rather than by mocking
// the module.
const BG = '/app/dev-harness.html?chat=chat_bgtask&ws=fake';

/** The harness seeds two watches, folded; open the list so each has its own row. */
async function openList(page: import('@playwright/test').Page): Promise<void> {
  await page.getByTestId('running-toggle').click();
}

/** Every frame the page has sent, in order. */
async function sent(page: import('@playwright/test').Page): Promise<WireEvent[]> {
  return page.evaluate(() => (window as unknown as { __wsSent: WireEvent[] }).__wsSent);
}

async function inputs(page: import('@playwright/test').Page): Promise<string[]> {
  const frames = await sent(page);
  return frames
    .filter((e): e is Extract<WireEvent, { type: 'patch.terminal.input' }> =>
      Boolean(e && e.type === 'patch.terminal.input'),
    )
    .map((e) => e.data);
}

test.describe('background task → terminal', () => {
  test('clicking a task opens the terminal tab and tails that task output', async ({ page }) => {
    await page.goto(BG);
    await openList(page);
    // Newest first: the diagnosis, then the build.
    const rows = page.getByTestId('running-item');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText('Build web package to compile CSS');
    // The transcript is what is on screen before the click.
    await expect(page.getByTestId('chat-stream')).toBeVisible();

    await rows.nth(1).click();

    // The terminal opens as a tab right after the chat's own.
    await expect(page.getByTestId('terminal-pane')).toBeVisible();
    expect(await shownByGroup(page)).toEqual(['terminal']);

    // The command really went to the shell, with this task's id in it.
    await expect.poll(async () => (await inputs(page)).length).toBe(1);
    const line = (await inputs(page))[0]!;
    expect(line).toContain('/data/chats/chat_bgtask/watch/baiw888mq.output');
    expect(line).toContain('tail -n 200 -f');
    expect(line.endsWith('\n')).toBe(true);

    // And it reads like a typed command: echoed into the scrollback.
    await expect(page.getByTestId('terminal-scroll')).toContainText('❯ tail -n 200 -f');
    await expect(page.getByTestId('terminal-scroll')).toContainText('baiw888mq.output');

    // The shell is on the chat's own host, rooted in the chat's folder.
    const open = (await sent(page)).find((e) => e.type === 'patch.terminal.open');
    expect(open).toMatchObject({ hostId: 'd1', folder: '/home/tom/projects/patch' });
  });

  test('the row is reachable and openable from the keyboard', async ({ page }) => {
    await page.goto(BG);
    await openList(page);
    const row = page.getByTestId('running-item').nth(1);
    await expect(row).toHaveAttribute('aria-label', 'Show Build web package to compile CSS');
    await row.focus();
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('terminal-pane')).toBeVisible();
    await expect.poll(async () => (await inputs(page)).length).toBe(1);
  });

  test('each task opens the terminal on its own output file', async ({ page }) => {
    await page.goto(BG);
    await openList(page);
    const row = page.getByTestId('running-item').nth(0);
    await expect(row).toContainText('Diagnose 25045 test failures');
    await row.click();

    await expect(page.getByTestId('terminal-pane')).toBeVisible();
    await expect.poll(async () => (await inputs(page)).length).toBe(1);
    expect((await inputs(page))[0]).toContain('/data/chats/chat_bgtask/watch/diag-25045.output');
  });

  test('the fold chevron opens and folds the list without opening a terminal', async ({ page }) => {
    await page.goto(BG);
    await openList(page);
    await expect(page.getByTestId('running-list')).toHaveAttribute('data-open', 'true');
    await page.getByTestId('running-toggle').click();
    await expect(page.getByTestId('running-list')).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('terminal-pane')).toHaveCount(0);
    await expect(page.getByTestId('chat-stream')).toBeVisible();
    expect(await inputs(page)).toEqual([]);
    // The folded summary names no single task, so it opens nothing either.
    await page.getByTestId('running-summary').click();
    await expect(page.getByTestId('terminal-pane')).toHaveCount(0);
  });
});
