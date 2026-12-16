import { test, expect, type Page, type Route } from '@playwright/test';

// Jobs → Webhooks, a webhook's page, Chat access, and a chat's subscription (spec/14 § Jobs view,
// spec/08 § Webhook groups … § Chat access) in a real browser: the dev harness with a stateful
// fake of the server's webhook routes. Screenshots go to .tmp/webhook-screens/ at the repo root.

const SHOTS = '../../.tmp/webhook-screens';
// The seeded requests are minutes old and must count as "today"; just after local midnight
// Date.now() minus 40 minutes is yesterday, so the clock never sits less than an hour into the day.
const startOfDay = new Date().setHours(0, 0, 0, 0);
const NOW = Math.max(Date.now(), startOfDay + 60 * 60_000);
const MIN = 60_000;

interface Address {
  id: string;
  name: string;
  preset?: string;
  secret?: string;
  check: unknown;
  groups: string[];
  previousSecret?: { secret: string; until: number };
  createdAt: number;
  updatedAt: number;
  jobCount: number;
}
interface Group {
  id: string;
  name: string;
  createdAt: number;
}
interface Req {
  id: string;
  addressId: string;
  at: number;
  outcome: 'accepted' | 'rejected';
  body: string;
  reached: Array<{ jobId: string; name: string; status: string }>;
}

const BEARER = {
  type: 'token',
  from: { in: 'header', name: 'authorization' },
  prefix: 'Bearer ',
};

function seed() {
  const address = (
    id: string,
    name: string,
    groups: string[],
    over: Partial<Address> = {},
  ): Address => ({
    id,
    name,
    check: BEARER,
    secret: `secret-${id}`,
    groups,
    createdAt: 1,
    updatedAt: 1,
    jobCount: 0,
    ...over,
  });
  const addresses: Address[] = [
    address('a_gmail', 'Gmail relay', ['g_p', 'g_all']),
    address('a_whatsapp', 'WhatsApp bridge', ['g_p', 'g_all']),
    address('a_phone', 'Phone', ['g_p', 'g_all']),
    address('a_teams', 'Teams', ['g_w', 'g_all']),
    address('a_gh', 'GitHub', [], {
      preset: 'github',
      check: {
        type: 'signature',
        header: 'x-hub-signature-256',
        hash: 'sha256',
        encoding: 'hex',
        prefix: 'sha256=',
      },
    }),
  ];
  const groups: Group[] = [
    { id: 'g_p', name: 'Personal messages', createdAt: 1 },
    { id: 'g_w', name: 'Work messages', createdAt: 2 },
    { id: 'g_all', name: 'All messages', createdAt: 3 },
  ];
  const body = (app: string, text: string): string => JSON.stringify({ app, text });
  const requests: Req[] = [
    {
      id: 'r_1',
      addressId: 'a_phone',
      at: NOW - 5 * MIN,
      outcome: 'accepted',
      body: body('Royal Mail', 'Out for delivery'),
      reached: [{ jobId: 'j_sub', name: 'Christmas parcels', status: 'sent' }],
    },
    {
      id: 'r_2',
      addressId: 'a_phone',
      at: NOW - 9 * MIN,
      outcome: 'accepted',
      body: body('Monzo', 'You paid £4.20'),
      reached: [],
    },
    {
      id: 'r_3',
      addressId: 'a_phone',
      at: NOW - 40 * MIN,
      outcome: 'accepted',
      body: body('Royal Mail', 'Parcel dispatched'),
      reached: [],
    },
    {
      id: 'r_4',
      addressId: 'a_gmail',
      at: NOW - 12 * MIN,
      outcome: 'accepted',
      body: body('Gmail', 'Newsletter'),
      reached: [],
    },
  ];
  return {
    addresses,
    groups,
    requests,
    access: { mode: 'list' as 'list' | 'any', chatIds: ['c_parcels'] },
    sub: { state: 'pending' as 'pending' | 'allowed' | 'gone' },
    writes: [] as Array<{ method: string; path: string; body: unknown }>,
  };
}
type Fake = ReturnType<typeof seed>;

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const SUB_JOB = {
  id: 'j_sub',
  name: 'Delivery updates from Royal Mail, Evri and DPD',
  enabled: true,
  trigger: { type: 'webhook', group: 'g_p' },
  filter: 'payload.app in ["Royal Mail","Evri","DPD"]',
  action: { type: 'message', chatId: 'chat_webhook_sub', prompt: 'x', includePayload: true },
  ownerChatId: 'chat_webhook_sub',
  subscription: true,
  createdAt: 1,
  updatedAt: 1,
};

