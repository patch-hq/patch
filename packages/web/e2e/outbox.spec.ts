import { test, expect, type Page, type Route } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// The outbox in a real browser (spec/12 § Guaranteed input delivery): a new
// chat's draft becomes exactly one chat however many of Send and Call reach it,
// and a turn whose upload was cut off by a reload carries on after it.
const NEW = '/app/dev-harness.html?chat=new&hosts=two';
const CHAT = '/app/dev-harness.html?chat=chat_md&ws=fake';

type Input = Extract<WireEvent, { type: 'chat.input' }>;

const inputs = (page: Page): Promise<Input[]> =>
  page.evaluate(() =>
    (window as unknown as { __wsSent: WireEvent[] }).__wsSent.filter(
      (e) => e.type === 'chat.input',
    ),
  ) as Promise<Input[]>;

async function attachPng(page: Page, name: string): Promise<void> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 30;
    c.getContext('2d')!.fillRect(0, 0, 40, 30);
    return c.toDataURL('image/png');
  });
  await page.setInputFiles('[data-testid="composer-file-input"]', {
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
  });
}

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

test('send, send, call on a new chat make one chat with the image and both texts in it', async ({
  page,
}) => {
  const spawns: Route[] = [];
  await page.route('**/api/chats', (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    spawns.push(r);
    return undefined;
  });
  await page.route('**/api/new-chat-drafts/**', (r) => {
    const url = r.request().url();
    return url.endsWith('/promote')
      ? r.fulfill(
          json({
            ok: true,
            refs: [{ id: 'i1', name: 'a.png', mimeType: 'image/png', kind: 'image' }],
          }),
        )
      : r.fulfill(
          json({
            ok: true,
            ref: {
              id: 'i1',
              name: 'a.png',
              mimeType: 'image/png',
              kind: 'image',
              url: `${url}/i1`,
            },
          }),
        );
  });
  await page.goto(NEW);
  await page.getByTestId('host-option-d2').click();
  await page.getByTestId('folder-quick-/Users/dev/code').click();
  await attachPng(page, 'a.png');
  await expect(page.getByTestId('composer-attachment')).toHaveCount(1);

  const composer = page.getByTestId('composer-input');
  await composer.fill('one');
  await composer.press('Meta+Enter');
  await composer.fill('two');
  await composer.press('Meta+Enter');
  await page.getByTestId('call-btn').click();

  await expect.poll(() => spawns.length).toBe(1);
  await spawns[0]!.fulfill(
    json({ chatId: 'c-e2e', folder: '/Users/dev/code', status: 'pending' }, 202),
  );
  await expect.poll(async () => (await inputs(page)).length).toBe(1);
  const [first] = await inputs(page);
  expect(first).toMatchObject({
    chatId: 'c-e2e',
    message: 'one',
    attachments: [{ id: 'i1', kind: 'image' }],
  });
  await page.evaluate(
    (localId) =>
      (
        window as unknown as { __outbox: { ack(chatId: string, localId: string): void } }
      ).__outbox.ack('c-e2e', localId),
    first!.localId,
  );
  await expect.poll(async () => (await inputs(page)).map((e) => e.message)).toEqual(['one', 'two']);
  expect(spawns).toHaveLength(1);
});

test('a turn whose upload a reload cut off uploads and sends after it', async ({ page }) => {
  const uploads: Route[] = [];
  await page.route('**/api/chats/*/attachment', (r) => {
    uploads.push(r);
  });
  await page.goto(CHAT);
  await page.getByTestId('composer-input').fill('resume me');
  await attachPng(page, 'shot.png');
  await page.getByTestId('send-btn').click();
  await expect.poll(() => uploads.length).toBe(1);
  // Stored: the turn is on disk before anything of it has been delivered.
  await expect
    .poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('outbox/'))))
    .toBe(true);

  await page.reload();
  await expect.poll(() => uploads.length).toBe(2);
  await uploads[1]!.fulfill(
    json({
      ok: true,
      ref: { id: 'u1', name: 'shot.png', mimeType: 'image/png', kind: 'image', url: '/x/u1' },
    }),
  );
  await expect.poll(async () => (await inputs(page)).length).toBe(1);
  expect((await inputs(page))[0]).toMatchObject({
    chatId: 'chat_md',
    message: 'resume me',
    attachments: [{ id: 'u1', name: 'shot.png', kind: 'image' }],
  });
});
