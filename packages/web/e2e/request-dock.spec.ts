import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { inReach } from './support/inReach.js';

// A permission request in the decision dock (spec/14 § Requests) in a real browser: one card for every request,
// answered only by a person's press on it, and the composer denies it with the words typed. The dev harness stands in
// for the host: it applies `chat.permission_request` and the specs read what the outbox was given to send.

/** Set to a folder to keep a picture of every state. */
const SHOTS = process.env['PATCH_PW_SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

const CHAT = 'chat_needs';
const LAST = 'the very last words';
const LONG = `${Array.from({ length: 400 }, (_, i) => `${i + 1}. Copy this customer to the new list`).join('\n')}\n${LAST}`;
const LEVELS = [
  { level: 'chat', label: 'Let this chat control Patch', done: 'This chat can control Patch' },
  {
    level: 'all-agents',
    label: 'Let all agents control Patch',
    done: 'All agents can control Patch',
  },
];

interface Request {
  tool: string;
  args: unknown;
  description?: string;
  access?: unknown;
  levels?: unknown;
}

const REQUESTS: Record<string, Request> = {
  bash: {
    tool: 'Bash',
    args: { command: 'pnpm test --filter=web', description: 'Run the web tests' },
    description: 'Run the web tests',
  },
  'long-mcp': {
    tool: 'mcp__crm__import_customers',
    args: { list: 'Spring 2026', notes: LONG, options: { dryRun: false } },
    description: 'Adds customers to a list.',
  },
  hidden: {
    tool: 'Bash',
    args: { command: 'cat notes.txt \u202e# txt.seton teled\u202c && rm\u200b -rf build' },
  },
  patch: {
    tool: 'Patch',
    args: {},
    access: {
      request: 'jobs.create',
      group: 'patch',
      title: 'Create a hidden job',
      details: [{ label: 'Job', value: 'Nightly PR sweep', kind: 'text' }],
    },
    levels: LEVELS,
  },
};

/** A chat with these requests waiting on it. `typed` is in the composer before the first arrives. */
async function ask(page: Page, requests: Request[], { typed = '' } = {}): Promise<void> {
  await page.goto(`/app/dev-harness.html?chat=${CHAT}&ws=fake`);
  await page.waitForFunction(() => '__store' in window && '__outbox' in window);
  await page.evaluate(
    ([chatId]) => {
      const { hydrate, applyEvent } = (
        window as unknown as {
          __store: {
            getState(): { hydrate(rows: unknown[]): void; applyEvent(e: unknown): void };
          };
        }
      ).__store.getState();
      hydrate([
        {
          chatId,
          hostId: 'd1',
          permissionMode: 'default',
          folder: '/home/me/projects/shop',
          name: 'Shop',
          status: 'active',
          pinned: false,
          pinnedAt: null,
          disabled: false,
          lastUpdated: Date.now(),
          lastActivityAt: Date.now(),
          chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' },
        },
      ]);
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
    },
    [CHAT],
  );
  if (typed) {
    await page.getByTestId('composer-input').click();
    await page.keyboard.type(typed);
  }
  await page.evaluate(
    ({ chatId, requests }) => {
      const { applyEvent } = (
        window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }
      ).__store.getState();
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
    { chatId: CHAT, requests },
  );
}

/** The card, opened if the dock arrived folded. */
async function openCard(page: Page): Promise<void> {
  const card = page.getByTestId('request-card');
  if (!(await card.isVisible())) await page.getByTestId('decision-fold').click();
  await expect(card).toBeVisible();
}

/** What the outbox holds to send as answers. */
const answers = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as unknown as { __outbox: { list(): { kind: string; name?: string }[] } }).__outbox
      .list()
      .filter((e) => e.kind === 'change' && e.name === 'chat.answer')
      .map((e) => JSON.stringify(e)),
  );

/** A press counts once the card has been shown a moment. */
const shown = (page: Page): Promise<void> => page.waitForTimeout(650);

const VIEWS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 900 },
  short: { width: 1280, height: 560 },
} as const;

