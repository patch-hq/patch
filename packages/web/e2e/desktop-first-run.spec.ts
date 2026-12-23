// The desktop app's first-run page (packages/desktop/src/setup/setup.html,
// spec/05 § Desktop first run): Welcome (Set up Patch / Add to my Patch), Name
// this device, Where should your server live?, Setting up Patch, Install on that
// computer, and Add to my Patch with its eight-character
// code, with the shell's bridge (`window.patchSetup`) stood in for by a
// recorder so the page can be driven on its own, in a real browser.

import { expect, test, type Page } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGE = `file://${join(dirname(fileURLToPath(import.meta.url)), '../../desktop/src/setup/setup.html')}`;

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w['__chosen'] = [];
    w['patchSetup'] = {
      defaultName: () => Promise.resolve('Test Mac'),
      choose: (c: unknown) => (w['__chosen'] as unknown[]).push(c),
      onProgress: (cb: (m: string) => void) => (w['__progress'] = cb),
      onFail: (cb: (m: string) => void) => (w['__fail'] = cb),
    };
  });
  await page.goto(PAGE);
}

// Set up Patch → This computer → Name this device → Continue sends the choice.
async function chooseSetup(page: Page): Promise<void> {
  await page.getByTestId('choose-setup').click();
  await page.getByTestId('where-here').click();
  await expect(page.getByTestId('computer-name')).toHaveValue('Test Mac');
  await page.getByTestId('start').click();
}

// Add to my Patch → Name this device → Continue opens the code form.
async function chooseJoin(page: Page): Promise<void> {
  await page.getByTestId('choose-join').click();
  await expect(page.getByTestId('computer-name')).toHaveValue('Test Mac');
  await page.getByTestId('start').click();
}

// Set up Patch → Another device → Name this device → Continue opens Install on that computer.
async function chooseOther(page: Page): Promise<void> {
  await page.getByTestId('choose-setup').click();
  await page.getByTestId('where-other').click();
  await expect(page.getByTestId('computer-name')).toHaveValue('Test Mac');
  await page.getByTestId('start').click();
}

async function typeCode(page: Page, code: string): Promise<void> {
  await page.getByTestId('code-0').focus();
  await page.keyboard.type(code);
}

const chosen = (page: Page): Promise<unknown[]> =>
  page.evaluate(() => (window as never as { __chosen: unknown[] }).__chosen);
const progress = (page: Page, m: string): Promise<void> =>
  page.evaluate((x) => (window as never as { __progress(m: string): void }).__progress(x), m);
const fail = (page: Page, m: string): Promise<void> =>
  page.evaluate((x) => (window as never as { __fail(m: string): void }).__fail(x), m);

