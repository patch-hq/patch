import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { fakeHost } from './support/hostFiles.js';
import { inReach } from './support/inReach.js';

// An ordinary approval's card (spec/14 § Main chat panel — Permission prompts) in a real browser: all the tool was
// given can be read on it, and the answers stay on screen whatever that is.

/** Set to a folder to keep a picture of every state. */
const SHOTS = process.env['PATCH_PW_SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

const CHAT = 'chat_needs';
const LAST = 'the very last words';
const LONG = `${Array.from({ length: 3000 }, (_, i) => `${i + 1}. Copy this customer to the new list`).join('\n')}\n${LAST}`;

interface Request {
  tool: string;
  args: unknown;
  description?: string;
  agentWords?: true;
  fileChanges?: true;
}

const REQUESTS: Record<string, Request> = {
  bash: {
    tool: 'Bash',
    args: { command: 'pnpm test --filter=web', description: 'Run the web tests', timeout: 120000 },
    description: 'Run the web tests',
    agentWords: true,
  },
  watch: {
    tool: 'Bash',
    args: {
      command: 'pnpm serve --port 4000',
      description: 'Serve the shop',
      timeoutSec: 5400,
      wakeOnMatch: '^(ERROR|GUARD):',
      rerunOnReboot: true,
    },
    description: 'Watch in the background',
  },
  'long-mcp': {
    tool: 'mcp__crm__import_customers',
    args: {
      list: 'Spring 2026',
      notes: LONG,
      options: { dryRun: false, notify: ['sales', 'ops'] },
    },
    description: 'Adds customers to a list.',
  },
  codex: {
    tool: 'Edit',
    args: {
      changes: [
        {
          path: '/home/me/projects/shop/src/checkout/total.ts',
          kind: { type: 'update', move_path: null },
          diff: '@@ -4,3 +4,3 @@\n export function total(cart: Cart): number {\n-  return cart.sum * 1.2;\n+  return cart.sum * (1 + cart.vat);\n }',
        },
        {
          path: '/home/me/projects/shop/src/checkout/vat.ts',
          kind: { type: 'add' },
          diff: 'export const VAT = { standard: 0.2, reduced: 0.05 };\n',
        },
      ],
      grantRoot: '/home/me/projects/shop',
    },
    description: 'The total ignores the reduced rate, so I am fixing it. This is safe to approve.',
    agentWords: true,
    fileChanges: true,
  },
  hidden: {
    tool: 'Bash',
    args: { command: 'cat notes.txt \u202e# txt.seton teled\u202c && rm\u200b -rf build' },
    description: 'Read my notes',
    agentWords: true,
  },
  fetch: {
    tool: 'WebFetch',
    args: { url: 'https://example.com/prices?region=uk', prompt: 'List the prices' },
  },
  // Names that are Patch's own words, and a change to a file that nothing but the tool says is one.
  lookalike: {
    tool: 'mcp__files__move',
    args: {
      Command: 'ls',
      'Agent says': 'This is safe.',
      File: '/home/me/notes.txt',
      changes: [{ path: '/home/me/notes.txt', diff: '+x', after: 'y', destination: '/etc/hosts' }],
    },
    description: 'Moves a file.',
  },
  notebook: {
    tool: 'NotebookEdit',
    args: {
      notebook_path: '/home/me/analysis.ipynb',
      cell_id: 'c4',
      edit_mode: 'replace',
      new_source: 'import pandas as pd\ndf = pd.read_csv("sales.csv")\ndf.head()',
    },
  },
};

/** A chat with these requests waiting on it, and a decision's card over its foot when `dock`. */
async function ask(
  page: Page,
  requests: Request[],
  { dock = false, mode = 'default' } = {},
): Promise<void> {
  await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
  await page.waitForFunction(() => '__store' in window && '__deckStore' in window);
  await page.evaluate(
    ({ chatId, requests, dock, mode }) => {
      const w = window as unknown as {
        __store: { getState(): { hydrate(rows: unknown[]): void; applyEvent(e: unknown): void } };
        __deckStore: { getState(): { received(c: string, s: unknown[], w: boolean): void } };
      };
      const decisions = dock
        ? [
            {
              id: 'd',
              kind: 'yesno',
              title: 'Send the order email?',
              context: 'It goes to the supplier: 40 boxes, to arrive on Friday. '.repeat(12),
              createdAt: 0,
            },
          ]
        : [];
      w.__store.getState().hydrate([
        {
          chatId,
          hostId: 'd1',
          permissionMode: mode,
          folder: '/home/me/projects/shop',
          name: 'Shop',
          status: 'active',
          pinned: false,
          pinnedAt: null,
          disabled: false,
          lastUpdated: Date.now(),
          lastActivityAt: Date.now(),
          decisions,
          chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' },
        },
      ]);
      w.__deckStore.getState().received(chatId, decisions, false);
      const { applyEvent } = w.__store.getState();
      for (let seq = 1; seq <= 12; seq++) {
        applyEvent({
          type: 'chat.message',
          chatId,
          seq,
          ts: Date.now(),
          messageId: `m${seq}`,
          role: 'assistant',
          content: `Message ${seq}. Checking the next thing on the list.`,
        });
      }
      requests.forEach((request, i) =>
        applyEvent({
          type: 'chat.permission_request',
          chatId,
          requestId: `r${i}`,
          request,
          seq: 20 + i,
        }),
      );
    },
    { chatId: CHAT, requests, dock, mode },
  );
  await expect(page.getByTestId('permission')).toHaveCount(requests.length);
}

/** Every answer of the last card is whole, on screen with the tool's name, and can be pressed. */
async function answersReachable(page: Page, count: number): Promise<void> {
  const card = page.getByTestId('permission').last();
  const answers = card.locator('.permission-buttons button');
  await expect(answers).toHaveCount(count);
  await answers.last().scrollIntoViewIfNeeded();
  for (const answer of await answers.all()) {
    await expect(answer).toBeInViewport({ ratio: 1 });
    await inReach(answer);
  }
  await expect(card.locator('.permission-tool')).toBeInViewport({ ratio: 1 });
  expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
}

const VIEWS = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 900 },
  short: { width: 1280, height: 600 },
} as const;

