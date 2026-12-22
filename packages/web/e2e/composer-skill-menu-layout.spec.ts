import { test, expect } from '@playwright/test';

// spec/14 § Skill autocomplete — the composer's `/` list is full width, each row
// shows its description wrapped, and the full preview (rest of the frontmatter
// ) lives on the skill chip hover popover.

const CHAT = '/app/dev-harness.html?chat=chat_skill';

async function stubSkillsApi(
  page: import('@playwright/test').Page,
  skills: {
    skills: string[];
    paths?: Record<string, string>;
    descriptions?: Record<string, string>;
    frontmatter?: Record<string, Record<string, string>>;
  },
): Promise<void> {
  await page.route('**/api/skills**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ paths: {}, descriptions: {}, frontmatter: {}, ...skills }),
    }),
  );
}

test.describe('composer skill menu', () => {
  test('the list spans the composer and wraps a long description; the chip preview shows the frontmatter', async ({
    page,
  }) => {
    const long =
      'Sow what is in season, and keep going with a much longer description that has to wrap onto several lines rather than being cut off.';
    await stubSkillsApi(page, {
      skills: ['plant'],
      paths: { plant: '/home/tom/projects/bus/.claude/skills/plant/SKILL.md' },
      descriptions: { plant: long },
      frontmatter: { plant: { name: 'plant', description: long, 'user-invocable': 'true' } },
    });
    await page.goto(CHAT);

    const input = page.getByTestId('composer-input');
    await input.fill('/plant');
    const option = page.getByTestId('composer-skill-option-plant');
    await expect(option).toBeVisible();
    const desc = option.locator('.composer-skill-desc');
    await expect(desc).toHaveText(long);
    await expect(page.getByTestId('composer-skill-preview')).toHaveCount(0);

    const menuBox = (await page.getByTestId('composer-skill-menu').boundingBox())!;
    const inputBox = (await input.boundingBox())!;
    expect(menuBox.width).toBeGreaterThanOrEqual(inputBox.width - 2);
    // Wrapped, not truncated: the text is taller than one line.
    expect((await desc.boundingBox())!.height).toBeGreaterThan(24);

    await input.fill('see /plant ');
    await page.getByTestId('composer-chip').hover();
    await expect(page.getByTestId('composer-skill-preview')).toContainText('user-invocable');
  });

  test('a skill with no description shows no description line', async ({ page }) => {
    await stubSkillsApi(page, {
      skills: ['plant'],
      paths: { plant: '/home/tom/projects/bus/.claude/skills/plant/SKILL.md' },
    });
    await page.goto(CHAT);
    await page.getByTestId('composer-input').fill('/plant');
    const option = page.getByTestId('composer-skill-option-plant');
    await expect(option).toBeVisible();
    await expect(option.locator('.composer-skill-desc')).toHaveCount(0);
  });

  test('at phone width the list fills the width and stays inside the screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await stubSkillsApi(page, {
      skills: ['plant'],
      paths: { plant: '/home/tom/projects/bus/.claude/skills/plant/SKILL.md' },
      descriptions: { plant: 'Sow what is in season.' },
    });
    await page.goto(CHAT);
    const input = page.getByTestId('composer-input');
    await input.fill('/plant');
    const box = (await page.getByTestId('composer-skill-menu').boundingBox())!;
    const inputBox = (await input.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.width).toBeGreaterThanOrEqual(inputBox.width - 2);
  });
});
