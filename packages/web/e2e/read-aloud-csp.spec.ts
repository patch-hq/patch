import { test, expect } from '@playwright/test';
import { APP_CSP, cspHeader } from '@patch/wire/app-csp';

// Read aloud plays clips it fetched, from blob: URLs (spec/07 § Read aloud). The harness's dev
// server sends no policy, so this page gets the one production and the desktop app run under.
test('a fetched clip plays under the app CSP', async ({ page }) => {
  await page.route('**/app/clip-probe.html', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/html',
        'content-security-policy': cspHeader(APP_CSP),
      },
      body: '<!doctype html>',
    }),
  );
  await page.goto('/app/clip-probe.html');
  const outcome = await page.evaluate(() => {
    const samples = 2400;
    const wav = new DataView(new ArrayBuffer(44 + samples * 2));
    const text = (at: number, s: string): void =>
      [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    wav.setUint32(4, 36 + samples * 2, true);
    text(8, 'WAVEfmt ');
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, 24_000, true);
    wav.setUint32(28, 48_000, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    text(36, 'data');
    wav.setUint32(40, samples * 2, true);
    const audio = new Audio(URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })));
    audio.muted = true;
    return new Promise<string>((resolve) => {
      audio.onended = () => resolve('played');
      audio.onerror = () => resolve(audio.error?.message ?? 'error');
      void audio.play().catch(() => undefined);
    });
  });
  expect(outcome).toBe('played');
});