async function serve(page: Page, f: Fake, opts: { subscribed?: boolean } = {}): Promise<void> {
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const body = method === 'GET' || method === 'DELETE' ? null : (req.postDataJSON() ?? null);
    const view = (a: Address) => ({ ...a });
    if (method !== 'GET') f.writes.push({ method, path, body });

    if (path === '/api/jobs' && method === 'GET') {
      return json(route, { jobs: opts.subscribed === false ? [] : [SUB_JOB] });
    }
    if (path === '/api/addresses' && method === 'GET')
      return json(route, { addresses: f.addresses.map(view) });
    let m = /^\/api\/addresses\/([^/]+)\/requests$/.exec(path);
    if (m || /^\/api\/webhook-groups\/([^/]+)\/requests$/.test(path)) {
      const ids = m
        ? [m[1]!]
        : f.addresses
            .filter((a) => a.groups.includes(/^\/api\/webhook-groups\/([^/]+)/.exec(path)![1]!))
            .map((a) => a.id);
      const filter = url.searchParams.get('filter');
      const since = Number(url.searchParams.get('since') ?? 0);
      const needle = filter ? /"([^"]+)"/.exec(filter)?.[1] : undefined;
      if (filter && !needle) return json(route, { error: 'filter: could not parse' }, 400);
      const all = f.requests
        .filter((r) => ids.includes(r.addressId) && r.at >= since)
        .filter((r) => needle === undefined || r.body.includes(needle))
        .sort((a, b) => b.at - a.at);
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const named = all.slice(0, limit).map((r) => ({
        ...r,
        addressName: f.addresses.find((a) => a.id === r.addressId)?.name,
        method: 'POST',
        headers: {},
        bodyBytes: r.body.length,
      }));
      return json(route, { requests: named, total: all.length });
    }
    m = /^\/api\/webhook-requests\/([^/]+)$/.exec(path);
    if (m) {
      const r = f.requests.find((x) => x.id === m![1])!;
      return json(route, { ...r, method: 'POST', headers: {}, bodyBytes: r.body.length });
    }
    m = /^\/api\/addresses\/([^/]+)\/rotate-secret$/.exec(path);
    if (m) {
      const a = f.addresses.find((x) => x.id === m![1])!;
      const keep = (body as { keepOldFor?: string }).keepOldFor ?? 'none';
      const ms = { none: 0, '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 }[keep]!;
      const old = a.secret!;
      a.secret = `rotated-${f.writes.length}`;
      if (ms > 0) a.previousSecret = { secret: old, until: Date.now() + ms };
      else delete a.previousSecret;
      return json(route, { address: view(a), secret: a.secret });
    }
    m = /^\/api\/addresses\/([^/]+)\/end-previous-secret$/.exec(path);
    if (m) {
      delete f.addresses.find((x) => x.id === m![1])!.previousSecret;
      return json(route, { address: {} });
    }
    m = /^\/api\/addresses\/([^/]+)$/.exec(path);
    if (m && method === 'PATCH') {
      Object.assign(f.addresses.find((x) => x.id === m![1])!, body);
      return json(route, {});
    }
    if (path === '/api/webhook-groups' && method === 'GET') {
      return json(route, {
        groups: f.groups.map((g) => ({
          ...g,
          addresses: f.addresses.filter((a) => a.groups.includes(g.id)).map((a) => a.id),
          jobCount: g.id === 'g_p' ? 1 : 0,
        })),
      });
    }
    if (path === '/api/webhook-groups' && method === 'POST') {
      const { name, addresses } = body as { name: string; addresses: string[] };
      const id = `g_${name.toLowerCase().replace(/\W+/g, '')}`;
      f.groups.push({ id, name, createdAt: Date.now() });
      for (const a of f.addresses) if (addresses.includes(a.id)) a.groups.push(id);
      return json(route, {});
    }
    m = /^\/api\/webhook-groups\/([^/]+)(\/addresses(\/remove)?)?$/.exec(path);
    if (m) {
      const g = f.groups.find((x) => x.id === m![1])!;
      if (!m[2] && method === 'PATCH') g.name = (body as { name: string }).name;
      else if (!m[2] && method === 'DELETE') {
        f.groups = f.groups.filter((x) => x.id !== g.id);
        for (const a of f.addresses) a.groups = a.groups.filter((x) => x !== g.id);
      } else if (m[2]) {
        const ids = (body as { addresses: string[] }).addresses;
        for (const a of f.addresses) {
          if (!ids.includes(a.id)) continue;
          a.groups = m[3] ? a.groups.filter((x) => x !== g.id) : [...new Set([...a.groups, g.id])];
        }
      }
      return json(route, {});
    }
    if (path === '/api/webhook-access') {
      if (method === 'PUT') f.access = body as Fake['access'];
      return json(route, f.access);
    }
    m = /^\/api\/webhook-subscriptions\/([^/]+)(?:\/(allow|deny))?$/.exec(path);
    if (m) {
      if (m[2] === 'allow') f.sub.state = 'allowed';
      if (m[2] === 'deny') f.sub.state = 'gone';
      return json(route, { state: f.sub.state, chatId: 'chat_webhook_sub' });
    }
    if (path.startsWith('/api/jobs/') && method === 'DELETE') return json(route, {});
    return route.fallback();
  });
}

