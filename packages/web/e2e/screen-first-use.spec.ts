import { test, expect, type Page, type Route } from '@playwright/test';

// Screen control's first use (design/screen-first-use), in a real browser: the request waits in the dock, Allow also
// turns Computer use on for the account, and the record it leaves waits on the computer (Open again, Cancel) and
// says the agent is carrying on once the permission is given. `/api/browser-use` and `/api/settings` are a fake
// server; the chat's screen session is set through the harness's chat store, as the host's `chat.state` would.

const HARNESS = '/app/dev-harness.html?chat=chat_screen_first_use&ws=fake';
const CHAT = 'chat_screen_first_use';
const BLOCKED = { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true };

interface Fake {
  calls: string[];
  settingsWrites: unknown[];
}

async function fakeServer(page: Page): Promise<Fake> {
  const fake: Fake = { calls: [], settingsWrites: [] };
  const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('**/api/browser-use**', (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'POST') fake.calls.push(path.split('/').pop() ?? path);
    const screen = { platform: 'darwin', mode: 'ask', reach: 'none', active: false };
    const host = { hostId: 'd1', name: 'dev-host', active: false, tabs: 0, screen };
    return r.fulfill(json(req.method() === 'GET' ? { hosts: [host] } : host));
  });
  await page.route('**/api/settings', async (r: Route) => {
    if (r.request().method() !== 'PATCH') return r.fallback();
    const patch = r.request().postDataJSON() as Record<string, unknown>;
    fake.settingsWrites.push(patch);
    const prefs = await page.evaluate(
      () =>
        (
          window as unknown as {
            __preferencesStore: { getState(): { preferences: Record<string, unknown> } };
          }
        ).__preferencesStore.getState().preferences,
    );
    return r.fulfill(json({ preferences: { ...prefs, ...patch } }));
  });
  return fake;
}

/** The host's words: the request arrives, or the chat's screen session changes. */
async function host(
  page: Page,
  events: Record<string, unknown>[],
  screen?: unknown,
): Promise<void> {
  await page.evaluate(
    ([all, session, chatId]) => {
      const w = window as unknown as {
        __store: { getState(): { applyEvent(e: unknown): void } };
        __chatStore?: {
          getState(): { chats: Record<string, object> };
          setState(s: unknown): void;
        };
      };
      for (const e of all as Record<string, unknown>[]) w.__store.getState().applyEvent(e);
      if (session !== undefined && w.__chatStore) {
        const st = w.__chatStore.getState();
        w.__chatStore.setState({
          chats: {
            ...st.chats,
            [chatId as string]: { ...st.chats[chatId as string], screen: session },
          },
        });
      }
    },
    [events, screen, CHAT] as const,
  );
}

const request = {
  type: 'chat.permission_request',
  chatId: CHAT,
  requestId: 'req-screen',
  seq: 10,
  request: {
    tool: 'Screen control',
    args: {},
    description: 'Use the apps, screen, mouse and keyboard on this computer.',
    access: {
      request: 'screen.use',
      group: 'screen',
      title: 'Screen control on dev-host',
      details: [],
    },
  },
};
const allowed = {
  type: 'chat.permission_response',
  chatId: CHAT,
  requestId: 'req-screen',
  approve: true,
  level: undefined,
  seq: 11,
};
const session = (extra: Record<string, unknown>) => ({
  driver: 'agent',
  since: Date.now(),
  ...extra,
});

test('Allow turns Computer use on, and the record waits on the computer, then says the agent is carrying on', async ({
  page,
}) => {
  const fake = await fakeServer(page);
  await page.goto(HARNESS);
  await page.waitForFunction(() => '__store' in window);
  await page.evaluate(() => {
    const store = (
      window as unknown as {
        __preferencesStore: {
          getState(): { preferences: Record<string, unknown> };
          setState(s: unknown): void;
        };
      }
    ).__preferencesStore;
    store.setState({
      preferences: { ...store.getState().preferences, experimentalComputerUse: false },
    });
  });
  await host(page, [request]);
  const card = page.getByTestId('request-card');
  if (!(await card.isVisible())) await page.getByTestId('decision-fold').click();
  await expect(card).toContainText('Screen control on dev-host');
  await page.waitForTimeout(650);
  await card.getByTestId('request-allow').click();
  await expect.poll(() => fake.settingsWrites).toEqual([{ experimentalComputerUse: true }]);

  // The host's echo settles it; the computer is waiting for Accessibility.
  await host(page, [allowed], session({ waitingFor: BLOCKED }));
  const note = page.getByTestId('screen-control-note');
  await expect(note).toContainText(
    'On dev-host: Turn on Patch Host in Privacy & Security → Accessibility.',
  );
  await note.getByTestId('screen-control-open-again').click();
  await expect.poll(() => fake.calls).toContain('open-permission');
  await page.screenshot({ path: 'test-results/screen-first-use-waiting.png' });

  // Someone at the computer allows it: the record ticks over by itself.
  await host(page, [], session({ action: 'Opening Google Chrome' }));
  await expect(note).toHaveText('The agent is carrying on.');
  await expect(note.getByTestId('screen-control-open-again')).toHaveCount(0);
});

test("Cancel while waiting stops this chat's screen use only", async ({ page }) => {
  const fake = await fakeServer(page);
  await page.goto(HARNESS);
  await page.waitForFunction(() => '__store' in window);
  await host(page, [request, allowed], session({ waitingFor: BLOCKED }));
  await page.getByTestId('screen-control-note').getByTestId('screen-control-cancel').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __wsSent: unknown[] }).__wsSent))
    .toContainEqual({ type: 'patch.screen_control.drive', chatId: CHAT, action: 'stop' });
  expect(fake.calls).not.toContain('stop');
});