test.describe('first run', () => {
  test('welcomes with two choices and nothing else', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('heading', { name: 'Welcome to Patch' })).toBeVisible();
    await expect(page.getByTestId('choose-setup')).toContainText('Set up Patch');
    await expect(page.getByTestId('choose-setup')).toContainText('Start fresh on this device');
    await expect(page.getByTestId('choose-join')).toContainText('Add to my Patch');
    await expect(page.getByTestId('choose-join')).toContainText(
      'I already use Patch on another device',
    );
    await expect(page.getByTestId('name-form')).toBeHidden();
    await expect(page.getByTestId('join-form')).toBeHidden();
    await expect(page.getByTestId('error')).toBeHidden();
  });

  test('both paths name the device first; it is prefilled, trimmed and required', async ({
    page,
  }) => {
    await open(page);
    await page.getByTestId('choose-setup').click();
    await page.getByTestId('where-here').click();
    await page.getByTestId('computer-name').fill('   ');
    await page.getByTestId('start').click();
    await expect(page.getByTestId('form-error')).toContainText('Give this device a name');
    expect(await chosen(page)).toEqual([]);
    await page.getByTestId('computer-name').fill('  Studio  ');
    await page.getByTestId('start').click();
    expect(await chosen(page)).toEqual([{ kind: 'local', name: 'Studio' }]);

    await open(page);
    await page.getByTestId('choose-join').click();
    await expect(page.getByTestId('computer-name')).toHaveValue('Test Mac');
    await page.getByTestId('name-back').click();
    await expect(page.getByTestId('choose-setup')).toBeVisible();
  });

  test('Set up Patch asks where the server lives, with two choices and Back', async ({ page }) => {
    await open(page);
    await page.getByTestId('choose-setup').click();
    await expect(
      page.getByRole('heading', { name: 'Where should your server live?' }),
    ).toBeVisible();
    await expect(page.getByTestId('where-here')).toHaveText('This computer');
    await expect(page.getByTestId('where-other')).toHaveText('Another device');
    await page.getByTestId('where-back').click();
    await expect(page.getByTestId('welcome')).toBeVisible();
    await page.getByTestId('choose-setup').click();
    await page.getByTestId('where-other').click();
    await page.getByTestId('name-back').click();
    await expect(page.getByTestId('where')).toBeVisible();
  });

  test('This computer sends the local choice', async ({ page }) => {
    await open(page);
    await chooseSetup(page);
    expect(await chosen(page)).toEqual([{ kind: 'local', name: 'Test Mac' }]);
  });

  test('Another device shows the install command, and Copy puts exactly it on the clipboard', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page);
    await chooseOther(page);
    await expect(page.getByRole('heading', { name: 'Install on that computer' })).toBeVisible();
    await expect(page.getByTestId('join-form')).toContainText('Run this on it');
    await expect(page.getByTestId('join-form')).toContainText('Paste the code it prints');
    await expect(page.getByText('Linked devices')).toBeHidden();
    const command = (await page.getByTestId('install-command').textContent())!;
    expect(command).toMatch(/^curl -fsSL https:\/\/\S+\/install\.sh \| sh$/);
    await page.getByTestId('copy-command').click();
    await expect(page.getByTestId('copy-command')).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
  });

  test('Another device starts in paste mode, the boxes are one toggle away, and a pasted code is sent as remote', async ({
    page,
  }) => {
    await open(page);
    await chooseOther(page);
    await expect(page.getByTestId('pairing-code')).toBeFocused();
    await expect(page.getByTestId('code-boxes')).toBeHidden();
    await page.getByTestId('toggle-paste').click();
    await expect(page.getByTestId('code-boxes')).toBeVisible();
    await page.getByTestId('toggle-paste').click();
    await page.getByTestId('pairing-code').fill(' patch-pair://?nonce=abc ');
    await page.getByTestId('connect').click();
    expect(await chosen(page)).toEqual([
      { kind: 'remote', input: 'patch-pair://?nonce=abc', host: { name: 'Test Mac' } },
    ]);
    await expect(page.getByRole('heading', { name: 'Setting up Patch' })).toBeVisible();
  });

  test('on Another device a refused code returns to the form with the code still there', async ({
    page,
  }) => {
    await open(page);
    await chooseOther(page);
    await page.getByTestId('pairing-code').fill('patch-pair://?nonce=old');
    await page.getByTestId('connect').click();
    await fail(page, 'That code is not right. Check it and try again.');
    await page.getByTestId('retry').click();
    await expect(page.getByRole('heading', { name: 'Install on that computer' })).toBeVisible();
    await expect(page.getByTestId('pairing-code')).toHaveValue('patch-pair://?nonce=old');
  });

  test('Back from Install on that computer returns to the name', async ({ page }) => {
    await open(page);
    await chooseOther(page);
    await page.getByTestId('back').click();
    await expect(page.getByTestId('name-form')).toBeVisible();
  });

  test('Another device fits at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await chooseOther(page);
    const card = (await page.getByTestId('join-form').boundingBox())!;
    for (const id of ['install-command', 'copy-command', 'pairing-code', 'connect']) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(Math.min(card.x + card.width, 390));
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });

  test('Set up Patch shows the full-window progress with its four steps', async ({ page }) => {
    await open(page);
    await chooseSetup(page);
    expect(await chosen(page)).toEqual([{ kind: 'local', name: 'Test Mac' }]);
    await expect(page.getByRole('heading', { name: 'Setting up Patch' })).toBeVisible();
    await expect(page.getByTestId('name-form')).toBeHidden();
    await progress(page, 'server');
    const steps = page.getByTestId('steps').locator('li');
    await expect(steps).toHaveText([
      'Start Patch',
      'Create your account',
      'Set up this device',
      'Connect',
    ]);
    await expect(steps.nth(0)).toHaveAttribute('data-state', 'active');
    const bar = page.getByTestId('bar');
    await expect.poll(() => bar.evaluate((e) => (e as HTMLElement).style.width)).toBe('13%');
    await progress(page, 'host');
    await expect(steps.nth(0)).toHaveAttribute('data-state', 'done');
    await expect(steps.nth(1)).toHaveAttribute('data-state', 'done');
    await expect(steps.nth(2)).toHaveAttribute('data-state', 'active');
    await expect(steps.nth(3)).toHaveAttribute('data-state', 'pending');
    await expect.poll(() => bar.evaluate((e) => (e as HTMLElement).style.width)).toBe('63%');
  });

  test('a failed step is marked, the error is in words, and Try again returns to the name still filled in', async ({
    page,
  }) => {
    await open(page);
    await page.getByTestId('choose-setup').click();
    await page.getByTestId('where-here').click();
    await page.getByTestId('computer-name').fill('Studio');
    await page.getByTestId('start').click();
    await progress(page, 'host');
    await fail(page, 'Installing the host failed (1):\ncurl: (7)');
    const steps = page.getByTestId('steps').locator('li');
    await expect(steps.nth(2)).toHaveAttribute('data-state', 'failed');
    await expect(steps.nth(1)).toHaveAttribute('data-state', 'done');
    await expect(page.getByTestId('error')).toContainText('curl: (7)');
    await page.getByTestId('retry').click();
    await expect(page.getByTestId('steps')).toBeHidden();
    await expect(page.getByTestId('computer-name')).toHaveValue('Studio');
    await expect(page.getByTestId('start')).toBeEnabled();
  });

  test('Add to my Patch gives the numbered steps, eight boxes and Connect that waits for eight characters', async ({
    page,
  }) => {
    await open(page);
    await chooseJoin(page);
    await expect(page.getByRole('heading', { name: 'Add to my Patch' })).toBeVisible();
    await expect(page.getByTestId('join-form')).toContainText(
      'Settings → Linked devices → Link a device',
    );
    await expect(page.getByTestId('join-form')).toContainText('Type the code it shows');
    await expect(page.getByTestId('code-0')).toBeFocused();
    await expect(page.getByTestId('connect')).toBeDisabled();
    await typeCode(page, '7kqm4x2');
    await expect(page.getByTestId('connect')).toBeDisabled();
    await page.keyboard.type('p');
    await expect(page.getByTestId('connect')).toBeEnabled();
    await expect(page.getByTestId('code-0')).toHaveValue('7');
    await expect(page.getByTestId('code-7')).toHaveValue('P');
  });

  test('Connect sends the typed code and the device name; joining always sets up a host', async ({
    page,
  }) => {
    await open(page);
    await page.getByTestId('choose-join').click();
    await page.getByTestId('computer-name').fill('Work Mac');
    await page.getByTestId('start').click();
    await typeCode(page, '7KQM4X2P');
    await page.getByTestId('connect').click();
    expect(await chosen(page)).toEqual([
      { kind: 'code', code: '7KQM4X2P', host: { name: 'Work Mac' } },
    ]);
    await expect(page.getByRole('heading', { name: 'Setting up Patch' })).toBeVisible();
    await progress(page, 'pair');
    await expect(page.getByTestId('steps').locator('li')).toHaveText([
      'Add to your Patch',
      'Set up this device',
      'Connect',
    ]);
    await expect(page.getByTestId('run-here')).toHaveCount(0);
  });

  test('a code can be pasted whole into the boxes, with letters of any case and a dash', async ({
    page,
  }) => {
    await open(page);
    await chooseJoin(page);
    await page.getByTestId('code-0').focus();
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text', ' 7kq–m4x2p ');
      document
        .getElementById('c0')!
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
    });
    await expect(page.getByTestId('connect')).toBeEnabled();
    await expect(page.getByTestId('code-3')).toHaveValue('M');
  });

  test('Backspace steps back through the boxes, and characters Patch never uses are ignored', async ({
    page,
  }) => {
    await open(page);
    await chooseJoin(page);
    await typeCode(page, '0O1IL7K');
    await expect(page.getByTestId('code-0')).toHaveValue('7');
    await expect(page.getByTestId('code-1')).toHaveValue('K');
    await page.keyboard.press('Backspace');
    await expect(page.getByTestId('code-1')).toHaveValue('');
    await expect(page.getByTestId('code-1')).toBeFocused();
  });

  test('"Paste a full pairing code instead" swaps the boxes for the old paste, with the same steps', async ({
    page,
  }) => {
    await open(page);
    await chooseJoin(page);
    await page.getByTestId('toggle-paste').click();
    await expect(page.getByTestId('join-form')).toContainText(
      'Settings → Linked devices → Link a device',
    );
    await expect(page.getByTestId('code-boxes')).toBeHidden();
    await expect(page.getByTestId('pairing-code')).toBeFocused();
    await expect(page.getByTestId('connect')).toBeDisabled();
    await page.getByTestId('pairing-code').fill('  patch-pair://?nonce=abc&relay=wss%3A%2F%2Fr \n');
    await page.getByTestId('connect').click();
    expect(await chosen(page)).toEqual([
      {
        kind: 'remote',
        input: 'patch-pair://?nonce=abc&relay=wss%3A%2F%2Fr',
        host: { name: 'Test Mac' },
      },
    ]);
  });

  test('a refused code says why, and Try again returns to the form with the code still typed', async ({
    page,
  }) => {
    await open(page);
    await chooseJoin(page);
    await typeCode(page, '7KQM4X2P');
    await page.getByTestId('connect').click();
    await progress(page, 'pair');
    await fail(page, 'That code is not right. Check it and try again.');
    await expect(page.getByTestId('steps').locator('li').nth(0)).toHaveAttribute(
      'data-state',
      'failed',
    );
    await expect(page.getByTestId('error')).toHaveText(
      'That code is not right. Check it and try again.',
    );
    await page.getByTestId('retry').click();
    await expect(page.getByTestId('join-form')).toBeVisible();
    await expect(page.getByTestId('code-0')).toHaveValue('7');
    await expect(page.getByTestId('code-7')).toHaveValue('P');
    await expect(page.getByTestId('connect')).toBeEnabled();
  });

  test('a failed pasted code returns to the paste, still pasted in', async ({ page }) => {
    await open(page);
    await chooseJoin(page);
    await page.getByTestId('toggle-paste').click();
    await page.getByTestId('pairing-code').fill('patch-pair://x?nonce=old');
    await page.getByTestId('connect').click();
    await fail(page, 'pairing nonce expired');
    await page.getByTestId('retry').click();
    await expect(page.getByTestId('pairing-code')).toHaveValue('patch-pair://x?nonce=old');
    await expect(page.getByTestId('connect')).toBeEnabled();
  });

  test('Back from the code returns to the name', async ({ page }) => {
    await open(page);
    await chooseJoin(page);
    await page.getByTestId('back').click();
    await expect(page.getByTestId('name-form')).toBeVisible();
    await expect(page.getByTestId('join-form')).toBeHidden();
  });

  test('on a phone-sized window the card still fits and the footer stays inside it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await open(page);
    await chooseJoin(page);
    const card = await page.getByTestId('join-form').boundingBox();
    expect(card!.x).toBeGreaterThanOrEqual(0);
    expect(card!.x + card!.width).toBeLessThanOrEqual(390);
    const connect = await page.getByTestId('connect').boundingBox();
    expect(connect!.x + connect!.width).toBeLessThanOrEqual(card!.x + card!.width);
    const last = await page.getByTestId('code-7').boundingBox();
    expect(last!.x + last!.width).toBeLessThanOrEqual(card!.x + card!.width);
    await page.screenshot({ path: 'test-results/join-390.png' });
  });
});
