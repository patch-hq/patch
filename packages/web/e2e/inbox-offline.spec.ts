import { test, expect, type Page } from '@playwright/test';

// The Inbox while hosts are away (spec/14 § Inbox): their cards stay, and an
// empty list claims nothing for a host that cannot be heard from.
const HARNESS = '/app/dev-harness.html?route=/inbox&ws=fake&hosts=two';

interface HostSeed {
  id: string;
  name: string;
  online: boolean;
}
type AnyStore = {
  getState: () => Record<string, never> & {
    hosts: Record<string, object>;
    hydrate: (rows: unknown[]) => void;
    chats: Record<string, object>;
  };
  setState: (s: unknown) => void;
};
type Stores = { __store: AnyStore; __presenceStore: AnyStore; __reports: AnyStore };

const HOUR = 3_600_000;

async function open(page: Page, hosts: HostSeed[], chats: string[] = []): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('patch.inbox.mode', 'all'));
  await page.goto(`${HARNESS}&inbox=demo`);
  await page.waitForFunction(() => (window as unknown as Partial<Stores>).__reports);
  await page.evaluate(
    ({ list, waiting, hour }) => {
      const w = window as unknown as Stores;
      const now = Date.now();
      w.__reports.setState({ open: [], loaded: true });
      w.__presenceStore.setState({
        hosts: Object.fromEntries(
          list.map((h) => [
            h.id,
            {
              hostId: h.id,
              online: h.online,
              lastSeenAt: now - 3 * hour,
              host: null,
              registeredName: h.name,
              accounts: {},
              folders: null,
            },
          ]),
        ),
        hostsSeeded: true,
      });
      const host = list[0]!;
      w.__store.getState().hydrate(
        waiting.map((name, i) => ({
          chatId: `t_${i}`,
          hostId: host.id,
          permissionMode: 'auto',
          name,
          folder: '/home/me/project',
          chatStatus: host.online
            ? { state: 'idle', since: 0 }
            : {
                state: 'host_offline',
                since: 0,
                away: 'offline',
                awaySince: now - 3 * hour,
                hostName: host.name,
              },
          status: 'active',
          pinned: false,
          pinnedAt: null,
          disabled: false,
          lastUpdated: now - 4 * hour,
          lastActivityAt: now - 4 * hour,
        })),
      );
      const rows = { ...w.__store.getState().chats };
      for (const i of waiting.keys())
        rows[`t_${i}`] = { ...rows[`t_${i}`], lastSeq: 5, lastMessageSeq: 5, readSeq: 1 };
      w.__store.setState({
        chats: rows,
        timelines: Object.fromEntries(
          waiting.map((_, i) => [
            `t_${i}`,
            [
              {
                kind: 'message',
                role: 'assistant',
                content: 'The tests pass. Shall I open the pull request?',
                seq: 3,
              },
            ],
          ]),
        ),
      });
    },
    { list: hosts, waiting: chats, hour: HOUR },
  );
}

const MAC = { id: 'd2', name: 'MacBook', online: false };
const SERVER = { id: 'd1', name: 'Server', online: true };

for (const [label, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 412, height: 900 }],
] as const) {
  test.describe(`inbox with hosts away — ${label}`, () => {
    test.use({ viewport });

    test('every host online: nothing is waiting', async ({ page }, info) => {
      await open(page, [SERVER]);
      await expect(page.getByTestId('inbox-empty')).toHaveText('Nothing waiting.');
      await page.screenshot({ path: info.outputPath('all-online.png') });
    });

    test('one host away: the claim is limited and the host is named', async ({ page }, info) => {
      await open(page, [SERVER, MAC]);
      await expect(page.getByTestId('inbox-empty').locator('p')).toHaveText([
        'Nothing waiting on hosts that are online.',
        'MacBook is offline. Last seen 3h ago.',
      ]);
      await page.screenshot({ path: info.outputPath('one-away.png') });
    });

    test('every host away: nothing is claimed', async ({ page }, info) => {
      await open(page, [MAC]);
      await expect(page.getByTestId('inbox-empty').locator('p')).toHaveText([
        'MacBook is offline. Last seen 3h ago.',
      ]);
      await page.screenshot({ path: info.outputPath('all-away.png') });
    });

    test('the link down: no claim at all', async ({ page }, info) => {
      await open(page, [SERVER]);
      await page.evaluate(() =>
        (window as unknown as Stores).__presenceStore.setState({
          connection: 'disconnected',
          hostsSeeded: false,
          hasInternet: false,
        }),
      );
      await expect(page.getByTestId('inbox-empty')).toHaveText("Opens when you're back online");
      await page.screenshot({ path: info.outputPath('link-down.png') });
    });

    test('a chat on an away host keeps its card and says when a reply goes', async ({
      page,
    }, info) => {
      await open(page, [MAC, SERVER], ['Fix the export']);
      await expect(page.getByTestId('inbox-title')).toHaveText('Fix the export');
      await expect(page.getByTestId('inbox-holds')).toHaveText('Sends when MacBook is back');
      await page.screenshot({ path: info.outputPath('card-away.png') });
    });
  });
}
