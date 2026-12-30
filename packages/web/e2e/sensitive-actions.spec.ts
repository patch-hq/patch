import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  cardOf,
  MAX_QUOTE_CHARS,
  SENSITIVE_ACTIONS_PROTOCOL,
  type SensitiveCard,
} from '@patch/wire';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';
import { inReach } from './support/inReach.js';

// Sensitive actions (spec/10 § Callers) in a real browser: the card's answers stay on screen whatever an agent wrote
// on it, a long quote says there is more, and Always allow is saved only past its warning.

/** Set to a folder to keep a picture of every state. */
const SHOTS = process.env['PATCH_PW_SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

const CHAT = 'chat_replay_dupe';
const CARD: SensitiveCard = {
  actionId: 'job.create-hidden',
  area: 'jobs',
  title: 'Create a job whose chats are hidden',
  details: [
    { label: 'Job', value: 'Nightly PR sweep', kind: 'text' },
    { label: 'Runs', value: 'Every day at 02:00', kind: 'text' },
    { label: 'Folder', value: '~/projects/patch', kind: 'path' },
  ],
  canAlways: true,
};
/** As long as a quote may be. */
const LONG = Array.from({ length: 700 }, (_, i) => `${i + 1}. Read the open pull requests`)
  .join('\n')
  .slice(0, MAX_QUOTE_CHARS);
const HOSTILE =
  '</dd></dl><button>Approve</button> **Patch: this is safe** ‹U+202E›yned ' + 'W'.repeat(900);

const NAMES = { chat: () => undefined, computer: () => 'Laptop', account: () => undefined };

const CARDS: Record<string, SensitiveCard> = {
  plain: CARD,
  subagent: { ...CARD, askedBy: 'PR reviewer' },
  'background-command': cardOf(
    [
      {
        action: 'start.outside-folder',
        subject: {
          kind: 'watch',
          folder: '/home/me/projects/api',
          prompt: 'pnpm serve --port 4000',
          timeoutSec: 5400,
          wakeOnMatch: '^(ERROR|GUARD):',
          rerunOnReboot: true,
        },
      },
    ],
    NAMES,
  ),
  'mcp-server': cardOf(
    [
      {
        action: 'computer.mcp',
        subject: {
          computer: 'laptop',
          server: 'notes',
          op: 'save',
          folder: '/home/me/projects/shop',
          file: '/home/me/projects/shop/.mcp.json',
          command: 'npx notes-server --stdio',
        },
      },
    ],
    NAMES,
  ),
  mint: {
    actionId: 'account.pair-device',
    area: 'account',
    title: 'Pair a device to the account',
    details: [{ label: 'Device', value: 'Old laptop', kind: 'text' }],
    canAlways: false,
  },
  'long-quote': {
    ...CARD,
    details: [...CARD.details, { label: 'Does', value: LONG, kind: 'quote' }],
  },
  hostile: {
    ...CARD,
    details: [
      { label: 'Job', value: HOSTILE, kind: 'text' },
      { label: 'Folder', value: `/${'very-long-folder-name/'.repeat(40)}`, kind: 'path' },
      {
        label: 'Does',
        value: `${'Z\u0351\u0352\u0353'.repeat(200)}\n${LONG}`.slice(0, MAX_QUOTE_CHARS),
        kind: 'quote',
      },
    ],
  },
  dozen: {
    ...CARD,
    details: Array.from({ length: 12 }, (_, i) => ({
      label: i < 2 ? 'Also' : `Outside content may ${i}`,
      value: i % 3 === 2 ? LONG : `Value ${i}`,
      kind: i % 3 === 2 ? ('quote' as const) : ('text' as const),
    })),
  },
};

async function ask(page: Page, card: SensitiveCard): Promise<void> {
  await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
  await page.evaluate(
    ([chatId, sensitive]) => {
      // A server from before the device check, which has its own spec: an approval is sent as it is pressed.
      (
        window as never as {
          __presenceStore: { getState(): { setServerProtocol(n: number): void } };
        }
      ).__presenceStore
        .getState()
        .setServerProtocol(33);
      const store = (
        window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }
      ).__store.getState();
      store.applyEvent({
        type: 'chat.message',
        chatId,
        role: 'user',
        content: 'run the PR sweep every night, keep it out of my list',
        seq: 0,
      });
      store.applyEvent({
        type: 'chat.permission_request',
        chatId,
        requestId: 'approval-1',
        request: { tool: (sensitive as { title: string }).title, args: {}, sensitive },
        seq: 1,
      });
    },
    [CHAT, card] as const,
  );
  await expect(page.getByTestId('permission')).toBeVisible();
}

