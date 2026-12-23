import { test, expect, type Page } from '@playwright/test';
import {
  PIXEL_7,
  addSecondHost,
  reportHost,
  setHostAccount,
  settingsUrl,
  stubMemories,
  stubSettingsApi,
  wsSent,
} from './settingsHarness.js';

// design/settings-redesign: Settings is a nav of twelve pages grouped Agents /
// Setup / System, each at its own address, /settings/<page>. On a wide window
// the chosen page sits beside the nav (Usage when the address names none); on a
// phone the nav IS the first screen, a full-width list, and a page opens over
// it with a ← back to the list. That switch is pure CSS, so only a real browser
// at a real phone size can show it.
//
// The harness runs a MemoryRouter, so there is no address bar to read; the
// route's own `data-page` (what the router's address names) and the nav's
// `aria-current` stand in for the URL.

const PAGES = [
  { id: 'providers', title: 'Providers', testid: 'settings-providers' },
  { id: 'chats', title: 'Chats', testid: 'settings-chats' },
  { id: 'agent', title: 'Agent', testid: 'settings-agent' },
  { id: 'mcp', title: 'Tools (MCP)', testid: 'settings-mcp' },
  { id: 'memories', title: 'Memories', testid: 'settings-memories' },
  { id: 'provider-settings', title: 'Provider settings', testid: 'settings-provider-settings' },
  { id: 'manager', title: 'Manager', testid: 'settings-manager' },
  { id: 'dictation', title: 'Dictation', testid: 'settings-dictation' },
  { id: 'meetings', title: 'Meetings', testid: 'settings-meetings' },
  { id: 'voice', title: 'Voice calls', testid: 'settings-voice' },
  { id: 'hooks', title: 'Hooks', testid: 'settings-hooks' },
  { id: 'server', title: 'Server', testid: 'settings-server' },
  { id: 'hosts', title: 'Hosts', testid: 'settings-hosts' },
  { id: 'services', title: 'Connected services', testid: 'settings-services' },
  { id: 'devices', title: 'Linked devices', testid: 'settings-devices' },
  { id: 'updates', title: 'Updates', testid: 'settings-updates' },
  { id: 'account', title: 'Account', testid: 'settings-account' },
] as const;

const MEMORIES = [
  {
    id: 'm-tests',
    scope: 'github.com/tom/portfolio',
    file: 'feedback_tests.md',
    name: 'Write real tests',
    description: 'not manual clicking',
    memoryType: 'feedback',
    body: 'Always write unit, integration and playwright tests.',
    updatedAt: Date.UTC(2026, 8, 20),
  },
  {
    id: 'm-role',
    scope: 'account',
    file: 'user_role.md',
    name: 'Tom',
    description: 'builds personal prototypes',
    memoryType: 'user',
    body: 'Tom builds quick personal apps.',
    updatedAt: Date.UTC(2026, 8, 1),
  },
  {
    id: 'm-deploy',
    scope: 'github.com/tom/patch',
    file: 'deploy.md',
    name: 'Deploying patch',
    description: 'bin/publish from the Mac',
    memoryType: 'reference',
    body: 'Build releases on the Mac.',
    updatedAt: Date.UTC(2026, 8, 2),
  },
];

const PLAYWRIGHT_MCP = {
  name: 'playwright',
  command: 'npx',
  args: ['@playwright/mcp', '--headless'],
  env: {},
  enabled: true,
  // Every stored server carries its Voice choice (the wire requires it).
  voice: true,
};

