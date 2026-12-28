import { test, expect } from '@playwright/test';

// spec/14 § Skill autocomplete — a completed `/<skill>` becomes a chip
// anywhere in the message, with the same preview the `/` list shows (Patch
// Updates: "patch skill becomes a chip anywhere in the composer, with
// preview").

const CHAT = '/app/dev-harness.html?chat=chat_skill';

async function stubSkillsApi(page: import('@playwright/test').Page): Promise<void> {
  await page.route('**/api/skills**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skills: ['plant'],
        paths: { plant: '/home/tom/projects/bus/.claude/skills/plant/SKILL.md' },
        descriptions: { plant: 'Sow what is in season.' },
        frontmatter: {
          plant: { name: 'plant', description: 'Sow what is in season.', 'user-invocable': 'true' },
        },
      }),
    }),
  );
}

test.describe('composer skill chip', () => {
  test('mid-message `/` opens the list, and completing it makes a chip', async ({ page }) => {
    await stubSkillsApi(page);
    await page.goto(CHAT);

    const input = page.getByTestId('composer-input');
    await input.fill('please run /pl');
    await expect(page.getByTestId('composer-skill-option-plant')).toBeVisible();

    await page.getByTestId('composer-skill-option-plant').click();
    await expect(input).toHaveValue('please run /plant ');

    const chip = page.getByTestId('composer-chip');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveText('/plant');
  });

  test('Backspace right after a chip removes the whole thing in one press', async ({ page }) => {
    await stubSkillsApi(page);
    await page.goto(CHAT);

    const input = page.getByTestId('composer-input');
    await input.fill('run /plant now');
    await expect(page.getByTestId('composer-chip')).toBeVisible();

    // Land the caret right after the chip's trailing space (before "now").
    await input.click();
    await input.press('Home');
    for (let i = 0; i < 'run /plant '.length; i++) await input.press('ArrowRight');
    await input.press('Backspace');

    await expect(input).toHaveValue('run now');
    await expect(page.getByTestId('composer-chip')).toHaveCount(0);
  });

  test('a chip already in the draft survives a reload', async ({ page }) => {
    await stubSkillsApi(page);
    await page.goto(CHAT);

    const input = page.getByTestId('composer-input');
    await input.fill('remember to /plant later');
    await expect(page.getByTestId('composer-chip')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('composer-input')).toHaveValue('remember to /plant later');
    await expect(page.getByTestId('composer-chip')).toBeVisible();
  });
});
