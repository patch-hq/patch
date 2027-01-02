// Captures the real web chat for this Pad: the `/` menu open, a completed chip and a sent skill pill.
// Run from packages/web: node ../../design/at-file-reference/capture.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const out = path.resolve('../../design/agents');
const vite = spawn('pnpm', ['exec', 'vite', '--port', '5217', '--strictPort'], { stdio: ['ignore', 'ignore', 'inherit'], detached: true });
const b = await chromium.launch();
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  await p.route('**/api/skills?**', (r) => r.fulfill({ json: { skills: ['plant', 'plan-travel'], descriptions: { plant: 'Explain a plant in depth', 'plan-travel': 'Plan a journey' }, paths: {}, frontmatter: {} } }));
  for (let i = 0; ; i++) {
    try { await p.goto('http://localhost:5217/app/dev-harness.html?chat=chat_delegate'); break; }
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
  await save('at-menu');
  await box.fill('');
  await box.pressSequentially('Tidy up /plant then stop');
  await save('at-chip'); await box.fill(''); await p.mouse.click(700,300); await save('at-run');
} finally { await b.close(); if (vite.exitCode === null) process.kill(-vite.pid); }