/** Content on every page that could push a phone-width layout sideways. */
async function seedEverything(page: Page): Promise<void> {
  await stubMemories(page, MEMORIES);
  await reportHost(page, {
    harnessMemoryEnabled: true,
    kokoroVoice: 'af_heart',
    updateAvailable: true,
    backends: [{ id: 'claude-code', label: 'Claude Code', version: '2.1.0', state: 'present' }],
  });
  await setHostAccount(page, {
    hostId: 'd1',
    backendId: 'claude-code',
    connected: true,
    activeAccountId: 'a1',
    accounts: [
      {
        id: 'a1',
        label: 'Work',
        connected: true,
        accountEmail: 'tom.work@example.com',
        usage: {
          session: { status: 'allowed', utilization: 0.4, resetsAt: Date.now() + 3_600_000 },
          week: { status: 'allowed', utilization: 0.7, resetsAt: Date.now() + 86_400_000 },
          at: Date.now(),
        },
      },
      { id: 'a2', label: 'Personal', connected: false },
    ],
  });
}

async function expectOnPage(page: Page, p: (typeof PAGES)[number]): Promise<void> {
  const route = page.getByTestId('settings-route');
  await expect(route).toHaveAttribute('data-page', p.id);
  await expect(page.getByTestId(p.testid)).toBeVisible();
  await expect(
    page
      .getByTestId('settings-main')
      .getByRole('heading', { level: 1, name: p.title, exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId(`settings-nav-${p.id}`)).toHaveAttribute('aria-current', 'page');
}

test.describe('Settings — desktop', () => {
  test.use({ viewport: { width: 1290, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await stubSettingsApi(page, {
      preferences: {
        experimentalManager: true,
        experimentalCalls: true,
        experimentalComputerUse: true,
        experimentalHooks: true,
        experimentalMeetings: true,
      },
    });
  });

  test('/settings shows Usage beside the nav', async ({ page }) => {
    await page.goto(settingsUrl());
    const route = page.getByTestId('settings-route');
    await expect(route).toHaveAttribute('data-page', 'index');
    await expect(route).not.toHaveClass(/\bopen\b/);
    await expect(page.getByTestId('settings-nav')).toBeVisible();
    await expect(page.getByTestId('settings-providers')).toBeVisible();
    await expect(page.getByTestId('settings-nav-providers')).toHaveAttribute(
      'aria-current',
      'page',
    );
    // The phone's back arrow is not drawn beside a nav that is already there.
    await expect(page.getByTestId('settings-back')).toBeHidden();
    // The nav's groups, in order.
    await expect(page.getByTestId('settings-nav').locator('h2')).toHaveText([
      'Setup',
      'Agents',
      'Voice',
      'App',
    ]);
    await expect(
      page.getByTestId('settings-nav').locator('button[data-testid^="settings-nav-"]'),
    ).toHaveText([
      'Providers',
      'Server',
      'Hosts',
      'Linked devices',
      'Connected services',
      'Tools (MCP)',
      'Notifications',
      'Agent',
      'Chats',
      'Goals',
      'Jobs',
      'Memories',
      'Prompts',
      'Manager',
      'Voice calls',
      'Dictation',
      'Meetings',
      'Advanced ▸',
      'Shortcuts',
      'Updates',
      'Experimental features',
      'Bug reports',
      'Report a problem',
      'Account',
    ]);
  });

  test('the nav reaches the pages below, each at its own address', async ({ page }) => {
    await page.goto(settingsUrl());
    for (const p of PAGES) {
      if (p.id === 'hooks' || p.id === 'provider-settings') {
        const adv = page.getByTestId('settings-nav-advanced');
        if ((await adv.getAttribute('aria-expanded')) !== 'true') await adv.click();
      }
      await page.getByTestId(`settings-nav-${p.id}`).click();
      await expectOnPage(page, p);
      await expect(page.getByTestId('settings-route')).toHaveClass(/\bopen\b/);
      // Beside the nav, not over it.
      await expect(page.getByTestId('settings-nav')).toBeVisible();
      // Exactly one page is drawn, and one nav item is current.
      await expect(page.locator('.set-page')).toHaveCount(1);
      await expect(
        page.locator('[data-testid="settings-nav"] button[aria-current="page"]'),
      ).toHaveCount(1);
    }
  });

  test('every address opens its page directly', async ({ page }) => {
    // Walks every settings page; on a CPU-starved runner that outgrows the 60s default.
    test.setTimeout(180_000);
    for (const p of PAGES) {
      await page.goto(settingsUrl(p.id));
      await expectOnPage(page, p);
    }
  });

  test('an unknown page goes back to /settings', async ({ page }) => {
    await page.goto(settingsUrl('nope'));
    await expect(page.getByTestId('settings-route')).toHaveAttribute('data-page', 'index');
    await expect(page.getByTestId('settings-providers')).toBeVisible();
  });
});

test.describe('Settings — phone', () => {
  test.use(PIXEL_7);

  test.beforeEach(async ({ page }) => {
    await stubSettingsApi(page, {
      preferences: {
        experimentalManager: true,
        experimentalCalls: true,
        experimentalComputerUse: true,
        experimentalHooks: true,
        experimentalMeetings: true,
      },
    });
  });

  async function noSidewaysScroll(page: Page, what: string): Promise<void> {
    const m = await page.evaluate(() => {
      const route = document.querySelector('.settings-route') as HTMLElement;
      return {
        doc: document.documentElement.scrollWidth,
        route: route.scrollWidth,
        routeClient: route.clientWidth,
        vw: window.innerWidth,
      };
    });
    expect(m.doc, `${what}: document`).toBeLessThanOrEqual(m.vw);
    expect(m.route, `${what}: settings route`).toBeLessThanOrEqual(m.routeClient);
  }

  test('/settings is the list alone — no page beside it', async ({ page }) => {
    await page.goto(settingsUrl());
    await expect(page.getByTestId('settings-route')).toHaveAttribute('data-page', 'index');
    const nav = page.getByTestId('settings-nav');
    await expect(nav).toBeVisible();
    await expect(page.getByTestId('settings-main')).toBeHidden();
    await expect(page.getByTestId('settings-providers')).toBeHidden();
    // Full-width rows, not a 220px sidebar.
    const row = (await page.getByTestId('settings-nav-providers').boundingBox())!;
    expect(row.width).toBeGreaterThan(PIXEL_7.viewport.width * 0.85);
    await noSidewaysScroll(page, 'list');
  });

  test('tapping a row opens its page; ← goes back to the list', async ({ page }) => {
    // One test walks every settings page; on a CPU-starved CI runner that outgrows the 60s default.
    test.setTimeout(180_000);
    await page.goto(settingsUrl());
    await seedEverything(page);
    for (const p of PAGES) {
      if (p.id === 'hooks' || p.id === 'provider-settings') {
        const adv = page.getByTestId('settings-nav-advanced');
        if ((await adv.getAttribute('aria-expanded')) !== 'true') await adv.tap();
      }
      await page.getByTestId(`settings-nav-${p.id}`).tap();
      await expect(page.getByTestId('settings-route')).toHaveAttribute('data-page', p.id);
      await expect(page.getByTestId(p.testid)).toBeVisible();
      // The page is drawn over the list, not beside it.
      await expect(page.getByTestId('settings-nav')).toBeHidden();
      await expect(
        page.getByTestId('settings-main').getByRole('heading', { level: 1, name: p.title }),
      ).toBeVisible();
      await noSidewaysScroll(page, p.id);

      const back = page.getByTestId(p.testid).getByTestId('settings-back');
      await expect(back).toBeVisible();
      // A touch that lands while the page is still settling (a CPU-starved CI
      // runner) can miss the arrow; re-tap until the list is back, never past it.
      const route = page.getByTestId('settings-route');
      await expect(async () => {
        if ((await route.getAttribute('data-page')) !== 'index') await back.tap({ timeout: 2_000 });
        await expect(route).toHaveAttribute('data-page', 'index', { timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
      await expect(page.getByTestId('settings-nav')).toBeVisible();
      await expect(page.getByTestId('settings-main')).toBeHidden();
    }
  });
});

test.describe('Settings — behaviour', () => {
  test.use({ viewport: { width: 1290, height: 900 } });

  let server: Awaited<ReturnType<typeof stubSettingsApi>>;
  test.beforeEach(async ({ page }) => {
    server = await stubSettingsApi(page);
  });

  // Everything but the hosts themselves is the account's (spec/01 § Settings):
  // no page chooses a host.
  test('no page draws a host switcher, however many hosts have reported', async ({ page }) => {
    await page.goto(settingsUrl('memories'));
    await addSecondHost(page);
    for (const id of ['memories', 'mcp', 'agent', 'provider-settings']) {
      if (id === 'provider-settings') {
        const adv = page.getByTestId('settings-nav-advanced');
        if ((await adv.getAttribute('aria-expanded')) !== 'true') await adv.click();
      }
      await page.getByTestId(`settings-nav-${id}`).click();
      await expect(page.getByTestId('settings-route')).toHaveAttribute('data-page', id);
      await expect(page.getByTestId('settings-host-switch')).toHaveCount(0);
    }
    await page.getByTestId('settings-nav-agent').click();
    await page.getByTestId('permission-default').selectOption('plan');
    await expect.poll(() => server.patches).toContainEqual({ permissionModeDefault: 'plan' });
    expect(await wsSent(page)).toEqual([]);
  });

  test('dragging a Claude account above another writes the new order to the server', async ({
    page,
  }) => {
    const accounts = [
      { id: 'a1', label: 'Work', connected: true, email: 'tom.work@example.com' },
      { id: 'a2', label: 'Personal', connected: false },
    ];
    const s2 = await stubSettingsApi(page, {
      secrets: { claude: accounts },
      answer: (w, srv) => {
        if (w.path.endsWith('/order'))
          srv.secrets = { ...srv.secrets, claude: [accounts[1]!, accounts[0]!] };
      },
    });
    await page.goto(settingsUrl('providers'));
    const rank = page.getByTestId('accounts-rank-claude-code');
    await expect(rank.locator('.set-ranked-item')).toHaveCount(2);
    await page
      .getByTestId('accounts-rank-claude-code-item-a2')
      .dragTo(page.getByTestId('accounts-rank-claude-code-item-a1'), {
        targetPosition: { x: 40, y: 4 },
      });
    await expect
      .poll(() => s2.writes.filter((w) => w.path.endsWith('/order')).map((w) => w.body))
      .toEqual([{ accountIds: ['a2', 'a1'] }]);
    await expect(rank).not.toHaveAttribute('data-pending', 'true');
    await expect(rank.locator('.set-ranked-item').first()).toHaveAttribute(
      'data-testid',
      'accounts-rank-claude-code-item-a2',
    );
    expect(await wsSent(page)).toEqual([]);
  });

  test('the strategy pills write the account strategy', async ({ page }) => {
    // With one account there is nothing to choose between, so the pills only
    // show from two accounts.
    const s2 = await stubSettingsApi(page, {
      secrets: {
        claude: [
          { id: 'a1', label: 'Work', connected: true },
          { id: 'a2', label: 'Home', connected: true },
        ],
      },
    });
    await page.goto(settingsUrl('providers'));
    await page.getByTestId('strategy-claude-code-least-used').click();
    await expect
      .poll(() => s2.writes.filter((w) => w.path.endsWith('/strategy')).map((w) => w.body))
      .toEqual([{ strategy: 'least-used' }]);
  });

  test('an account’s ⋯ reveals its actions in place, and Remove names the account', async ({
    page,
  }) => {
    const s2 = await stubSettingsApi(page, {
      secrets: { claude: [{ id: 'a1', label: 'Work', connected: true }] },
    });
    await page.goto(settingsUrl('providers'));
    await expect(page.getByTestId('account-remove-claude-code-a1')).toHaveCount(0);
    await page.getByTestId('account-menu-claude-code-a1').click();
    await page.getByTestId('account-remove-claude-code-a1').click();
    await expect(page.getByTestId('confirm-modal')).toContainText('Work');
    await page.getByTestId('confirm-ok').click();
    await expect
      .poll(() => s2.writes.map((w) => `${w.method} ${w.path}`))
      .toContain('DELETE /api/accounts/claude-code/a1');
  });

  test('MCP: toggling and adding send the whole list to the server; a bad name is refused here', async ({
    page,
  }) => {
    server = await stubSettingsApi(page, { preferences: { harnessMcpServers: [PLAYWRIGHT_MCP] } });
    await page.goto(settingsUrl('mcp'));
    await expect(page.getByTestId('mcp-server-patch-enabled')).toBeChecked();
    await page.getByTestId('mcp-server-patch-enabled').click({ force: true });
    await expect.poll(() => server.patches).toContainEqual({ patchMcpEnabled: false });
    await expect(page.getByTestId('mcp-server-playwright')).toContainText(
      'npx @playwright/mcp --headless',
    );

    await page.getByTestId('mcp-server-playwright-enabled').click({ force: true });
    await expect
      .poll(() => server.patches)
      .toContainEqual({ harnessMcpServers: [{ ...PLAYWRIGHT_MCP, enabled: false }] });

    await page.getByTestId('mcp-add').click();
    await page.getByTestId('mcp-editor-name').fill('bad name!');
    await page.getByTestId('mcp-editor-command').fill('uvx mcp-server-fetch');
    await page.getByTestId('mcp-editor-save').click();
    await expect(page.getByTestId('mcp-editor-error')).toHaveText(
      'Name may only use letters, digits, - and _ (at most 64)',
    );
    const before = server.patches.length;

    await page.getByTestId('mcp-editor-name').fill('fetch');
    await page.getByTestId('mcp-editor-env').fill('FETCH_UA=patch');
    await page.getByTestId('mcp-editor-save').click();
    await expect(page.getByTestId('mcp-editor')).toHaveCount(0);
    expect(server.patches).toHaveLength(before + 1);
    expect(server.patches[server.patches.length - 1]).toEqual({
      harnessMcpServers: [
        { ...PLAYWRIGHT_MCP, enabled: false },
        {
          name: 'fetch',
          command: 'uvx',
          args: ['mcp-server-fetch'],
          env: { FETCH_UA: 'patch' },
          enabled: true,
          voice: true,
          voiceOff: [],
        },
      ],
    });
    expect(await wsSent(page)).toEqual([]);
  });

  test('MCP: why a server cannot be read is said on its row, never as a tab', async ({ page }) => {
    server = await stubSettingsApi(page, { preferences: { harnessMcpServers: [PLAYWRIGHT_MCP] } });
    await page.goto(settingsUrl('mcp'));
    await reportHost(page, {
      mcpTools: { playwright: { error: "Can't start: npx isn't installed" } },
    });
    await expect(page.getByTestId('mcp-server-playwright-problem')).toContainText(
      "Can't start: npx isn't installed",
    );
    await expect(page.getByTestId('settings-host-switch')).toHaveCount(0);
  });

  test("MCP: Claude Code's servers are listed per host, switched there, signed in to and edited in place", async ({
    page,
  }) => {
    server = await stubSettingsApi(page, { preferences: { harnessMcpServers: [PLAYWRIGHT_MCP] } });
    await page.goto(settingsUrl('mcp'));
    await reportHost(page, {
      claudeMcp: [
        {
          name: 'notes',
          origin: { file: 'project', folder: '/work/app' },
          server: { command: 'npx', args: ['notes-mcp'], env: {} },
          on: true,
        },
        {
          name: 'wiki',
          origin: { file: 'claude' },
          server: { command: 'npx', args: ['mcp-remote', 'https://wiki.example.com/mcp'], env: {} },
          remoteUrl: 'https://wiki.example.com/mcp',
          on: true,
        },
      ],
      mcpTools: {
        notes: { tools: [{ name: 'find', description: 'Find a note' }] },
        wiki: { needsAuth: true },
      },
    });
    const group = page.getByTestId('mcp-claude-d1');
    await expect(group).toContainText('Claude Code · dev-host');
    const notes = page.getByTestId('mcp-claude-d1-notes');
    await expect(notes).toContainText('1 tool');
    await expect(notes).toContainText('Project app');
    await expect(notes).toContainText('npx notes-mcp');

    const wiki = page.getByTestId('mcp-claude-d1-wiki');
    await expect(wiki).toContainText('Needs sign-in');
    await expect(wiki.getByTestId('mcp-signin')).toBeVisible();
    await expect(page.getByTestId('mcp-claude-d1-wiki-enabled')).toBeDisabled();
    await expect(page.getByTestId('mcp-claude-d1-wiki-enabled')).not.toBeChecked();

    await page.getByTestId('mcp-claude-d1-notes-enabled').click({ force: true });
    await notes.locator('.set-row-open').click();
    await expect(page.getByTestId('mcp-editor-name')).toBeDisabled();
    await page.getByTestId('mcp-editor-command').fill('node notes.js');
    await page.getByTestId('mcp-editor-save').click();
    await expect
      .poll(() => wsSent(page))
      .toEqual([
        { type: 'host.settings', hostId: 'd1', claudeMcpSet: { name: 'notes', on: false } },
        {
          type: 'host.claude_mcp_save',
          hostId: 'd1',
          name: 'notes',
          origin: { file: 'project', folder: '/work/app' },
          server: { command: 'node', args: ['notes.js'], env: {} },
        },
      ]);
    expect(server.patches).toEqual([]);
  });

  test('Memories: search and type filter narrow the list; editing the text saves it', async ({
    page,
  }) => {
    const memories = await stubMemories(page, MEMORIES);
    await page.goto(settingsUrl('memories'));
    const list = page.getByTestId('memory-list');
    const items = list.locator('.set-mem-item');
    await expect(items).toHaveCount(3);
    await expect(list.locator('.set-mem-proj .set-label')).toHaveText([
      'portfolio',
      'About you',
      'patch',
    ]);

    await page.getByTestId('memory-search').fill('mac');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText('Deploying patch');

    await page.getByTestId('memory-search').fill('');
    await page.getByTestId('memory-filter-user').click();
    await expect(page.getByTestId('memory-filter-user')).toHaveAttribute('aria-pressed', 'true');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText('Tom');

    await page.getByTestId('memory-search').fill('zzz-nothing');
    await expect(page.getByTestId('memory-empty')).toContainText('No matches');
    await page.getByTestId('memory-search').fill('');
    await page.getByTestId('memory-filter-All').click();
    await expect(items).toHaveCount(3);

    await page.getByTestId('memory-m-tests').click();
    await expect(page.getByTestId('memory-rendered')).toHaveText(
      'Always write unit, integration and playwright tests.',
    );
    await page.getByTestId('memory-edit').click();
    const body = page.getByTestId('memory-body');
    await expect(body).toHaveValue('Always write unit, integration and playwright tests.');
    await expect(page.getByTestId('memory-meta')).toContainText('feedback · portfolio');
    await body.fill('Always write real tests.');
    await body.press('Control+Enter');
    await expect
      .poll(() => memories.edits)
      .toContainEqual({ id: 'm-tests', body: 'Always write real tests.' });
    expect(await wsSent(page)).toEqual([]);
  });

  test('Memories: removing one asks, then deletes it for every host', async ({ page }) => {
    const memories = await stubMemories(page, MEMORIES);
    await page.goto(settingsUrl('memories'));
    await page.getByTestId('memory-m-role').click();
    await page.getByTestId('memory-m-role-remove').click();
    await expect(page.getByTestId('confirm-modal')).toContainText('every host');
    await page.getByTestId('confirm-ok').click();
    await expect.poll(() => memories.removed).toEqual(['m-role']);
  });

  test('Memories: says there are none rather than showing an empty list', async ({ page }) => {
    await stubMemories(page, []);
    await page.goto(settingsUrl('memories'));
    await expect(page.getByTestId('memory-empty')).toBeVisible();
    await expect(page.getByTestId('settings-host-switch')).toHaveCount(0);
  });

  test('Tools: a remote server’s token is a field of its form, saved with it, write-only, by address', async ({
    page,
  }) => {
    const url = 'https://ha.example.com/api/mcp';
    const server = await stubSettingsApi(page, {
      answer: (w, srv) => {
        if (w.method === 'PUT' && w.path === '/api/mcp-token') srv.secrets.mcpTokens = [url];
      },
    });
    await page.goto(settingsUrl('mcp'));
    await page.getByTestId('mcp-add').click();
    await page.getByTestId('mcp-editor-name').fill('home');
    await page.getByTestId('mcp-editor-transport').selectOption('url');
    await expect(page.getByTestId('mcp-token-input')).toBeDisabled();
    await page.getByTestId('mcp-editor-url').fill(url);

    const input = page.getByTestId('mcp-token-input');
    await expect(input).toHaveAttribute('type', 'password');
    await input.fill('tok-123');
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(1);
    await page.getByTestId('mcp-editor-save').click();

    await expect(page.getByTestId('mcp-editor')).toHaveCount(0);
    expect(server.writes[0]).toEqual({
      method: 'PUT',
      path: '/api/mcp-token',
      body: { url, value: 'tok-123' },
    });
    expect(await page.content()).not.toContain('tok-123');
  });

  test('Hosts: removing a host asks, DELETEs it, and drops it from the list', async ({ page }) => {
    const deletes: string[] = [];
    await page.route('**/api/hosts/d2', (r) => {
      deletes.push(r.request().method());
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, hosts: [] }),
      });
    });
    await page.goto(settingsUrl('hosts'));
    await addSecondHost(page);
    await expect(page.getByTestId('host-d1')).toBeVisible();
    await expect(page.getByTestId('host-d2')).toBeVisible();

    await page.getByTestId('host-d2-toggle').click();
    const detail = page.getByTestId('host-detail-d2');
    await expect(detail).toBeVisible();
    await expect(page.getByTestId('host-d2-name-input')).toHaveValue('mac');

    await page.getByTestId('host-d2-remove').click();
    const dialog = page.getByTestId('confirm-modal');
    await expect(dialog).toContainText('Remove mac');
    await page.getByTestId('confirm-ok').click();

    await expect(page.getByTestId('host-d2')).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await expect(page.getByTestId('host-d1')).toBeVisible();
    expect(deletes).toEqual(['DELETE']);
  });

  test('Updates: the nav’s pip shows when a host has an update waiting', async ({ page }) => {
    await page.goto(settingsUrl('agent'));
    await expect(page.getByTestId('settings-nav-updates')).toBeVisible();
    await expect(page.getByTestId('settings-nav-updates-pip')).toHaveCount(0);

    await reportHost(page, { updateAvailable: true });
    await expect(page.getByTestId('settings-nav-updates-pip')).toBeVisible();

    // With auto-update on, the host catches up by itself: no button, no per-host chores.
    await page.getByTestId('settings-nav-updates').click();
    await expect(page.getByTestId('update-status')).toHaveText('Updating…');
    await expect(page.getByTestId('update-all')).toHaveCount(0);

    await reportHost(page, { updateAvailable: false });
    await expect(page.getByTestId('settings-nav-updates-pip')).toHaveCount(0);
  });
});
