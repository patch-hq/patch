import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';
import { startRealStack, type RealStack } from './support/realStack.js';

// A job made in the editor, against a REAL server: the id the app gives it is one the server takes.

const CHAT = 'chat-job-create';
const FOLDER = '/home/pat/photos';
let stack: RealStack;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stack = await startRealStack();
  await stack.seedChat(CHAT, 1);
  // A new job starts in the most recent chat's folder, and never in a temporary one like the harness's.
  stack.harness.link.send({
    type: 'chat.state',
    chatId: CHAT,
    permissionMode: 'bypassPermissions',
    chatStatus: { state: 'idle', since: 0 },
    lastUpdated: Date.now(),
    pinned: false,
    pinnedAt: null,
    status: 'active',
    name: 'photos',
    preview: '',
    folder: FOLDER,
  } as WireEvent);
});

test.afterAll(async () => {
  await stack?.close();
});

test('a job created in the editor is on the server, and so is its duplicate', async ({ page }) => {
  const jwt = await stack.credential('job-create');
  await page.addInitScript((token) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', token);
  }, jwt);
  const jobs = async (): Promise<Array<{ id: string; name: string }>> => {
    const res = await stack.harness.built.app.inject({
      method: 'GET',
      url: '/api/jobs',
      headers: { authorization: `Bearer ${jwt}` },
    });
    return (res.json() as { jobs: Array<{ id: string; name: string }> }).jobs;
  };

  await page.goto(`${stack.appUrl}/app/jobs/new`);
  await page.getByTestId('job-name').fill('Morning check');
  await page.getByTestId('job-spawn-prompt').fill('Say good morning.');
  await expect(page.getByTestId('job-spawn-folder')).toHaveAttribute('data-folder', FOLDER);
  await page.getByTestId('job-save').click();
  await expect.poll(async () => (await jobs()).map((j) => j.name)).toEqual(['Morning check']);
  const [made] = await jobs();
  await expect(page).toHaveURL(new RegExp(`/jobs/${made?.id}$`));

  await page.goto(`${stack.appUrl}/app/jobs`);
  await page.getByTestId(`job-more-${made?.id}`).click();
  await page.getByText('Duplicate', { exact: true }).click();
  await page.getByTestId('job-save').click();
  await expect.poll(async () => (await jobs()).length).toBe(2);
});
