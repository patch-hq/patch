// Captures the real Tasks sidebar, chat-row menu and a task prompt modal from
// the dev harness. Run from packages/web: node ../../design/tasks-reorder/capture.mjs
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve('../../design/tasks-reorder');
const vite = spawn('npx', ['vite', '--port', '5199', '--strictPort'], { stdio: 'ignore' });
try {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  for (let i = 0; ; i++) {
    try { await p.goto('http://localhost:5199/app/dev-harness.html?chat=thread_manager'); break; }
    catch (e) { if (i > 30) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
  await p.waitForTimeout(2500);
  await p.getByTestId('list-options-trigger').click();
  await p.getByTestId('sidebar-grouping-tasks').click();
  await p.getByTestId('tasks-list').waitFor();
  await p.keyboard.press('Escape');
  await p.waitForTimeout(500);
  const save = async (name) => fs.writeFileSync(path.join(out, '_src', `${name}.html`), await p.evaluate(() => document.body.innerHTML));
  await save('sidebar');
  await p.getByTestId('chat-row-chat_md').click({ button: 'right' });
  await p.waitForTimeout(400);
  await save('menu');
  await p.keyboard.press('Escape');
  await p.getByTestId('task-row-task-veg').click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.getByRole('menuitem', { name: 'Rename' }).click();
  await p.waitForTimeout(400);
  await save('prompt');
  const css = await p.evaluate(() => [...document.styleSheets]
    .map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n'));
  fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
  const fixed = css.replace(/url\("(\/app\/@fs(\/[^"]+\.woff2?))"\)/g, (_m, _u, file) => {
    const base = path.basename(file);
    if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
    fs.copyFileSync(file, path.join(out, 'fonts', base));
    return `url("fonts/${base}")`;
  });
  fs.writeFileSync(path.join(out, 'real.css'), fixed);
  await b.close();
  console.log('captured');
} finally { vite.kill(); }