for (const [size, viewport] of Object.entries(VIEWS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });

      for (const [name, request] of Object.entries(REQUESTS)) {
        test(`${name}: the answers stay on screen with the title`, async ({ page }) => {
          await ask(page, [request]);
          await openCard(page);
          const card = page.getByTestId('request-card');
          for (const id of ['request-allow', 'request-deny']) {
            const button = card.getByTestId(id);
            await expect(button).toBeInViewport({ ratio: 1 });
            await inReach(button);
          }
          expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
            0,
          );
          await shot(page, `request-${name}-${size}-${colorScheme}`);
        });
      }

      test('several wait in one dock, and the position menu lists them', async ({ page }) => {
        await ask(page, [REQUESTS['bash']!, REQUESTS['patch']!]);
        await openCard(page);
        await page.getByTestId('decision-position').click();
        await expect(page.getByTestId('decision-jump-option')).toHaveCount(2);
        await shot(page, `request-two-${size}-${colorScheme}`);
      });
    });
  }
}

test('a request replayed draws one card and is held once', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!]);
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await expect(page.getByTestId('request-card')).toHaveCount(1);
  const held = await page.evaluate(
    (chatId) =>
      (
        window as unknown as {
          __store: {
            getState(): {
              chats: Record<string, { pendingPermissions: { requestId: string }[] }>;
            };
          };
        }
      ).__store
        .getState()
        .chats[chatId]?.pendingPermissions.map((p) => p.requestId),
    CHAT,
  );
  expect(held).toEqual(['r0']);
});

test('the transcript holds no permission card for a request that waits', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await expect(page.getByTestId('permission')).toHaveCount(0);
});

test('arrives folded over words in the composer, and open otherwise', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!], { typed: 'port ' });
  await expect(page.getByTestId('decision-fold')).toBeVisible();
  await expect(page.getByTestId('request-card')).toHaveCount(0);
  await expect(page.getByTestId('composer-input')).toHaveValue('port ');
});

test('digits typed in the composer while a card appears answer nothing', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!, REQUESTS['hidden']!], { typed: 'port ' });
  await page.keyboard.type('54321');
  await expect(page.getByTestId('composer-input')).toHaveValue('port 54321');
  await shown(page);
  expect(await answers(page)).toEqual([]);
});

test('Allow once sends one answer, and only after the card has been shown', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await page.getByTestId('request-allow').click();
  expect(await answers(page)).toEqual([]);
  await shown(page);
  await page.getByTestId('request-allow').click();
  await expect.poll(async () => (await answers(page)).length).toBe(1);
});

test('the composer denies with the words typed as the reason', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  const composer = page.getByTestId('composer-input');
  await expect(composer).toHaveAttribute('placeholder', 'Deny with a reason');
  await composer.fill('not in this folder');
  await shown(page);
  await page.getByTestId('request-deny').click();
  await expect.poll(async () => (await answers(page)).join()).toContain('not in this folder');
  await expect(composer).toHaveValue('');
});

test('a request with levels lists them beside Allow', async ({ page }) => {
  await ask(page, [REQUESTS['patch']!]);
  await openCard(page);
  await page.getByTestId('request-levels').click();
  await expect(page.getByTestId('request-level-all-agents')).toHaveText(
    'Let all agents control Patch',
  );
  await expect(page.getByTestId('request-level-chat')).toBeVisible();
});

test('what is hidden in a command is marked', async ({ page }) => {
  await ask(page, [REQUESTS['hidden']!]);
  await openCard(page);
  await expect(page.getByTestId('request-card')).toContainText(
    'cat notes.txt ‹U+202E›# txt.seton teled‹U+202C› && rm‹U+200B› -rf build',
  );
});

/** The host's echo of an answer, as the chat stream applies it: the transcript entry settles and the request stops waiting. */
async function hostSays(page: Page, event: Record<string, unknown>): Promise<void> {
  await page.evaluate((e) => {
    const store = (
      window as unknown as {
        __store: {
          getState(): {
            applyEvent(e: unknown): void;
            resolvePermission(chatId: string, requestId: string, decision: string): void;
          };
        };
      }
    ).__store.getState();
    store.applyEvent(e);
    store.resolvePermission(
      e['chatId'] as string,
      e['requestId'] as string,
      e['approve'] === false ? 'deny' : 'approve',
    );
  }, event);
}

test('answered from a second window: the card goes and the record says how', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await hostSays(page, {
    type: 'chat.permission_response',
    chatId: CHAT,
    requestId: 'r0',
    approve: true,
    seq: 30,
  });
  await expect(page.getByTestId('request-card')).toHaveCount(0);
  await expect(page.getByTestId('decision-record')).toContainText('Allowed once');
});