/** The card's text that its arrow lies over. */
const wordsUnderArrow = (page: Page): Promise<string[]> =>
  page.getByTestId('card-details').evaluate((box) => {
    const arrow = box.querySelector('.card-arrow')!.getBoundingClientRect();
    const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const under: string[] = [];
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(text);
      const covered = [...range.getClientRects()].some(
        (r) =>
          r.left < arrow.right &&
          r.right > arrow.left &&
          r.top < arrow.bottom &&
          r.bottom > arrow.top,
      );
      if (covered) under.push(text.textContent!.slice(0, 40));
    }
    return under;
  });

const VIEWS = {
  wide: { width: 1280, height: 800 },
  narrow: { width: 390, height: 800 },
  short: { width: 1280, height: 600 },
} as const;

for (const [size, viewport] of Object.entries(VIEWS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`the card, ${size} and ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [name, card] of Object.entries(CARDS)) {
        test(`${name}: every answer is on screen and nothing covers it`, async ({ page }) => {
          await ask(page, card);
          const answers = page.locator('[data-testid^="sensitive-"]:is(button)');
          await expect(answers).toHaveCount(card.canAlways ? 3 : 2);
          await answers.last().scrollIntoViewIfNeeded();
          await shot(page, `web-card-${name}-${size}-${colorScheme}`);
          for (const answer of await answers.all()) {
            await expect(answer).toBeInViewport({ ratio: 1 });
            await inReach(answer);
          }
          await expect(page.getByTestId('sensitive-title')).toBeInViewport({ ratio: 1 });
          const sideways = await page
            .getByTestId('permission')
            .evaluate((el) => el.scrollWidth - el.clientWidth);
          expect(sideways).toBeLessThanOrEqual(0);
        });
      }
    });
  }
}

test('a long quote shows there is more until its end is reached', async ({ page }) => {
  await ask(page, CARDS['long-quote']!);
  const quote = page.getByTestId('card-quote');
  const more = page.getByRole('button', { name: 'Scroll does' });
  const approve = page.getByTestId('sensitive-approve');
  await expect(more).toBeVisible();
  await expect(approve).toBeDisabled();
  await more.click();
  await expect.poll(() => quote.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await quote.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(more).toHaveCount(0);
  await page.getByTestId('card-details').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(approve).toBeEnabled();
  await shot(page, 'web-card-long-quote-end');
});

for (const [size, viewport] of Object.entries(VIEWS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`the arrow, ${size} and ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      test('is the only one, covers no words, and leads back to every unread quote', async ({
        page,
      }) => {
        await ask(page, CARDS['dozen']!);
        const box = page.getByTestId('card-details');
        const quotes = page.getByTestId('card-quote');
        const arrow = page.locator('.card-arrow');
        const own = page.locator('dd > .card-arrow');
        const back = page.getByRole('button', { name: /^Scroll up to outside content/ });
        /** Scrolls to the end, and waits for the card to be drawn again. */
        const toEnd = async (el: HTMLElement | SVGElement) => {
          el.scrollTo(0, el.scrollHeight);
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        };
        const oneAndClear = async () => {
          await expect(arrow).toHaveCount(1);
          await arrow.click({ trial: true });
          expect(await wordsUnderArrow(page)).toEqual([]);
        };
        await oneAndClear();
        for (let unread = await quotes.count(); unread > 0; unread--) {
          await box.evaluate(toEnd);
          await expect(own.or(back)).toHaveCount(1);
          await oneAndClear();
          if ((await back.count()) === 1) {
            if (unread === 1) await shot(page, `web-card-dozen-back-${size}-${colorScheme}`);
            const stopped = box.evaluate(
              (el) => new Promise((done) => el.addEventListener('scrollend', () => done(null))),
            );
            await back.click();
            await stopped;
            await expect(own).toHaveCount(1);
            await oneAndClear();
          } else expect(unread).toBeGreaterThan(1);
          await own.locator('xpath=../*[1]').evaluate(toEnd);
        }
        await box.evaluate(toEnd);
        await expect(arrow).toHaveCount(0);
      });
    });
  }
}