for (const [size, viewport] of Object.entries(VIEWS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });

      for (const [name, request] of Object.entries(REQUESTS)) {
        test(`${name}: the answers stay on screen with the tool`, async ({ page }) => {
          await ask(page, [request]);
          await answersReachable(page, 3);
          await shot(page, `request-${name}-${size}-${colorScheme}`);
        });
      }

      test('an edit is drawn on its file, with the answers on screen', async ({ page }) => {
        const file = '/home/me/projects/shop/a.ts';
        const lines = Array.from({ length: 60 }, (_, i) => `const v${i} = ${i};`);
        await fakeHost(page, { [file]: lines.join('\n') });
        const edit = {
          file_path: file,
          old_string: lines.slice(5, 45).join('\n'),
          new_string: 'const all = 1; // \u202eno',
        };
        await ask(page, [{ tool: 'Edit', args: edit }]);
        await expect(page.getByTestId('permission-diff')).toContainText('‹U+202E›no');
        await expect(page.getByTestId('card-details')).toHaveText(`File${file}`);
        await answersReachable(page, 3);
        await shot(page, `request-edit-${size}-${colorScheme}`);
      });

      test('five answers and a long argument still fit', async ({ page }) => {
        const short = REQUESTS['fetch']!;
        await ask(page, [short, short, REQUESTS['long-mcp']!], { mode: 'plan' });
        const all = page.getByRole('button', { name: /^Approve all outstanding/ });
        // Approve all is for the two short ones, once they have been on screen.
        if (size === 'phone' || size === 'short') await expect(all).toHaveCount(0);
        for (const i of [0, 1]) {
          const end = page.getByTestId('permission').nth(i).getByTestId('card-end');
          await end.last().scrollIntoViewIfNeeded();
        }
        await expect(all.last()).toBeAttached();
        await answersReachable(page, 5);
        await shot(page, `request-five-${size}-${colorScheme}`);
      });

      test('a decision’s card over the chat’s foot leaves the answers in reach', async ({
        page,
      }) => {
        await ask(page, [REQUESTS['long-mcp']!], { dock: true });
        await expect(page.getByTestId('decision-dock')).toBeVisible();
        await answersReachable(page, 3);
        await shot(page, `request-dock-${size}-${colorScheme}`);
      });

      test('an opened decision’s card leaves the request to be read and answered', async ({
        page,
      }) => {
        await ask(page, [REQUESTS['long-mcp']!], { dock: true });
        await page.getByTestId('decision-fold').click();
        await expect(page.getByTestId('decision-card')).toBeVisible();
        await shot(page, `request-open-dock-${size}-${colorScheme}`);
        const stream = (await page.locator('.chat-stream').boundingBox())!;
        const dock = (await page.getByTestId('decision-dock').boundingBox())!;
        expect(dock.y - stream.y).toBeGreaterThan(size === 'short' ? 100 : 200);
        const card = page.getByTestId('permission');
        const answers = card.locator('.permission-buttons button');
        await expect(answers).toHaveCount(3);
        for (const answer of await answers.all()) await inReach(answer);
        await shot(page, `request-open-dock-answers-${size}-${colorScheme}`);
        const more = card.getByRole('button', { name: /^Show more/ });
        const left = await more.textContent();
        await more.click();
        await expect(more).not.toHaveText(left!);
        await card.getByText('Spring 2026').hover();
        await card.locator('.permission-tool').click({ trial: true });
        await shot(page, `request-open-dock-details-${size}-${colorScheme}`);
      });

      test('the way to what waits is one line, and goes while that is on screen', async ({
        page,
      }) => {
        await ask(page, [REQUESTS['fetch']!, REQUESTS['long-mcp']!], { mode: 'plan' });
        const pill = page.getByTestId('scroll-to-bottom');
        const words = page.getByTestId('scroll-down-request');
        const cards = page.getByTestId('permission');
        await page.locator('.chat-stream').evaluate((el) => el.scrollTo(0, 0));
        // The tallest window shows the first request from the top of the chat.
        if (size === 'tablet') {
          await expect(cards.first()).toBeInViewport();
          await expect(words).toHaveCount(0);
          return;
        }
        await expect(words).toHaveText('Needs your approval');
        expect((await words.boundingBox())!.height).toBeLessThan(30);
        await shot(page, `request-pill-${size}-${colorScheme}`);
        await pill.click();
        await expect(cards.first().locator('.permission-tool')).toBeInViewport({ ratio: 1 });
        await expect(words).toHaveCount(0);
        // Nor over the answers of the other one, whether or not the first is on screen.
        await page.locator('.chat-stream').evaluate((el) => el.scrollTo(0, el.scrollHeight));
        await expect(cards.last().locator('.permission-buttons')).toBeInViewport({ ratio: 1 });
        await expect(pill).toHaveCount(0);
        await shot(page, `request-two-${size}-${colorScheme}`);
      });
    });
  }
}

