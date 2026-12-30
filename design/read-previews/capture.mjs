// Captures the real web chat for this Pad: a transcript with a collapsed run of tool calls.
// Run from packages/web: node ../../design/read-previews/capture.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const out = path.resolve('../../design/read-previews');
const vite = spawn('pnpm', ['exec', 'vite', '--port', '5218', '--strictPort'], { stdio: 'ignore', detached: true });
const b = await chromium.launch();
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  for (let i = 0; ; i++) {
    try { await p.goto('http://localhost:5218/app/dev-harness.html?chat=chat_tools'); break; }
    catch (e) { if (i > 30 || vite.exitCode !== null) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
  await p.locator('.tool-group').first().waitFor({ timeout: 40000 });
  await p.waitForTimeout(600);
  for (const d of ['_src', 'fonts', 'reference']) fs.mkdirSync(path.join(out, d), { recursive: true });
  fs.writeFileSync(path.join(out, '_src', 'chat.html'), await p.evaluate(() => document.body.innerHTML));
  await p.screenshot({ path: path.join(out, 'reference', 'web-now.png') });
  const css = await p.evaluate(() => [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n'));
  fs.writeFileSync(path.join(out, 'real.css'), css.replace(/url\("(\/app\/@fs(\/[^"]+\.woff2?))"\)/g, (_m, _u, file) => {
    const base = path.basename(file);
    if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
    fs.copyFileSync(file, path.join(out, 'fonts', base));
    return `url("fonts/${base}")`;
  }));
} finally {
  await b.close();
  process.kill(-vite.pid);
}
