// Captures the real web chat for this Pad: the `/` menu open, a completed chip and a sent skill pill.
// Run from packages/web: node ../../design/at-file-reference/capture.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const out = path.resolve('../../design/at-file-reference');
const vite = spawn('pnpm', ['exec', 'vite', '--port', '5217', '--strictPort'], { stdio: ['ignore', 'ignore', 'inherit'], detached: true });
const b = await chromium.launch();
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  await p.route('**/api/skills?**', (r) => r.fulfill({ json: { skills: ['plant', 'plan-travel'], descriptions: { plant: 'Explain a plant in depth', 'plan-travel': 'Plan a journey' }, paths: {}, frontmatter: {} } }));
  for (let i = 0; ; i++) {
    try { await p.goto('http://localhost:5217/app/dev-harness.html?chat=chat_skill'); break; }
    catch (e) { if (i > 30 || vite.exitCode !== null) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
  const box = p.locator('textarea.composer-input').first();
  await box.waitFor({ timeout: 40000 });
  fs.mkdirSync(path.join(out, '_src'), { recursive: true });
  fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
  fs.mkdirSync(path.join(out, 'reference'), { recursive: true });
  const save = async (name) => {
    await p.waitForTimeout(600);
    fs.writeFileSync(path.join(out, '_src', `${name}.html`), await p.evaluate(() => document.body.innerHTML));
    await p.screenshot({ path: path.join(out, 'reference', `web-${name}.png`) });
  };
  await box.click();
  await box.pressSequentially('Tidy up /pl');
  await save('menu');
  await box.fill('');
  await box.pressSequentially('Tidy up /plant then stop');
  await save('chip');
  const css = await p.evaluate(() => [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n'));
  fs.writeFileSync(path.join(out, 'real.css'), css.replace(/url\("(\/app\/@fs(\/[^"]+\.woff2?))"\)/g, (_m, _u, file) => {
    const base = path.basename(file);
    if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
    fs.copyFileSync(file, path.join(out, 'fonts', base));
    return `url("fonts/${base}")`;
  }));
} finally { await b.close(); if (vite.exitCode === null) process.kill(-vite.pid); }