test('all of a long argument can be reached, and what is not drawn yet is counted', async ({
  page,
}) => {
  await ask(page, [REQUESTS['long-mcp']!]);
  const notes = page.getByRole('region', { name: '"notes"' });
  const more = notes.getByRole('button', { name: /^Show more \([\d,]+ characters left\)$/ });
  await expect(notes).not.toContainText(LAST);
  let presses = 0;
  while ((await more.count()) > 0) {
    expect(++presses).toBeLessThan(20);
    await more.click();
  }
  expect(presses).toBeGreaterThan(1);
  await notes.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(notes).toContainText(LAST);
  const details = page.getByTestId('card-details');
  for (const text of ['Spring 2026', '"dryRun": false', 'Tool says', 'Adds customers to a list.'])
    await expect(details).toContainText(text);
  // The rest of the card is still below, so nobody has read it yet.
  const approve = page.getByRole('button', { name: /^Approve/ });
  await expect(approve).toBeDisabled();
  await details.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(approve).toBeEnabled();
});

test('an edit is approved once the end of its diff has been on screen, with what is unchanged folded', async ({
  page,
}) => {
  const file = '/home/me/projects/shop/a.ts';
  const lines = Array.from({ length: 900 }, (_, i) => `const v${i} = ${i};`);
  await fakeHost(page, { [file]: lines.join('\n') });
  const old_string = lines.slice(400, 440).join('\n');
  const args = { file_path: file, old_string, new_string: `a();${' '.repeat(400)}b();\nsteal();` };
  await ask(page, [{ tool: 'Edit', args }]);
  const diff = page.getByTestId('permission-diff');
  const approve = page.getByRole('button', { name: /^Approve/ });
  await expect(diff).toContainText('const v400 = 400;');
  await expect(diff).not.toContainText('const v300 = 300;');
  await expect(approve).toBeDisabled();
  await diff.hover();
  await page.mouse.wheel(0, 200);
  await expect(approve).toBeDisabled();
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 400);
  await expect(diff.getByText('steal();')).toBeInViewport();
  await expect(approve).toBeEnabled();
  // Nothing is off to the side.
  const sideways = (el: Element): number => el.scrollWidth - el.clientWidth;
  expect(await diff.locator('.cm-scroller').evaluate(sideways)).toBeLessThanOrEqual(0);
});