const OPEN_JOBS = '/app/dev-harness.html?route=/jobs';
const CHAT = '/app/dev-harness.html?chat=chat_webhook_sub';

async function openWebhooks(page: Page): Promise<void> {
  await page.goto(OPEN_JOBS);
  await page.getByRole('tab', { name: 'Webhooks' }).click();
  await expect(page.getByTestId('wh-list')).toBeVisible({ timeout: 15_000 });
}

test.describe('the list', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('shows webhooks with their groups and sender, narrows by group chip, and sets groups of several from the menu', async ({
    page,
  }) => {
    const f = seed();
    await serve(page, f);
    await openWebhooks(page);
    const row = page.getByTestId('wh-row-Phone');
    await expect(row).toContainText('Personal messages');
    await expect(row).toContainText('All messages');
    await expect(row).toContainText('Bearer token');
    await expect(page.getByTestId('wh-row-GitHub')).toContainText('GitHub');
    await page.screenshot({ path: `${SHOTS}/list-1400.png` });

    await page.getByTestId('wh-chip-Work messages').click();
    await expect(page.getByTestId('wh-row-Teams')).toBeVisible();
    await expect(page.getByTestId('wh-row-Phone')).toHaveCount(0);
    await expect(page.getByTestId('wh-group-requests')).toHaveText('Requests from Work messages ›');
    await page.getByRole('button', { name: 'All', exact: true }).click();

    await page.getByTestId('wh-tick-Gmail relay').click();
    await page.getByTestId('wh-tick-GitHub').click();
    await expect(page.getByTestId('wh-selbar')).toContainText('2 selected');
    await page.getByTestId('wh-groups-button').click();
    const menu = page.getByTestId('wh-groups-menu');
    await expect(menu.getByTestId('wh-gpick-Personal messages')).toHaveAttribute(
      'aria-checked',
      'mixed',
    );
    await expect(menu.getByTestId('wh-gpick-Work messages')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await page.screenshot({ path: `${SHOTS}/list-select-1400.png` });

    await menu.getByTestId('wh-gpick-Work messages').click();
    await expect(page.getByTestId('wh-row-GitHub')).toContainText('Work messages');
    await expect(page.getByTestId('wh-row-Gmail relay')).toContainText('Work messages');
    await expect(menu.getByTestId('wh-gpick-Work messages')).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await menu.getByTestId('wh-gpick-new').click();
    await menu.getByTestId('wh-gpick-name').fill('Dev');
    await menu.getByTestId('wh-gpick-name').press('Enter');
    await expect(page.getByTestId('wh-row-GitHub')).toContainText('Dev');
    expect(f.groups.map((g) => g.name)).toContain('Dev');
  });

  test('edit groups renames and deletes any group, only on Save', async ({ page }) => {
    const f = seed();
    await serve(page, f);
    await openWebhooks(page);
    await page.getByTestId('wh-edit-groups-open').click();
    await page.getByTestId('wh-gedit-name-Work messages').fill('Office');
    await page.getByTestId('wh-gedit-delete-All messages').click();
    expect(f.groups.map((g) => g.name)).toContain('Work messages');
    await page.screenshot({ path: `${SHOTS}/edit-groups-1400.png` });
    await page.getByTestId('wh-gedit-save').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('wh-chip-Office')).toBeVisible();
    await expect(page.getByTestId('wh-chip-All messages')).toHaveCount(0);
    expect(f.groups.map((g) => g.name)).toEqual(['Personal messages', 'Office']);
    await expect(page.getByTestId('wh-row-Phone')).not.toContainText('All messages');
  });

  test('opens New webhook and Chat access from the head', async ({ page }) => {
    await serve(page, seed());
    await openWebhooks(page);
    await page.getByTestId('wh-new').click();
    await expect(page.getByTestId('wh-new-page')).toBeVisible();
    await page.getByTestId('wh-new-name').fill('Doorbell');
    await page.screenshot({ path: `${SHOTS}/new-1400.png` });
  });
});

