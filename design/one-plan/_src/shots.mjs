// Renders every screen and reports anything cut off. Run from packages/web.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path';
const { chromium } = createRequire(path.resolve('package.json'))('playwright');
const [, , out] = process.argv; const D = path.resolve('../../design/one-plan'); fs.mkdirSync(out, { recursive: true });
const screens = JSON.parse(fs.readFileSync(`${D}/pad.json`)).screens; const b = await chromium.launch();
await Promise.all([0, 1, 2, 3].map(async (w) => { for (let n = w; n < screens.length; n += 4) { const s = screens[n]; const ph = s.id.startsWith('p-');
  const p = await b.newPage({ viewport: ph ? { width: 390, height: 844 } : { width: 1400, height: 900 } });
  const bad = []; p.on('requestfailed', (r) => bad.push(r.url().slice(-60)));
  await p.goto(`file://${D}/${s.path}`); await p.waitForTimeout(250); await p.screenshot({ path: `${out}/${s.id}.png` });
  const r = await p.evaluate(() => ({ x: document.documentElement.scrollWidth > innerWidth, small: [...document.querySelectorAll('.plan *, .p-body *')].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 14).map((e) => e.className + ':' + e.textContent.slice(0, 20)), off: [...document.querySelectorAll('.plan-pop,.p-sheet')].some((e) => e.getBoundingClientRect().bottom > innerHeight + 1 || e.getBoundingClientRect().top < 0) }));
  if (r.x || r.off || r.small.length || bad.length) console.log(s.id, JSON.stringify(r), bad.slice(0, 2)); await p.close(); } }));
await b.close();