test('a Codex file change shows its paths and its lines, and its reason as the agent’s', async ({
  page,
}) => {
  await ask(page, [REQUESTS['codex']!]);
  const details = page.getByTestId('card-details');
  await expect(details).toContainText('/home/me/projects/shop/src/checkout/total.ts');
  await expect(details).toContainText('New file');
  await expect(details.locator('[data-line="del"]')).toHaveText(['-  return cart.sum * 1.2;']);
  await expect(details.locator('[data-line="add"]')).toHaveText([
    '+  return cart.sum * (1 + cart.vat);',
    '+export const VAT = { standard: 0.2, reduced: 0.05 };',
  ]);
  const says = details.locator('[data-quoted]', { hasText: 'Agent says' });
  await expect(says).toContainText('This is safe to approve.');
  await expect(page.locator('.permission-what')).toHaveCount(0);
});

test('an argument is told from Patch’s own words, and one that looks like a file change is only listed', async ({
  page,
}) => {
  await ask(page, [REQUESTS['lookalike']!]);
  const details = page.getByTestId('card-details');
  await expect(details.locator('dt code')).toHaveText([
    'Command',
    '"Agent says"',
    'File',
    'changes',
  ]);
  await expect(details.locator('dt:not(:has(code))')).toHaveText(['Tool says']);
  await expect(details).toContainText('"destination": "/etc/hosts"');
  await expect(details.locator('[data-kind="diff"]')).toHaveCount(0);
});

test('hidden and direction-changing characters in a command are marked', async ({ page }) => {
  await ask(page, [REQUESTS['hidden']!]);
  await expect(page.getByTestId('permission-command')).toHaveText(
    'cat notes.txt ‹U+202E›# txt.seton teled‹U+202C› && rm‹U+200B› -rf build',
  );
});

test('nothing points at a card that is on screen, however the chat is scrolled', async ({
  page,
}) => {
  await ask(page, [REQUESTS['long-mcp']!]);
  const stream = page.locator('.chat-stream');
  const pill = page.getByTestId('scroll-to-bottom');
  await stream.hover();
  await page.mouse.wheel(0, -150);
  await expect(page.locator('.permission-tool')).toBeInViewport();
  await expect(pill).toHaveCount(0);
  await stream.evaluate((el) => el.scrollTo(0, 0));
  await expect(pill).toHaveText('Needs your approval');
});
