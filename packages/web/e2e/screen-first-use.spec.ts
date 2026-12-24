import { test, expect, type Page, type Route } from '@playwright/test';

// Screen control's first use (design/screen-first-use), in a real browser: the card names the
// computer and what it still needs, Approve also turns Computer use on for the account, then the
// card waits on the computer (Open again, Cancel) and says Ready once the permission is given.
// `/api/browser-use` and `/api/settings` are a fake server; the chat's screen session is set through
// the harness's chat store, as the host's `chat.state` would.

const HARNESS = '/app/dev-harness.html?chat=chat_screen_first_use';
const CHAT = 'chat_screen_first_use';
const BLOCKED = { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true };

interface Fake {
  screen: Record<string, unknown>;
  calls: string[];
  settingsWrites: unknown[];
}

async function fakeServer(page: Page): Promise<Fake> {
  const fake: Fake = {
    screen: { platform: 'darwin', mode: 'ask', reach: 'none', active: false, blocked: BLOCKED },
    calls: [],
    settingsWrites: [],
  };
  const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('**/api/browser-use**', (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'POST') fake.calls.push(path.split('/').pop() ?? path);
    const host = { hostId: 'd1', name: 'dev-host', active: false, tabs: 0, screen: fake.screen };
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

/** What the host's `chat.state` would do: the card answered, and the chat's screen session as given. */
async function approvedWithSession(
  page: Page,
  screen: Record<string, unknown> | null,
): Promise<void> {
  await page.evaluate(
    ([chatId, session]) => {
      type Store = {
        getState(): {
          timelines: Record<string, Array<Record<string, unknown>>>;
          chats: Record<string, Record<string, unknown>>;
        };
        setState(s: unknown): void;
      };
      const store = (window as unknown as { __chatStore: Store }).__chatStore;
      const st = store.getState();
      const timeline = (st.timelines[chatId as string] ?? []).map((e) =>
        e.kind === 'permission' ? { ...e, permissionResolved: 'approve' } : e,
      );
      store.setState({
        timelines: { ...st.timelines, [chatId as string]: timeline },
        chats: {
          ...st.chats,
          [chatId as string]: { ...st.chats[chatId as string], screen: session },
        },
      });
    },
    [CHAT, screen] as const,
  );
}

const session = (extra: Record<string, unknown>) => ({
  driver: 'agent',
  since: Date.now(),
  ...extra,
});

test('the card asks, turns Computer use on, waits on the computer, then says Ready', async ({
  page,
}) => {
  const fake = await fakeServer(page);
  await page.goto(HARNESS);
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

  const card = page.getByTestId('permission');
  await expect(card).toContainText('Screen control on dev-host');
  await expect(card.getByTestId('screen-control-tag')).toHaveText('Needs Accessibility');
  await expect(card.getByTestId('screen-control-note')).toHaveText(
    'Lets the agent use apps, mouse and keyboard. You allow it once on dev-host.',
  );

  await card.getByRole('button', { name: /^Approve/ }).click();
  await expect.poll(() => fake.settingsWrites).toEqual([{ experimentalComputerUse: true }]);

  // The host is now waiting on the computer for Accessibility.
  await approvedWithSession(page, session({ waitingFor: BLOCKED }));
  await expect(card.getByTestId('screen-control-tag')).toHaveText('Waiting for dev-host');
  await expect(card.getByTestId('screen-control-note')).toContainText(
    'On dev-host: Turn on Patch Host in Privacy & Security → Accessibility. If it isn’t listed, drag it in from the Finder window that opens.',
  );
  await card.getByTestId('screen-control-open-again').click();
  await expect.poll(() => fake.calls).toContain('open-permission');
  await page.screenshot({ path: 'test-results/screen-first-use-waiting.png' });

  // Someone at the computer allows it: the card ticks over by itself.
  await approvedWithSession(page, session({ action: 'Opening Google Chrome' }));
  await expect(card.getByTestId('screen-control-tag')).toHaveText('Ready');
  await expect(card.getByTestId('screen-control-open-again')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/screen-first-use-ready.png' });
});

test("Cancel while waiting stops this chat's screen use only", async ({ page }) => {
  const fake = await fakeServer(page);
  await page.goto(HARNESS);
  await approvedWithSession(page, session({ waitingFor: BLOCKED }));
  await page.getByTestId('permission').getByTestId('screen-control-cancel').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __wsSent: unknown[] }).__wsSent))
    .toContainEqual({ type: 'patch.screen_control.drive', chatId: CHAT, action: 'stop' });
  expect(fake.calls).not.toContain('stop');
});
