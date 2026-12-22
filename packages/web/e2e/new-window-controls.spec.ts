import { test, expect } from '@playwright/test';

// spec/05 § Window chrome: a chat opened in its own window boots with the
// sidebar hidden (`?sidebar=hidden`) and the macOS window controls floating
// over its top-left. The tab row is its top row. Nothing in it may sit under the controls.
const HARNESS = '/app/dev-harness.html?chat=thread_manager&sidebar=hidden';
const LIGHTS_RIGHT_EDGE = 70;
const LIGHTS_BOTTOM = 43;

const MANAGER = { kind: 'chat', chatId: 'thread_manager' };
const LAYOUT = {
  v: 4,
  root: { type: 'group', id: 'g1', workspaceId: 'w1' },
  focusedGroupId: 'g1',
  workspaces: [
    {
      id: 'w1',
      subject: MANAGER,
      tabs: [
        { id: 't1', ref: MANAGER },
        { id: 't2', ref: { kind: 'settings' } },
      ],
      activeId: 't1',
    },
  ],
  history: { at: 0, entries: [{ groupId: 'g1', workspaceId: 'w1', tabId: 't1', ref: MANAGER }] },
};

async function openAsNewWindow(page: import('@playwright/test').Page, withTabBar: boolean) {
  await page.addInitScript(
    ([layout, tabbed]) => {
      (window as unknown as { patch: unknown }).patch = { overlayTitleBar: true };
      if (tabbed) localStorage.setItem('patch.layout.v4', JSON.stringify(layout));
    },
    [LAYOUT, withTabBar] as const,
  );
  await page.goto(HARNESS);
  await expect(page.getByTestId('chat-head')).toBeVisible();
}

async function underControls(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(
    ([edge, bottom]) => {
      const out: string[] = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < edge && r.top < bottom) {
          const painted =
            el.matches('button, input, a, svg, [role=button], [role=tab]') ||
            Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim());
          if (painted) out.push(`${el.tagName}.${el.className}`);
        }
      }
      return out;
    },
    [LIGHTS_RIGHT_EDGE, LIGHTS_BOTTOM] as const,
  );
}

test.describe('a chat opened in a new window', () => {
  test('keeps the tab row clear of the window controls', async ({ page }) => {
    await openAsNewWindow(page, false);
    expect(await underControls(page)).toEqual([]);
  });

  test('keeps several tabs clear of the window controls', async ({ page }) => {
    await openAsNewWindow(page, true);
    await expect(page.locator('.tab-row-origin')).toBeVisible();
    await expect(page.locator('.pane-tab')).toHaveCount(2);
    expect(await underControls(page)).toEqual([]);
    const first = (await page.locator('.pane-tab').first().boundingBox())!;
    expect(first.x).toBeGreaterThanOrEqual(LIGHTS_RIGHT_EDGE);
  });
});