test('the host restarting with the request waiting leaves one card that still answers', async ({
  page,
}) => {
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await expect(page.getByTestId('request-card')).toHaveCount(1);
  await shown(page);
  await page.getByTestId('request-allow').click();
  await expect.poll(async () => (await answers(page)).length).toBe(1);
});

test('stopping the agent gives Not run, not Denied', async ({ page }) => {
  await ask(page, [REQUESTS['bash']!]);
  await openCard(page);
  await hostSays(page, {
    type: 'chat.permission_response',
    chatId: CHAT,
    requestId: 'r0',
    approve: false,
    cause: 'stopped',
    withdrawn: true,
    seq: 30,
  });
  await expect(page.getByTestId('request-card')).toHaveCount(0);
  await expect(page.getByTestId('decision-record')).toContainText('Not run');
  await expect(page.getByTestId('decision-record')).not.toContainText('Denied');
});

test('a request allowed at all agents keeps a Change link to Agent access', async ({ page }) => {
  await ask(page, [REQUESTS['patch']!]);
  await openCard(page);
  await hostSays(page, {
    type: 'chat.permission_response',
    chatId: CHAT,
    requestId: 'r0',
    approve: true,
    level: 'all-agents',
    seq: 30,
  });
  await expect(page.getByTestId('record-change')).toHaveAttribute(
    'href',
    /\/settings\/agent-access$/,
  );
});

test('files allowed for the chat offer Undo, which asks the server by the request', async ({
  page,
}) => {
  const asked: string[] = [];
  await page.route('**/api/permissions/chats/**', (route) => {
    const { method, url } = { method: route.request().method(), url: route.request().url() };
    if (method === 'DELETE') asked.push(url);
    return route.fulfill({ json: method === 'GET' ? { groups: [] } : {} });
  });
  await ask(page, [
    {
      ...REQUESTS['patch']!,
      access: { request: 'files.edit', group: 'files', title: 'Edit files', details: [] },
    },
  ]);
  await openCard(page);
  await hostSays(page, {
    type: 'chat.permission_response',
    chatId: CHAT,
    requestId: 'r0',
    approve: true,
    level: 'chat',
    seq: 30,
  });
  await page.getByTestId('record-undo').click();
  await expect.poll(() => asked.join()).toContain('/files?requestId=r0');
});

// What the real host sends for an agent's own tool: its `accessOf` output, copied from the host, with the arguments the
// agent gave. No raw tool name may reach a person, in the card or in the levels menu.
const HOST_CARDS = {
  command: {
    tool: 'Bash',
    args: { command: 'pnpm test --filter=web', description: 'Run the web tests' },
    description: 'Run the web tests',
    access: { request: 'command.run', group: 'files', title: 'Run a command', details: [] },
    levels: [
      { level: 'chat', label: 'Let this chat run commands', done: 'This chat can run commands' },
    ],
  },
  edit: {
    tool: 'Edit',
    args: {
      file_path: '/home/me/projects/shop/src/cart.ts',
      old_string: 'TAX = 0.175',
      new_string: 'TAX = 0.2',
    },
    access: { request: 'edit.file', group: 'files', title: 'Change a file', details: [] },
    levels: [
      { level: 'chat', label: 'Let this chat change files', done: 'This chat can change files' },
    ],
  },
  connected: {
    tool: 'mcp__linear__create_issue',
    args: { title: 'Refund button does nothing' },
    access: { request: 'tool.use', group: 'files', title: 'Use a connected tool', details: [] },
    levels: [
      {
        level: 'chat',
        label: 'Let this chat use Linear',
        done: 'This chat can use Linear',
      },
    ],
  },
};

for (const [name, request] of Object.entries(HOST_CARDS)) {
  for (const [size, viewport] of [
    ['390', VIEWS.phone],
    ['1280', VIEWS.desktop],
  ] as const) {
    test(`the host's own card for ${name} shows no raw tool name at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await ask(page, [request]);
      await openCard(page);
      await shot(page, `host-${name}-${size}`);
      await page.getByTestId('request-levels').click();
      const words = `${await page.getByTestId('request-card').innerText()}\n${await page.getByTestId('request-level-chat').innerText()}`;
      await shot(page, `host-${name}-${size}-levels`);
      expect(words).not.toMatch(/\b(Bash|Edit|Write)\b|mcp__|Agent says|\bCommand\b/);
    });
  }
}
