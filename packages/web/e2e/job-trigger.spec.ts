import { test, expect } from '@playwright/test';

// Real-browser e2e for spec/08 § Action, spec/14 § Automations and § Messages not
// from you: a job-spawned chat's first user turn is the job's raw trigger
// prompt/payload, not something the user typed — it renders as one collapsed
// "Automatic · Job fired" row, not a plain user bubble.
// `chat_job_trigger` is seeded in the harness with `jobId` set and a raw
// JSON payload as its first turn.
const JOB_TRIGGER = '/app/dev-harness.html?chat=chat_job_trigger';

test.describe('job trigger turn', () => {
  test('collapsed, it is one "Automatic" row — not a user bubble', async ({ page }) => {
    await page.goto(JOB_TRIGGER);
    const line = page.getByTestId('inbound-row');
    await expect(line).toBeVisible();
    await expect(line.getByTestId('inbound-chip')).toHaveText('Automatic');
    await expect(line.getByTestId('inbound-name')).toHaveText('Job fired');

    // No user bubble for the trigger turn itself — the only `.msg-user` on
    // screen is the later, genuine the user-authored follow-up.
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await expect(page.locator('.msg-user')).toContainText('thanks, keep watching');

    // Furniture, not prose: smaller and quieter than the assistant reply.
    const proseSize = await page
      .locator('.msg-assistant .content')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const lineSize = await line.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(lineSize).toBeLessThan(proseSize);

    // Not the user's bubble fill: the person's own messages are the only green ones.
    const bg = await line.evaluate((el) => getComputedStyle(el).backgroundColor);
    const userBg = await page
      .locator('.msg-user .content')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe(userBg);

    // Nothing of the raw payload is on screen yet.
    await expect(page.getByTestId('inbound-body')).toHaveCount(0);

    // The genuine, later the user-authored turn still renders as a normal bubble.
    await expect(page.getByText('thanks, keep watching')).toBeVisible();
  });

  test('expanding reveals the raw trigger payload', async ({ page }) => {
    await page.goto(JOB_TRIGGER);
    const line = page.getByTestId('inbound-row');
    const toggle = line.getByTestId('inbound-toggle');
    await toggle.click();

    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const detail = line.getByTestId('inbound-body');
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('"route": "36"');
    await expect(detail).toContainText('"etaMinutes": 4');

    // And it closes again.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(line.getByTestId('inbound-body')).toHaveCount(0);
  });
});

// spec/08 § Action, spec/14 § Job trigger turn — a `continue`/`message`
// action's LATER fire into an existing chat is also not something the user typed,
// whichever turn of the chat it lands on. `chat_job_trigger_later_fire` is
// seeded with a genuine the user-authored first turn, then a later turn carrying
// its own `jobTrigger` flag.
const JOB_TRIGGER_LATER_FIRE = '/app/dev-harness.html?chat=chat_job_trigger_later_fire';

test.describe('job trigger turn — a later fire into an existing chat', () => {
  test('the later fire is collapsed furniture too, not a second user bubble', async ({ page }) => {
    await page.goto(JOB_TRIGGER_LATER_FIRE);

    // The genuine first turn is an ordinary bubble.
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await expect(page.locator('.msg-user')).toContainText('watch this bus route for me');

    // The later job fire is the collapsed "Automatic" row, not a second bubble.
    const line = page.getByTestId('inbound-row');
    await expect(line).toBeVisible();
    await expect(line.getByTestId('inbound-name')).toHaveText('Job fired');

    await line.getByTestId('inbound-toggle').click();
    await expect(line.getByTestId('inbound-body')).toContainText('"route": "36"');
  });
});

// Todoist "trigger font is tiny": the trigger and compaction lines sat
// at the 13px legibility floor, a full 4px under the 17px body. Still quieter
// than the reply, but readable.
test('trigger line text is not at the legibility floor', async ({ page }) => {
  await page.goto(JOB_TRIGGER);
  const line = page.getByTestId('inbound-row');
  await expect(line).toBeVisible();
  const size = await line.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(size).toBeGreaterThanOrEqual(15);
});

// A job-started chat opened part-way: the job's own first message is not loaded, so the first
// message that is loaded is the person's. Nothing says it came from the job, so it is theirs.
test("a person's message in a job chat is never drawn as Automatic, whichever is loaded first", async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=chat_job_trigger_unloaded');
  await expect(page.locator('.msg-user')).toContainText('what time is the next one?');
  await expect(page.getByTestId('inbound-row')).toHaveCount(0);
});
