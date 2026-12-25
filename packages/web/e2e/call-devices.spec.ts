import { test, expect, type Page } from '@playwright/test';

// Real-browser e2e (dev harness, real CSS, no backend) for spec/07 § The call's audio devices:
// the call bar and its device menu stay inside the window. The picker's behaviour is in
// CallDevicePicker.test.tsx and callAudio.test.ts. The browser's device list is stood in for.
const CALL = '/app/dev-harness.html?chat=thread_manager&voice=call';

async function fakeDevices(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const devices = [
      { kind: 'audioinput', deviceId: 'mic-built', groupId: 'g1', label: 'Built-in Mic' },
      { kind: 'audiooutput', deviceId: 'spk-built', groupId: 'g1', label: 'Built-in Speakers' },
    ];
    navigator.mediaDevices.enumerateDevices = async () => devices as unknown as MediaDeviceInfo[];
  });
}

test.describe('call devices', () => {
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
