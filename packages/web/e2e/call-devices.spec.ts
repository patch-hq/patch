import { test, expect, type Page } from '@playwright/test';

// Real-browser e2e (dev harness, real CSS, no backend) for spec/07 § The call's audio devices:
// the call bar's picker lists the microphones and speakers the browser has, lights the ones
// the call is on, moves the live call's sound to the one pressed, and follows a headset
// arriving or leaving. The browser's device list is stood in for, so a Bluetooth device can
// come and go.
const CALL = '/app/dev-harness.html?chat=thread_manager&voice=call';

type Win = { __sinks: string[]; __plug(on: boolean): void };

async function fakeDevices(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Dev = { kind: string; deviceId: string; groupId: string; label: string };
    const built: Dev[] = [
      { kind: 'audioinput', deviceId: 'default', groupId: 'g1', label: 'Default - Built-in Mic' },
      { kind: 'audioinput', deviceId: 'mic-built', groupId: 'g1', label: 'Built-in Mic' },
      { kind: 'audiooutput', deviceId: 'default', groupId: 'g1', label: 'Default - Speakers' },
      { kind: 'audiooutput', deviceId: 'spk-built', groupId: 'g1', label: 'Built-in Speakers' },
    ];
    const buds: Dev[] = [
      { kind: 'audioinput', deviceId: 'mic-buds', groupId: 'g2', label: 'Buds Mic' },
      { kind: 'audiooutput', deviceId: 'spk-buds', groupId: 'g2', label: 'Buds' },
    ];
    const w = window as unknown as Win & { __devices: Dev[] };
    w.__devices = built;
    w.__sinks = [];
    const md = navigator.mediaDevices;
    md.enumerateDevices = async () => w.__devices as unknown as MediaDeviceInfo[];
    w.__plug = (on) => {
      w.__devices = on ? [...built, ...buds] : built;
      md.dispatchEvent(new Event('devicechange'));
    };
    // The page records where its sound is sent; the browser's own routing is not under test.
    (AudioContext.prototype as unknown as { setSinkId: unknown }).setSinkId = async function (
      id: unknown,
    ) {
      w.__sinks.push(String(id));
    };
  });
}

const plug = (page: Page, on: boolean) =>
  page.evaluate((v) => (window as unknown as Win).__plug(v), on);
const sinks = (page: Page) => page.evaluate(() => (window as unknown as Win).__sinks);

test.describe('call devices', () => {
  test('the picker lists the devices, lights what the call is on and follows a headset', async ({
    page,
  }) => {
    await fakeDevices(page);
    await page.goto(CALL);
    await page.getByTestId('voice-bar-devices').click();
    const speakers = page.getByTestId('call-output-item');
    await expect(speakers).toHaveText(['Built-in Speakers']);
    await expect(speakers.first()).toHaveAttribute('aria-checked', 'true');

    // A Bluetooth headset connects: it is offered, and the call stays where it was.
    await plug(page, true);
    await expect(speakers).toHaveText(['Built-in Speakers', 'Buds']);
    await expect(speakers.first()).toHaveAttribute('aria-checked', 'true');

    // Pressing it moves the call's sound there and lights it.
    await speakers.nth(1).click();
    await expect(speakers.nth(1)).toHaveAttribute('aria-checked', 'true');
    await expect(speakers.first()).toHaveAttribute('aria-checked', 'false');
    expect(await sinks(page)).toContain('spk-buds');

    // The headset goes: the call is back on the system default and the picker says so.
    await plug(page, false);
    await expect(speakers).toHaveText(['Built-in Speakers']);
    await expect(speakers.first()).toHaveAttribute('aria-checked', 'true');

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('voice-bar-device-menu')).toHaveCount(0);
  });

  for (const width of [900, 420]) {
    test(`at ${width}px the bar keeps its controls on screen and the menu fits the window`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 700 });
      await fakeDevices(page);
      await page.goto(CALL);
      await expect(page.getByTestId('voice-bar-end')).toBeVisible();
      await page.getByTestId('voice-bar-devices').click();
      const menu = (await page.getByTestId('voice-bar-device-menu').boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      const rights = await page
        .locator('.cb-acts .cb-btn')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).getBoundingClientRect().right));
      for (const right of rights) expect(right).toBeLessThanOrEqual(width);
    });
  }
});
