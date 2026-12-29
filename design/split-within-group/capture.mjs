// Composes the split-group states out of the real web app's own DOM and saves each as a Pad screen.
//   cd packages/web && node ../../design/split-within-group/capture.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const OUT = path.resolve(import.meta.dirname);
const PORT = 5241;
const URL_ = `http://localhost:${PORT}/app/dev-harness.html?chat=chat_md`;
const css = fs.readFileSync(path.join(OUT, 'proposal.css'), 'utf8');

const SCREENS = [
  ['index', 'Split right'],
  ['stacked', 'Split down'],
  ['other-tab', 'Another tab in front'],
  ['drag', 'Dragging a tab to the edge'],
  ['menu', 'Tab menu'],
  ['empty', 'Split with nothing chosen yet'],
  ['two-groups', 'A split group beside a second group'],
];

const vite = spawn('pnpm', ['exec', 'vite', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', detached: true });
const browser = await chromium.launch();
try {
  for (let i = 0; ; i++) {
    if (vite.exitCode !== null) throw new Error(`Vite exited with ${vite.exitCode}`);
    if (await fetch(URL_).then((r) => r.ok, () => false)) break;
    if (i > 60) throw new Error('Vite did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  const capture = async ([id]) => {
    const p = await browser.newPage({ viewport: { width: id === 'two-groups' ? 1720 : 1440, height: 900 } });
    await p.goto(URL_);
    await p.getByTestId('composer-input').first().waitFor();
    await p.waitForFunction(() => document.activeElement?.dataset.testid === 'composer-input');
    // The pages that will share a group are first opened as real groups, so each is laid out for real.
    await p.evaluate((id) => {
      const s = () => window.__layoutStore.getState();
      const left = s().focusedGroupId;
      s().place({ kind: 'jobs' }, 'add');
      s().place({ kind: 'artifacts' }, 'add');
      if (id === 'other-tab') s().place({ kind: 'chat', chatId: 'chat_bus' }, 'add');
      if (id !== 'other-tab') s().selectTab(0);
      if (id === 'two-groups') s().place({ kind: 'chat', chatId: 'chat_bus' }, 'group');
      if (id !== 'drag' && id !== 'menu' && id !== 'other-tab') {
        s().focusGroup(left);
        s().place(id === 'empty' ? { kind: 'newChat', draft: 'd' } : { kind: 'chat', chatId: 'chat_table' }, 'group');
      }
    }, id);
    await p.waitForLoadState('networkidle');
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(500);
    if (id === 'empty') console.log('new-chat header', await p.evaluate(() => [...document.querySelectorAll('.group-content')].map((g) => { const h = g.querySelector('header, [class*=header]'); return [h?.className, h?.getBoundingClientRect().height, h?.innerText]; })));
    await p.addStyleTag({ content: css });
    await p.evaluate((id) => {
      const groups = [...document.querySelectorAll('.group-view')];
      const [first, second] = groups;
      const tabs = () => [...first.querySelectorAll('.pane-tab')];
      const activate = (el, on) => { el.classList.toggle('active', on); };
      const pair = (a, b, focusedTab) => {
        const wrap = document.createElement('div');
        wrap.className = 'tab-pair';
        a.before(wrap);
        wrap.append(a, b);
        for (const t of [a, b]) t.classList.toggle('pane-focused', t === focusedTab);
        return wrap;
      };
      const drop = (g) => {
        const child = g.closest('.pane-split-child');
        const split = child.parentElement;
        child.previousElementSibling?.remove();
        child.remove();
        const left = split.querySelectorAll(':scope > .pane-split-child');
        left.forEach((c) => (c.style.flexGrow = 1 / left.length));
      };
      const merge = (dir) => {
        const content = first.querySelector('.group-content');
        const other = second.querySelector('.group-content');
        const a = document.createElement('div');
        const b = document.createElement('div');
        a.className = b.className = 'group-pane';
        a.append(...content.childNodes);
        b.append(...other.childNodes);
        const line = document.createElement('div');
        line.className = `group-pane-line group-pane-line-${dir}`;
        content.classList.add(`group-content-${dir}`);
        content.append(a, line, b);
        const tab = second.querySelector('.pane-tab');
        const newGroup = second.querySelector('.new-group-btn');
        if (newGroup) first.querySelector('.tab-row').append(newGroup);
        drop(second);
        return tab;
      };
      const focusRow = () => {
        document.querySelectorAll('.tab-row').forEach((r) => r.classList.toggle('tab-row-focused', first.contains(r)));
      };
      if (id === 'index' || id === 'stacked' || id === 'two-groups' || id === 'empty') {
        const tab = merge(id === 'stacked' ? 'column' : 'row');
        activate(tab, true);
        activate(tabs()[0], true);
        pair(tabs()[0], tab, tab);
        focusRow();
      }
      if (id === 'other-tab') {
        const t = tabs()[0].cloneNode(true);
        t.querySelector('.pane-tab-title').textContent = 'Tea prices';
        activate(t, false);
        pair(tabs()[0], t, null).classList.add('tab-pair-back');
      }
      if (id === 'drag') {
        tabs()[1].style.opacity = '0.5';
        const zones = document.createElement('div');
        zones.className = 'drop-zones';
        zones.innerHTML = '<div class="drop-zone drop-zone-right">Split right</div>';
        first.querySelector('.group-content').append(zones);
      }
    }, id);
    if (id === 'menu') {
      await p.locator('.pane-tab').nth(1).click({ button: 'right' });
      await p.locator('[role="menu"]').waitFor();
      await p.evaluate(() => {
        const menu = document.querySelector('[role="menu"]');
        const item = menu.querySelector('[role="menuitem"]');
        const svg = (d) => `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
        const box = '<rect width="18" height="18" x="3" y="3" rx="2"/>';
        const add = (label, icon) => {
          const el = item.cloneNode(true);
          el.querySelector('svg').outerHTML = svg(icon);
          const text = [...el.querySelectorAll('*'), el].flatMap((n) => [...n.childNodes]).find((n) => n.nodeType === 3 && n.textContent.trim());
          text.textContent = label;
          item.before(el);
        };
        add('Split right', `${box}<path d="M12 3v18"/>`);
        add('Split down', `${box}<path d="M3 12h18"/>`);
        add('Move to new group', '<rect width="8" height="18" x="3" y="3" rx="1"/><path d="M17 9v6M14 12h6"/>');
      });
    }
    if (process.env.DEBUG_DOM) console.log(id, await p.evaluate(() => document.querySelector('.tab-row').innerText));
    // The source text: a serialised rule loses any shorthand that uses var().
    const sheet = await p.evaluate(() => [...document.styleSheets].map((s) => s.ownerNode.textContent).join('\n'));
    fs.mkdirSync(path.join(OUT, 'fonts'), { recursive: true });
    fs.writeFileSync(path.join(OUT, 'real.css'), sheet.replace(/url\("?(\/app\/@fs(\/[^")]+\.woff2?))"?\)/g, (_m, _u, file) => {
      const base = path.basename(file);
      if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
      fs.copyFileSync(file, path.join(OUT, 'fonts', base));
      return `url("fonts/${base}")`;
    }));
    await p.evaluate(() => document.querySelectorAll('body *').forEach((n) => { if (n.children.length === 0 && /^\d+ errors?$/.test(n.textContent.trim())) n.remove(); }));
    await p.screenshot({ path: path.join(OUT, 'shots', `${id}.png`) });
    const { body, root } = await p.evaluate(() => ({ body: document.body.innerHTML, root: [...document.documentElement.attributes].map((a) => `${a.name}="${a.value}"`).join(' ') }));
    fs.writeFileSync(path.join(OUT, `${id}.html`),
      `<!doctype html><html ${root}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${id}</title><link rel="stylesheet" href="real.css"></head><body>${body.replace(/<script.*?<\/script>/gs, '')}</body></html>`);
    await p.close();
  };
  await capture(SCREENS[0]);
  await Promise.all([SCREENS.slice(1, 4), SCREENS.slice(4)].map(async (batch) => { for (const s of batch) await capture(s); }));
  fs.writeFileSync(path.join(OUT, 'pad.json'), JSON.stringify({ screens: SCREENS.map(([id, name]) => ({ id, name, path: `${id}.html` })) }, null, 2));
} finally {
  await browser.close();
  if (vite.exitCode === null) process.kill(-vite.pid);
}