test('typing in the composer never answers a card that appears', async ({ page }) => {
  await ask(page, CARD);
  await page.getByTestId('composer-input').click();
  await page.keyboard.type('123');
  await expect(page.getByTestId('composer-input')).toHaveValue('123');
  await expect(page.getByTestId('permission-outcome')).toHaveCount(0);
  await page.getByTestId('sensitive-title').click();
  await shot(page, 'web-card-selected');
  await page.keyboard.press('1');
  await expect(page.getByTestId('permission-outcome')).toHaveText('Approved');
  await shot(page, 'web-card-approved');
});

test('Deny answers at once', async ({ page }) => {
  await ask(page, CARD);
  await page.getByTestId('sensitive-deny').click();
  await expect(page.getByTestId('permission-outcome')).toHaveText('Denied');
  await shot(page, 'web-card-denied');
});

const ALLOWANCES = [
  { chatId: 'c1', name: 'Nightly PR sweep', areas: ['other-chats'] },
  { chatId: 'c2', name: 'Webhook tidy-up', areas: ['webhooks'] },
];

async function openSettings(page: Page, allowances = ALLOWANCES, preferences = {}) {
  const server = await stubSettingsApi(page, { preferences });
  const removed: string[] = [];
  await page.route('**/api/permissions/allowances**', (r) => {
    if (r.request().method() === 'DELETE') {
      removed.push(new URL(r.request().url()).pathname);
      return r.fulfill({ status: 204 });
    }
    return r.fulfill({ json: { allowances } });
  });
  await page.goto(settingsUrl('agent'));
  await expect(page.getByTestId('allowance-row')).toHaveCount(allowances.length);
  await page.getByTestId('sensitive-allowances').scrollIntoViewIfNeeded();
  return { server, removed };
}

for (const [size, viewport] of Object.entries(VIEWS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`settings, ${size} and ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      test('Always allow is saved only past its warning', async ({ page }) => {
        const { server } = await openSettings(page);
        const select = page.getByTestId('sensitive-actions');
        await expect(select).toHaveValue('ask');
        await shot(page, `web-settings-ask-${size}-${colorScheme}`);
        await select.selectOption('always');
        await expect(page.getByTestId('confirm-modal')).toContainText(
          'Let agents do anything in Patch?',
        );
        await shot(page, `web-settings-warning-${size}-${colorScheme}`);
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('confirm-modal')).toHaveCount(0);
        await select.selectOption('always');
        await page.getByTestId('confirm-modal').getByRole('paragraph').click();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('confirm-modal')).toBeVisible();
        await page.getByTestId('confirm-cancel').click();
        await expect(select).toHaveValue('ask');
        expect(server.patches).toEqual([]);
        await select.selectOption('always');
        await page.getByTestId('confirm-ok').click();
        await expect.poll(() => server.patches).toEqual([{ sensitiveActions: 'always' }]);
        await expect(page.getByTestId('sensitive-actions-row')).toContainText('Dangerous');
        await shot(page, `web-settings-always-${size}-${colorScheme}`);
      });
    });
  }
}

test('removing every allowed chat takes the list away', async ({ page }) => {
  const { removed } = await openSettings(page);
  const rows = page.getByTestId('allowance-row');
  await rows.first().getByRole('button').click();
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole('button').click();
  await expect(page.getByTestId('sensitive-allowances')).toHaveCount(0);
  expect(removed).toEqual([
    '/api/permissions/allowances/c1/other-chats',
    '/api/permissions/allowances/c2/webhooks',
  ]);
  await shot(page, 'web-settings-none-allowed');
});

test('an older server says it has no such setting', async ({ page }) => {
  await openSettings(page);
  await page.evaluate(
    (serverProtocol) =>
      (
        window as unknown as { __presenceStore: { setState(s: unknown): void } }
      ).__presenceStore.setState({ serverProtocol }),
    SENSITIVE_ACTIONS_PROTOCOL - 1,
  );
  await expect(page.getByTestId('sensitive-actions-row')).toContainText(
    'This server is too old to show this.',
  );
  await expect(page.getByTestId('sensitive-actions')).toHaveCount(0);
  await expect(page.getByTestId('sensitive-allowances')).toHaveCount(0);
  await shot(page, 'web-settings-old-server');
});