test.describe('a webhook', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  async function openPhone(page: Page): Promise<void> {
    await openWebhooks(page);
    await page.getByTestId('wh-row-Phone').click();
    await expect(page.getByTestId('wh-page')).toBeVisible();
  }

  test('requests: opens one to its JSON, and a filter narrows the log as you type', async ({
    page,
  }) => {
    await serve(page, seed());
    await openPhone(page);
    await expect(page.getByTestId('wh-today')).toHaveText('3 today');
    const rows = page.getByTestId('wh-request-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('"app":"Royal Mail"');
    await expect(rows.first()).toContainText('Christmas parcels');
    await rows.first().click();
    await expect(page.getByTestId('wh-request-json')).toContainText('"app": "Royal Mail"');
    await expect(page.getByTestId('wh-request-copy')).toBeVisible();
    await expect(page.getByTestId('wh-request-detail')).toContainText('Woke');
    await page.screenshot({ path: `${SHOTS}/requests-1400.png` });

    await page.getByTestId('wh-filter').fill('payload.app = "Royal Mail"');
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId('wh-filter-count')).toHaveText('2 of 3');
    await page.screenshot({ path: `${SHOTS}/requests-filter-1400.png` });
    await page.getByTestId('wh-filter').fill('payload.app = ');
    await expect(page.getByTestId('wh-filter-error')).toContainText('could not parse');
  });

  test('listening names the chats and jobs on it', async ({ page }) => {
    await serve(page, seed());
    await openPhone(page);
    await page.getByRole('tab', { name: 'Listening' }).click();
    const listener = page.getByTestId('wh-listener');
    await expect(listener).toHaveCount(1);
    await expect(listener).toContainText('Chat');
    await expect(listener).toContainText('Through Personal messages');
    await page.screenshot({ path: `${SHOTS}/listening-1400.png` });
  });

  test('settings: URL, masked secret, and rotating it keeps the old one for a while until End now', async ({
    page,
  }) => {
    const f = seed();
    await serve(page, f);
    await openPhone(page);
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByTestId('wh-url')).toHaveValue(/\/api\/webhooks\/a_phone$/);
    await expect(page.getByTestId('wh-secret')).toHaveValue('•'.repeat(24));
    await page.getByTestId('wh-secret-show').click();
    await expect(page.getByTestId('wh-secret')).toHaveValue('secret-a_phone');
    await page.screenshot({ path: `${SHOTS}/settings-1400.png` });

    await page.getByTestId('wh-rotate').click();
    await expect(page.getByTestId('wh-rotate-panel')).toContainText(
      'Keep the old secret working for',
    );
    await expect(page.getByTestId('wh-rotate-keep')).toHaveValue('24h');
    await page.screenshot({ path: `${SHOTS}/settings-rotate-1400.png` });
    await page.getByTestId('wh-rotate-go').click();
    await expect(page.getByTestId('wh-old-secret')).toContainText(
      'Previous secret still accepted until',
    );
    await expect(page.getByTestId('wh-secret')).not.toHaveValue('secret-a_phone');
    await page.screenshot({ path: `${SHOTS}/settings-rotated-1400.png` });
    await page.getByTestId('wh-end-old').click();
    await expect(page.getByTestId('wh-old-secret')).toHaveCount(0);
    expect(f.addresses.find((a) => a.id === 'a_phone')!.previousSecret).toBeUndefined();
  });

  test('settings: Save is for a changed sender only, and Delete asks first', async ({ page }) => {
    const f = seed();
    await serve(page, f);
    await openPhone(page);
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByTestId('wh-save')).toBeDisabled();
    await page.getByTestId('wh-sender').selectOption('github');
    await page.getByTestId('wh-save').click();
    await expect.poll(() => f.addresses.find((a) => a.id === 'a_phone')!.preset).toBe('github');
    await page.getByTestId('wh-delete').click();
    await expect(page.getByTestId('confirm-modal')).toContainText('Delete Phone');
  });
});

