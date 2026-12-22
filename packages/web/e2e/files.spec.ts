import { test, expect } from '@playwright/test';
import { chordLabel } from './support/keyboard.js';
import { fakeHost, HOME, PROJECT } from './support/hostFiles.js';

test.use({ viewport: { width: 1280, height: 800 } });

const HARNESS = '/app/dev-harness.html';
const NOTES = `${PROJECT}/notes.md`;
const SEED = {
  [NOTES]: '# Notes\n\nSow the beans.\n',
  [`${PROJECT}/src/main.ts`]: 'export const answer = 42;\n',
  [`${PROJECT}/logo.png`]: 'png',
  [`${HOME}/todo.txt`]: 'water the plants\n',
  '/etc/hosts': '127.0.0.1 localhost\n',
};

const shot = (name: string): string => `../../design/files-refactor/built/${name}.png`;

test.describe('Files', () => {
  test('no chat: the explorer opens on the home folder and a file opens as a tab', async ({
    page,
  }) => {
    await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    await expect(page.getByTestId('file-row').filter({ hasText: 'todo.txt' })).toBeVisible();
    await page.getByTestId('file-row').filter({ hasText: 'todo.txt' }).click();
    await expect(page.getByTestId('file-tab')).toBeVisible();
    await expect(page.locator('.cm-content')).toContainText('water the plants');
    await expect(page.getByTestId('file-save-state')).toContainText('Saved');
    await page.screenshot({ path: shot('1-no-chat') });
  });

  test('a link in a chat opens the file beside the chat', async ({ page }) => {
    await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('link-file-in-files').click();
    await expect(page.getByTestId('file-tab')).toBeVisible();
    await expect(page.locator('.cm-content')).toContainText('Sow the beans.');
    await expect(page.getByTestId('file-path')).toContainText('notes.md');
    await page.screenshot({ path: shot('2-link-from-chat') });
  });

  test("this chat's project: the folder button shows the chat's folder with its files", async ({
    page,
  }) => {
    await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('chat-tool-files').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    await expect(page.getByTestId('tree-path')).toContainText('portfolio');
    await expect(page.getByTestId('file-row').filter({ hasText: 'notes.md' })).toBeVisible();
    await page.getByTestId('file-row').filter({ hasText: 'src' }).click();
    await expect(page.getByTestId('file-row').filter({ hasText: 'main.ts' })).toBeVisible();
    await page.screenshot({ path: shot('3-this-chats-project') });
  });

  test('somewhere else: / from the path bar, Go to folder, and a typed path in find', async ({
    page,
  }) => {
    await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.getByRole('button', { name: '/' }).first().click();
    await expect(page.getByTestId('file-row').filter({ hasText: 'etc' })).toBeVisible();

    await page.getByTestId('folder-menu').click();
    await page.getByTestId('goto-folder').fill('/etc');
    await page.getByTestId('goto-folder').press('Enter');
    await expect(page.getByTestId('file-row').filter({ hasText: 'hosts' })).toBeVisible();
    await page.screenshot({ path: shot('4-somewhere-else') });

    await page.keyboard.press(`ControlOrMeta+p`);
    await expect(page.getByTestId('quick-open')).toBeVisible();
    await page.getByTestId('quick-open-input').fill(`${HOME}/todo.txt`);
    await page.getByTestId('quick-open-path').click();
    await expect(page.locator('.cm-content')).toContainText('water the plants');
  });

  test('find shows the shortcut it is bound to', async ({ page }) => {
    await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await expect(page.getByTestId('find-button')).toHaveAttribute(
      'title',
      new RegExp(chordLabel('P').replace(/[+]/g, '\\+')),
    );
  });

  test('typing autosaves over the version it was opened at', async ({ page }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'todo.txt' }).click();
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('feed the cat');
    await expect(page.getByTestId('file-save-state')).toContainText('Unsaved');
    await expect.poll(() => host.writes.length).toBe(1);
    expect(host.files.get(`${HOME}/todo.txt`)).toBe('water the plants\nfeed the cat');
    await expect(page.getByTestId('file-save-state')).toContainText('Saved');
  });

  test('a file changed on disk under unsaved edits shows the differences and holds the save', async ({
    page,
  }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'todo.txt' }).click();
    await expect(page.locator('.cm-content')).toContainText('water the plants');
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('mine');
    const version = host.touch(`${HOME}/todo.txt`, 'water the plants\ntheirs\n');
    await page.evaluate(
      ([path, v]) => {
        const w = window as unknown as {
          __filesStore: { getState(): { invalidate(h: string, p: string, v: string): void } };
        };
        w.__filesStore.getState().invalidate('d1', path!, v!);
      },
      [`${HOME}/todo.txt`, version],
    );
    await expect(page.getByTestId('file-save-state')).toContainText(/changed on disk/i);
    await expect(page.locator('.cm-undo-change').first()).toBeVisible();
    await page.screenshot({ path: shot('5-conflict') });
    expect(host.writes).toHaveLength(0);

    await page.keyboard.type('!');
    await expect.poll(() => host.writes.length).toBe(1);
    await expect(page.getByTestId('file-save-state')).toContainText('Saved');
  });

  test('an agent editing the file live shows its note and the new text arrives', async ({
    page,
  }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'todo.txt' }).click();
    await expect(page.locator('.cm-content')).toContainText('water the plants');
    const version = host.touch(`${HOME}/todo.txt`, 'water the plants\nagent line\n');
    await page.evaluate(
      ([path, v]) => {
        const w = window as unknown as {
          __filesStore: {
            getState(): {
              setAgentEditing(h: string, p: string, on: boolean): void;
              invalidate(h: string, p: string, v: string): void;
            };
          };
        };
        const c = (
          window as unknown as {
            __changesStore: { getState(): { note(h: string, c: object): void } };
          }
        ).__changesStore;
        c.getState().note('d1', {
          path,
          chatId: 'chat_link_file',
          state: 'editing',
          at: Date.now(),
        });
        const s = w.__filesStore.getState();
        s.setAgentEditing('d1', path!, true);
        s.invalidate('d1', path!, v!);
      },
      [`${HOME}/todo.txt`, version],
    );
    await expect(page.getByTestId('file-agent-note')).toBeVisible();
    await expect(page.locator('.cm-content')).toContainText('agent line');
    expect(host.writes).toHaveLength(0);
  });

  test('an image previews instead of opening in the editor', async ({ page }) => {
    await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('chat-tool-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'logo.png' }).click();
    await expect(page.getByTestId('file-preview')).toBeVisible();
    await expect(page.getByTestId('file-editor')).toHaveCount(0);
  });
});
