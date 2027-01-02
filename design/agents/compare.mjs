// Pictures for the "What changed" screen: node compare.mjs <folder holding the version before>, from packages/web.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const old = path.resolve(process.argv[2]);
fs.rmSync(path.join(here, 'changes'), { recursive: true, force: true });
fs.mkdirSync(path.join(here, 'changes'));
const browser = await chromium.launch();
try {
  for (const c of JSON.parse(fs.readFileSync(path.join(here, 'changes.json'), 'utf8'))) {
    for (const [when, dir] of [['before', old], ['after', here]]) {
      const [file, selector] = c[when];
      const phone = file.startsWith('phone-');
      const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1180, height: 1120 } });
      await page.goto(`file://${path.join(dir, file)}`);
      await page.evaluate(() => document.fonts.ready);
      const clip = await page.evaluate((s) => {
        const r = [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0);
        if (r.length === 0) throw new Error(`nothing matches ${s}`);
        const x = Math.max(0, Math.min(...r.map((b) => b.left)) - 8), y = Math.max(0, Math.min(...r.map((b) => b.top)) - 8);
        return { x, y, width: Math.min(innerWidth, Math.max(...r.map((b) => b.right)) + 8) - x, height: Math.min(innerHeight, Math.max(...r.map((b) => b.bottom)) + 8) - y };
      }, selector);
      await page.screenshot({ path: path.join(here, 'changes', `${c.id}-${when}.png`), clip });
      await page.close();
    }
  }
} finally {
  await browser.close();
}
