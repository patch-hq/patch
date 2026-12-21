import { test, expect, type Page } from '@playwright/test';

// A question asked while nobody was looking comes back with the chat's history. On the track the chat draws it
// names no branch, so a surface that has not loaded the chat's branches still files it as the chat's own; a
// side branch's question names its branch and goes to the side panel.
const CHAT = 'chat_cache_question';
const HARNESS = `/app/dev-harness.html?chat=${CHAT}&ws=fake`;
const MAIN = `${CHAT}-b0`;

type Store = { getState(): { applyEvent(e: Record<string, unknown>): void } };

const apply = (page: Page, event: Record<string, unknown>): Promise<void> =>
  page.evaluate(
    (e) => (window as unknown as { __store: Store }).__store.getState().applyEvent(e),
    event,
  );

const branches = {
  type: 'chat.branches',
  chatId: CHAT,
  activeBranchId: MAIN,
  branches: [
    { branchId: MAIN, parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 1 },
  ],
};

const question = (branchId?: string): Record<string, unknown> => ({
  type: 'chat.permission_request',
  chatId: CHAT,
  seq: 7,
  requestId: 'req-from-history',
  ...(branchId !== undefined ? { branchId } : {}),
  request: {
    tool: 'AskUserQuestion',
    description: 'Ask the user',
    args: {
      questions: [
        {
          header: 'Library',
          question: 'Which date library should we use?',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'Tree-shakeable.' },
            { label: 'Luxon', description: 'Rich zone handling.' },
          ],
        },
      ],
    },
  },
});

test("a question on the active track is drawn without the chat's branches loaded", async ({
  page,
}) => {
  await page.goto(HARNESS);
  await page.waitForFunction(() => '__store' in window);
  await apply(page, question());
  await expect(page.getByTestId('question-card')).toBeVisible();
});

test('a question on another branch is not drawn in the main transcript', async ({ page }) => {
  await page.goto(HARNESS);
  await page.waitForFunction(() => '__store' in window);
  await apply(page, branches);
  await apply(page, question(`${CHAT}-b1`));
  await expect(page.getByTestId('question-card')).toHaveCount(0);
});
