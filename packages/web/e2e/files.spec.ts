import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { test, expect, type Page } from '@playwright/test';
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

  test('a new file from the sidebar goes in the folder shown, and a name already used is said', async ({
    page,
  }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.getByTestId('new-file-button').click();
    await expect(page.getByTestId('new-file-name')).toBeFocused();
    await expect(page.getByTestId('new-file-folder')).toHaveAttribute('data-folder', HOME);
    await expect(page.getByTestId('new-file-create')).toBeDisabled();
    await page.keyboard.type('todo.txt');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('new-file-error')).toHaveText('todo.txt already exists');
    await page.getByTestId('new-file-name').fill('ideas.md');
    await expect(page.getByTestId('new-file-error')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('new-file')).toHaveCount(0);
    await expect(page.getByTestId('file-path')).toContainText('ideas.md');
    expect(host.files.get(`${HOME}/ideas.md`)).toBe('');
  });

  test('a new file from a chat starts in its folder, and another can be picked', async ({
    page,
  }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByRole('button', { name: 'New tab' }).click();
    await page.getByRole('menuitem', { name: 'New file' }).click();
    const folder = page.getByTestId('new-file-folder');
    await expect(folder).toHaveAttribute('data-folder', PROJECT);
    await page.getByTestId('new-file-name').fill('ideas.md');
    await folder.click();
    await expect(page.getByTestId('folder-popup')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('folder-popup')).toHaveCount(0);
    await expect(page.getByTestId('new-file')).toBeVisible();
    await folder.click();
    await page.getByTestId('folder-picker-search').fill('/etc');
    await page.getByTestId('folder-use-typed').click();
    await expect(folder).toHaveAttribute('data-folder', '/etc');
    await page.getByTestId('new-file-create').click();
    await expect(page.getByTestId('file-path')).toContainText('ideas.md');
    expect(host.files.has('/etc/ideas.md')).toBe(true);
  });

  test('find searches the host of the file in front, not the one the sidebar was left on', async ({
    page,
  }) => {
    await fakeHost(page, SEED);
    await page.addInitScript(() =>
      localStorage.setItem(
        'patch.files.ui.v1',
        JSON.stringify({ mode: 'chats', hostId: 'elsewhere' }),
      ),
    );
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await expect(page.getByRole('button', { name: 'New tab' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+p');
    await expect(page.getByTestId('quick-open-scope')).not.toContainText('elsewhere');
    await page.getByTestId('quick-open-input').fill(`${HOME}/todo.txt`);
    await page.getByTestId('quick-open-path').click();
    await expect(page.locator('.cm-content')).toContainText('water the plants');
    await page.keyboard.press('ControlOrMeta+p');
    await expect(page.getByTestId('quick-open-scope')).not.toContainText('elsewhere');
    await expect(page.getByTestId('quick-open-new')).toBeVisible();
  });

  test('find makes a file at a typed path that is not there', async ({ page }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.keyboard.press('ControlOrMeta+p');
    await page.getByTestId('quick-open-input').fill('/etc/ideas.md');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('quick-open')).toHaveCount(0);
    await expect(page.getByTestId('new-file-name')).toHaveValue('ideas.md');
    await page.getByTestId('new-file-create').click();
    await expect(page.getByTestId('file-path')).toContainText('ideas.md');
    expect(host.files.has('/etc/ideas.md')).toBe(true);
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

  const LONG = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');

  test('a long file scrolls inside its tab', async ({ page }) => {
    await fakeHost(page, { [`${HOME}/long.txt`]: LONG });
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'long.txt' }).click();
    await expect(page.locator('.cm-content')).toContainText('line 1');
    await expect(page.getByTestId('file-save-state')).toBeInViewport();
    await page.getByTestId('file-editor').hover();
    await page.mouse.wheel(0, 100_000);
    await expect(page.locator('.cm-content')).toContainText('line 300');
    await expect(page.getByText('line 300', { exact: true })).toBeInViewport();
  });

  test('chats and files share the group: neither takes the other away', async ({ page }) => {
    await fakeHost(page, { ...SEED, [`${PROJECT}/other.md`]: 'other' });
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    const tabs = page.locator('.pane-tab');
    await page.getByTestId('chat-tool-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'notes.md' }).click();
    await expect(tabs).toHaveCount(2);
    await page.getByTestId('file-row').filter({ hasText: 'other.md' }).click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toContainText('other.md');
    await page.getByTestId('sidebar-mode-chats').click();
    await page.getByTestId('chat-row-chat_md').click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(0)).toContainText('July Seasonal Food');
    await tabs.nth(1).click();
    await expect(page.locator('.cm-content')).toContainText('other');
    await page.getByTestId('sidebar-mode-files').click();
    await expect(tabs).toHaveCount(2);
  });

  test('favourites are added from the tree, opened, and removed', async ({ page }) => {
    await fakeHost(page, SEED);
    const saved = { ...DEFAULT_SHARED_SETTINGS };
    await page.route('**/api/settings', (r) => {
      if (r.request().method() !== 'PATCH') return r.fallback();
      Object.assign(saved, r.request().postDataJSON());
      return r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ preferences: saved }),
      });
    });
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('chat-tool-files').click();
    await expect(page.getByTestId('favourites')).toHaveCount(0);
    for (const name of ['notes.md', 'src']) {
      await page.getByTestId('file-row').filter({ hasText: name }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Add to favourites' }).click();
      await expect(page.getByTestId('favourite-row').filter({ hasText: name })).toBeVisible();
    }
    await expect(page.getByTestId('favourite-row')).toHaveText(['src', 'notes.md']);
    await page.getByTestId('favourite-row').filter({ hasText: 'notes.md' }).click();
    await expect(page.locator('.cm-content')).toContainText('Sow the beans.');
    await page.getByTestId('favourite-row').filter({ hasText: 'src' }).click();
    await expect(page.getByTestId('tree-root')).toHaveText('src');
    await page
      .getByTestId('favourite-row')
      .filter({ hasText: 'notes.md' })
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove from favourites' }).click();
    await expect(page.getByTestId('favourite-row')).toHaveText(['src']);
  });

  test('recent agent edits start folded, and stay as they were left', async ({ page }) => {
    await fakeHost(page, SEED);
    await page.route('**/api/hosts/d1/files/recent**', (r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          changes: [{ path: NOTES, chatId: 'chat_md', state: 'done', at: Date.now() }],
        }),
      }),
    );
    await page.goto(HARNESS);
    await page.getByTestId('sidebar-mode-files').click();
    const toggle = page.getByTestId('changed-list-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('changed-row')).toHaveCount(0);
    await toggle.click();
    await expect(page.getByTestId('changed-row')).toContainText('notes.md');
    await page.reload();
    await expect(page.getByTestId('changed-row')).toContainText('notes.md');
  });

  /** Notes open as a second tab beside the chat, the sidebar on its folder. */
  const openNotes = async (page: Page): Promise<void> => {
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('chat-tool-files').click();
    await page.getByTestId('file-row').filter({ hasText: 'notes.md' }).click();
    await expect(page.locator('.cm-content')).toContainText('Sow the beans.');
  };

  test('deleting an open file closes its tab', async ({ page }) => {
    await fakeHost(page, SEED);
    await openNotes(page);
    await page.getByTestId('file-row').filter({ hasText: 'notes.md' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('.pane-tab')).toHaveCount(1);
    await expect(page.getByTestId('file-tab')).toHaveCount(0);
  });

  test('renaming a file, then the folder it is in, takes the open tab along', async ({ page }) => {
    const host = await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('chat-tool-files').click();
    const row = (name: string) => page.getByTestId('file-row').filter({ hasText: name });
    const renameTo = async (name: string, to: string): Promise<void> => {
      await row(name).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename' }).click();
      await page.getByRole('dialog').getByRole('textbox').fill(to);
      await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
    };
    await row('src').click();
    await row('main.ts').click();
    await expect(page.locator('.cm-content')).toContainText('answer');
    await renameTo('main.ts', 'first.ts');
    await expect(page.locator('.pane-tab').nth(1)).toContainText('first.ts');
    await renameTo('src', 'lib');
    await expect(page.getByTestId('file-path')).toContainText('lib');
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('// kept');
    await expect
      .poll(() => host.files.get(`${PROJECT}/lib/first.ts`))
      .toBe('export const answer = 42;\n// kept');
  });

  test('an edit that could not be saved keeps its mark behind another tab, and closing asks', async ({
    page,
  }) => {
    const host = await fakeHost(page, SEED);
    host.refuseSaves = true;
    await openNotes(page);
    await page.locator('.cm-content').click();
    await page.keyboard.type('mine ');
    const tab = page.locator('.pane-tab').nth(1);
    const dot = tab.locator('.pane-tab-dirty-dot');
    await expect(dot).toBeVisible();
    await page.locator('.pane-tab').nth(0).click();
    await expect(page.getByTestId('file-tab')).toHaveCount(0);
    await expect(dot).toBeVisible();
    await tab.click({ button: 'middle' });
    await expect(page.getByText('Discard unsaved changes to notes.md?')).toBeVisible();
    host.refuseSaves = false;
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page.locator('.pane-tab')).toHaveCount(1);
    await page.getByTestId('file-row').filter({ hasText: 'notes.md' }).click();
    await expect(page.locator('.cm-content')).toContainText('Sow the beans.');
    await expect(page.locator('.cm-content')).not.toContainText('mine');
    expect(host.writes).toEqual([]);
  });

  test('the tree works from the keyboard', async ({ page }) => {
    await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await page.getByTestId('chat-tool-files').click();
    const tree = page.getByRole('tree', { name: 'Files' });
    await expect(page.getByTestId('file-row').filter({ hasText: 'src' })).toBeVisible();
    await tree.focus();
    await page.keyboard.press('Home');
    const at = page.locator('.fx-row.at');
    while (!(await at.textContent())?.includes('src')) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('file-row').filter({ hasText: 'main.ts' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(at).toContainText('main.ts');
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tree).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.cm-content')).toContainText('answer');
    await tree.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(at).toContainText('src');
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('file-row').filter({ hasText: 'main.ts' })).toHaveCount(0);
  });

  test('the folder button opens the sidebar when it is shut', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await fakeHost(page, SEED);
    await page.goto(`${HARNESS}?chat=chat_link_file`);
    await expect(page.getByTestId('files-sidebar')).toHaveCount(0);
    await page.getByTestId('chat-tool-files').click();
    await expect(page.getByTestId('files-sidebar')).toBeInViewport();
  });
});