test.describe('a group', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('shows every request to its webhooks in one log, each naming its sender', async ({
    page,
  }) => {
    await serve(page, seed());
    await openWebhooks(page);
    await page.getByTestId('wh-chip-Personal messages').click();
    await page.getByTestId('wh-group-requests').click();
    await expect(page.getByTestId('wh-group-page')).toBeVisible();
    const rows = page.getByTestId('wh-request-row');
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText('Phone');
    await expect(page.getByTestId('wh-today')).toHaveText('4 today');
    await page.screenshot({ path: `${SHOTS}/group-1400.png` });
  });
});

test.describe('chat access', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('switches between any chat and a list, and removes a chat from the list', async ({
    page,
  }) => {
    const f = seed();
    await serve(page, f);
    await openWebhooks(page);
    await page.getByTestId('wh-chat-access').click();
    await expect(page.getByTestId('wh-access')).toBeVisible();
    await expect(page.getByTestId('wh-allowed-chat')).toHaveCount(1);
    await page.screenshot({ path: `${SHOTS}/access-1400.png` });
    await page.getByTestId('wh-remove-c_parcels').click();
    await expect(page.getByTestId('wh-allowed-chat')).toHaveCount(0);
    expect(f.access.chatIds).toEqual([]);
    await page.getByRole('tab', { name: 'Any chat' }).click();
    await expect(page.getByTestId('wh-allowed')).toHaveCount(0);
    expect(f.access.mode).toBe('any');
  });
});

