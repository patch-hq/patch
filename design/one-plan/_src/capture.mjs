// Captures the real web screens this design starts from. Run from packages/web.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const out = path.resolve('../../design/one-plan');
const vite = spawn('node_modules/.bin/vite', ['--port', '5199', '--strictPort'], { stdio: 'ignore' });
const shots = [
  ['ember', 'chat_goal_ember', null], ['tasks', 'chat_tasks', null],
  ['panel', 'chat_goal_ember', 'goal-chip'], ['all', 'chat_goal_all', null],
];
try {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  for (const [name, chat, click] of shots) {
    for (let i = 0; ; i++) {
      try { await p.goto(`http://localhost:5199/app/dev-harness.html?chat=${chat}`); break; }
      catch (e) { if (i > 40) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
    await p.getByTestId('goal-chip').waitFor({ timeout: 40000 });
    if (click) await p.getByTestId(click).click();
    await p.waitForTimeout(700);
    await p.screenshot({ path: `${out}/_src/now-${name}.png` });
    fs.writeFileSync(`${out}/_src/${name}.html`, await p.evaluate(() => document.body.innerHTML));
    console.log(name);
  }
  const css = await p.evaluate(() => [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n'));
  fs.writeFileSync(`${out}/real.css`, css.replace(/url\("(\/app\/@fs(\/[^"]+\.woff2?))"\)/g, (_m, _u, f) => {
    const base = path.basename(f);
    if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
    fs.copyFileSync(f, `${out}/fonts/${base}`);
    return `url("fonts/${base}")`;
  }));
  await b.close();
} finally { vite.kill(); }
