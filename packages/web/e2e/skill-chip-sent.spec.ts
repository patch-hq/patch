import { test, expect } from '@playwright/test';

// spec/14 § Skill chips in sent messages — every skill a sent message names is
// drawn as a pill with its readable name, wherever it sits in the message, and
// clicking one opens the skill's own file. Only a real browser proves the pill
// sits inline with the words and that the click lands on the right file.

// `chat_skill_sent` (dev-harness.tsx) holds one sent message naming `plant` at
// its start and `tree-history` mid-sentence, on the folder `?fileStub=skill`'s
// stub tree uses, which has `.claude/skills/plant/SKILL.md`.
const CHAT = '/app/dev-harness.html?chat=chat_skill_sent&fileStub=skill';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/skills**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skills: ['plant', 'tree-history'],
        paths: {
          plant: '/home/tom/projects/bus/.claude/skills/plant/SKILL.md',
          'tree-history': '/home/tom/projects/bus/.claude/skills/tree-history/SKILL.md',
        },
        descriptions: { plant: 'Sow what is in season.' },
      }),
    }),
  );
});

test('a skill at the start and one mid-sentence are both named pills, inline with the words', async ({
  page,
}) => {
  await page.goto(CHAT);
  const chips = page.getByTestId('msg-skill-link');
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(0)).toHaveText('Plant');
  await expect(chips.nth(1)).toHaveText('Tree history');
  await expect(chips.nth(0)).toHaveAttribute('title', 'Sow what is in season.');

  // The literal command text is gone from view; the rest of the message stays.
  const bubble = page.locator('.msg-user .content');
  await expect(bubble).not.toContainText('/plant');
  await expect(bubble).toContainText('what is the tree in the garden photo?');

  // Inline: the mid-sentence pill shares a line with the words either side of
  // it rather than breaking onto its own row.
  const pill = await chips.nth(1).boundingBox();
  const box = await bubble.boundingBox();
  expect(pill && box).toBeTruthy();
  expect(pill!.height).toBeLessThan(40);
  expect(pill!.x).toBeGreaterThan(box!.x + 40);

  // Readable size, same as the message text.
  const size = await chips.nth(0).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(size).toBeGreaterThanOrEqual(14);
});

test('clicking a pill opens that skill’s SKILL.md', async ({ page }) => {
  await page.goto(CHAT);
  await expect(page.getByTestId('browse-editor')).toHaveCount(0);
  await page.getByTestId('msg-skill-link').first().click();
  const editor = page.getByTestId('browse-editor');
  await expect(editor).toBeVisible({ timeout: 20_000 });
  await expect(editor).toContainText('SKILL.md');
  await expect(editor).toContainText('Sow what is in season');
});