test.describe('in a chat', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('the Allow card asks in one sentence and Allow answers it', async ({ page }) => {
    const f = seed();
    await serve(page, f);
    await page.goto(CHAT);
    const card = page.getByTestId('webhook-subscription-card');
    await expect(card).toContainText(
      'Subscribe to the Personal messages webhooks for Delivery updates from Royal Mail, Evri and DPD?',
      { timeout: 15_000 },
    );
    await page.screenshot({ path: `${SHOTS}/chat-ask-1400.png` });
    await page.getByTestId('webhook-subscription-allow').click();
    await expect(page.getByTestId('webhook-subscription-result')).toHaveText('Allowed');
    expect(f.writes.some((w) => w.path === '/api/webhook-subscriptions/j_sub/allow')).toBe(true);
  });

  test('a card answered earlier draws as answered after a reload, and Deny is possible', async ({
    page,
  }) => {
    const f = seed();
    f.sub.state = 'gone';
    await serve(page, f);
    await page.goto(CHAT);
    await expect(page.getByTestId('webhook-subscription-result')).toHaveText('Denied', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('webhook-subscription-allow')).toHaveCount(0);
  });

  test('the Subscribed row names the target, and the funnel shows the filter', async ({ page }) => {
    await serve(page, seed());
    await page.goto(CHAT);
    const row = page.getByTestId('subscribed-row');
    await expect(row).toContainText('Subscribed', { timeout: 15_000 });
    await expect(page.getByTestId('subscribed-target')).toHaveText('Personal messages webhooks');
    await expect(row).toContainText('Delivery updates from Royal Mail, Evri and DPD');
    await expect(page.getByTestId('subscribed-filter-text')).toHaveCount(0);
    await page.getByTestId('subscribed-filter').click();
    await expect(page.getByTestId('subscribed-filter-text')).toContainText('payload.app in');
    await page.screenshot({ path: `${SHOTS}/chat-open-1400.png` });
  });

  test('a delivered request is an Automatic row naming the subscription: fields when opened, the request on demand', async ({
    page,
  }) => {
    await serve(page, seed());
    await page.goto(CHAT);
    const row = page.getByTestId('inbound-row');
    await expect(page.getByTestId('inbound-name')).toHaveText(
      'Delivery updates from Royal Mail, Evri and DPD',
      { timeout: 15_000 },
    );
    await expect(page.getByTestId('inbound-chip')).toHaveText('Automatic');
    await expect(row).toContainText('Royal Mail · Out for delivery');
    await expect(page.getByTestId('event-fields')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/chat-1400.png` });
    await page.getByTestId('inbound-toggle').click();
    await expect(page.getByTestId('event-fields')).toContainText(
      '"Royal Mail" <noreply@royalmail.com>',
    );
    await expect(page.getByTestId('event-fields')).toContainText(
      'Your parcel from Lakeland is out for delivery',
    );
    await expect(page.getByTestId('inbound-payload')).toHaveCount(0);
    await page.getByTestId('event-raw-toggle').click();
    await expect(page.getByTestId('inbound-payload')).toContainText(
      '"subject": "Out for delivery"',
    );
    await expect(page.getByTestId('inbound-payload')).not.toContainText('"headers"');
  });
});

test.describe('phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the list, a webhook’s requests and a chat fit the screen', async ({ page }) => {
    await serve(page, seed());
    await openWebhooks(page);
    const fits = async (): Promise<void> => {
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(wide).toBe(false);
    };
    await fits();
    await page.screenshot({ path: `${SHOTS}/list-390.png` });
    await page.getByTestId('wh-tick-Gmail relay').click();
    await page.getByTestId('wh-groups-button').click();
    await page.screenshot({ path: `${SHOTS}/list-select-390.png` });
    await page.keyboard.press('Escape');
    await page.getByTestId('wh-row-Phone').click();
    await expect(page.getByTestId('wh-page')).toBeVisible();
    await page.getByTestId('wh-request-row').first().click();
    await fits();
    await page.screenshot({ path: `${SHOTS}/requests-390.png` });
    await page.getByRole('tab', { name: 'Settings' }).click();
    await fits();
    await page.screenshot({ path: `${SHOTS}/settings-390.png` });
    await page.goto(CHAT);
    await expect(page.getByTestId('inbound-name')).toBeVisible({ timeout: 15_000 });
    await fits();
    await page.screenshot({ path: `${SHOTS}/chat-390.png` });
  });
});
