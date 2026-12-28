import { test, expect } from '@playwright/test';

// Real-browser round trip for the sidebar collapse chevron (Todoist, App
// Updates: "allow the sidebar to collapse, add chevron"; spec/14 § Sidebar
// §1, § Layout — desktop). The keyboard shortcut (⌘/) already toggled
// `sidebarCollapsed` — AppShell.test.tsx covers that — this proves the two
// visible chevrons that do the same thing by click: the sidebar's own `‹`
// collapse button, and the fixed `›` that appears at the shell's left edge
// once collapsed (Sidebar unmounts entirely, so it can't hold its own
// re-expand control).

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('the collapse chevron hides the sidebar and the expand chevron brings it back', async ({
  page,
}) => {
  await page.goto(HARNESS);
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByTestId('sidebar-expand')).toHaveCount(0);

  await page.getByTestId('sidebar-collapse').click();
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-expand')).toBeVisible();

  await page.getByTestId('sidebar-expand').click();
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByTestId('sidebar-expand')).toHaveCount(0);
});
