// Builds the Pad: a form card that sends with only some questions answered.
// Desktop screens are the real card in the web dev harness, with only the proposed differences applied;
// phone screens use the phone kit. Run from packages/web: node ../../design/form-partial-answers/build.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const { chromium } = createRequire(path.resolve('package.json'))('@playwright/test');
const OUT = new URL('./', import.meta.url).pathname;
const PORT = 5197;
const BLANK = 'Not answered';
const QUESTIONS = [
  ['yesno', 'Is this a new problem?'],
  ['choice', 'How long have you had it?'],
  ['multi', 'Which symptoms do you have?', ['Itchy eyes', 'Sneezing', 'Runny nose', 'Rash']],
  ['number', 'How bad is it, from 0 to 10?'],
  ['text', 'Anything else?'],
];
const TITLE = 'A few questions for the GP form';
const CONTEXT = 'The surgery asks these before it will book a call.';
const NONE = [[], [], [], [], []];
const ONE = [['Yes'], [], [], [], []];
const ALL = [['Yes'], ['1 to 4 weeks'], ['Itchy eyes', 'Sneezing'], ['6'], ['Worse in the mornings']];
const STATES = [
  ['empty', 'nothing answered, Send is off', NONE],
  ['one', 'one answered, Send is on', ONE],
  ['all', 'everything answered', ALL],
  ['sent', 'after sending one answer', ONE],
];

const vite = spawn('pnpm', ['exec', 'vite', '--port', String(PORT), '--strictPort'], {
  stdio: 'ignore',
  detached: true,
});
const browser = await chromium.launch();

async function open() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/hooks/check', (r) =>
    r.fulfill({ json: { decision: 'allow', results: [] } }),
  );
  for (let i = 0; ; i++) {
    try {
      await page.goto(`http://localhost:${PORT}/app/dev-harness.html?chat=chat_form&ws=fake`);
      break;
    } catch (e) {
      if (i > 60) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await page.waitForFunction(() => '__deckStore' in window && '__outbox' in window);
  await page.evaluate(() => {
    const cards = window.__store.getState().chats.chat_form.decisions;
    window.__deckStore.getState().received('chat_form', cards, false);
  });
  await page.getByTestId('decision-fold').click();
  await page.getByTestId('form-questions').waitFor();
  return page;
}

async function answer(page, form) {
  const q = page.getByTestId('form-question');
  for (const a of form[0]) await q.nth(0).getByRole('radio', { name: a }).click();
  for (const a of form[1]) await q.nth(1).getByTestId('form-select').selectOption(a);
  for (const a of form[2]) await q.nth(2).getByRole('checkbox', { name: a }).click();
  for (const a of form[3]) await q.nth(3).getByTestId('form-number').fill(a);
  for (const a of form[4]) await q.nth(4).getByTestId('form-text').fill(a);
}

const shown = (form) => form.map((a) => a.join(', ') || BLANK);

async function desktop(id, form) {
  const page = await open();
  await answer(page, id === 'sent' ? ALL : form);
  if (id === 'sent') {
    await page.getByTestId('decision-send').click();
    await page.getByTestId('decision-record-form').waitFor();
  }
  await page.waitForTimeout(600);
  const body = await page.evaluate(
    ({ sent, started, answers, blank }) => {
      if (sent) {
        document.querySelectorAll('.r-form-row dd').forEach((dd, i) => {
          dd.textContent = answers[i];
          dd.className = answers[i] === blank ? 'skipped' : '';
        });
      } else {
        document.querySelector('[data-testid=decision-send]').disabled = !started;
        document.querySelector('.composer button[type=submit]').disabled = !started;
        document.querySelector('[data-testid=form-text]').removeAttribute('placeholder');
      }
      for (const el of document.querySelectorAll('input')) el.setAttribute('value', el.value);
      for (const el of document.querySelectorAll('textarea')) el.textContent = el.value;
      for (const el of document.querySelectorAll('select'))
        for (const o of el.options) o.toggleAttribute('selected', o.selected);
      document.querySelectorAll('script').forEach((s) => s.remove());
      return document.body.innerHTML;
    },
    { sent: id === 'sent', started: form.some((a) => a.length > 0), answers: shown(form), blank: BLANK },
  );
  const attrs = await page.evaluate(() =>
    [...document.documentElement.attributes].map((a) => `${a.name}="${a.value}"`).join(' '),
  );
  if (!fs.existsSync(path.join(OUT, 'real.css'))) await styles(page);
  await page.close();
  return `<!doctype html><html ${attrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${id}</title><link rel="stylesheet" href="real.css"><style>@media (max-width: 760px) { .sb, .sidebar-backdrop { display: none !important; } }</style></head><body>${body}</body></html>`;
}

async function styles(page) {
  const css = await page.evaluate(() =>
    [...document.styleSheets]
      .map((s) => [...s.cssRules].map((r) => r.cssText).join('\n'))
      .join('\n'),
  );
  fs.mkdirSync(path.join(OUT, 'fonts'), { recursive: true });
  const local = css.replace(/url\("(\/app\/@fs(\/[^"]+\.woff2?))"\)/g, (_m, _u, file) => {
    const base = path.basename(file);
    if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
    fs.copyFileSync(file, path.join(OUT, 'fonts', base));
    return `url("fonts/${base}")`;
  });
  fs.writeFileSync(path.join(OUT, 'real.css'), local);
}

const svg = (d, size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const DOWN = svg('<path d="m6 9 6 6 6-6"/>', 18);
const BACK = svg('<path d="m15 18-6-6 6-6"/>', 24);
const UP = svg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', 18);

function phoneControl([kind, , options = ['Yes', 'No']], a) {
  const pills = options.map((o) => `<span class="${a.includes(o) ? 'on' : ''}">${o}</span>`).join('');
  if (kind === 'yesno') return `<div class="pq-yn">${pills}</div>`;
  if (kind === 'multi') return `<div class="pq-chips">${pills}</div>`;
  if (kind === 'choice')
    return `<div class="pq-select${a.length ? '' : ' ph'}"><span>${a[0] ?? 'Choose'}</span>${DOWN}</div>`;
  return `<div class="pq-input${kind === 'number' ? ' num' : ''}">${a[0] ?? ''}</div>`;
}

function phone(id, form) {
  const sent = id === 'sent';
  const record = `<div class="pr"><div><span class="k">Answers</span>&nbsp; <span class="t">${TITLE}</span></div>${QUESTIONS.map(
    ([, q], i) =>
      `<div class="r"><span class="q">${q}</span><span class="a${form[i].length ? '' : ' skip'}">${shown(form)[i]}</span></div>`,
  ).join('')}</div>`;
  const card = `<div class="pd"><div class="pd-head">Needs you<span class="pos"></span><span class="dis">Dismiss</span></div><div class="pd-body"><h3 class="pd-title">${TITLE}</h3><div class="pd-ctx">${CONTEXT}</div>${QUESTIONS.map(
    (q, i) =>
      `<div class="pq"><div class="pq-l"><span>${q[1]}</span></div>${phoneControl(q, form[i])}</div>`,
  ).join('')}</div><div class="pd-foot"><span class="pq-send${form.some((a) => a.length) ? '' : ' off'}">Send answers</span></div></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${id}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-card.css"></head><body><div class="screen"><div class="p-head"><span class="back">${BACK}</span><div class="titles"><div class="title">GP appointment</div></div></div><div class="p-stream"><div class="spacer"></div>${sent ? record : ''}</div>${sent ? '' : card}<div class="p-comp"><div class="p-input"><span class="ph">${sent ? 'Message' : 'Add a note'}</span></div><div class="p-tools"><span style="flex:1"></span><span class="p-send">${UP}</span></div></div></div></body></html>`;
}

try {
  const screens = [];
  for (const [id, name, form] of STATES) {
    const file = id === 'empty' ? 'index' : `desktop-${id}`;
    fs.writeFileSync(path.join(OUT, `${file}.html`), await desktop(id, form));
    screens.push({ id: file, name: `Desktop: ${name}`, path: `${file}.html` });
  }
  for (const [id, name, form] of STATES) {
    fs.writeFileSync(path.join(OUT, `phone-${id}.html`), phone(id, form));
    screens.push({ id: `phone-${id}`, name: `Phone: ${name}`, path: `phone-${id}.html` });
  }
  fs.writeFileSync(path.join(OUT, 'pad.json'), `${JSON.stringify({ screens }, null, 2)}\n`);
  const shots = process.argv[2];
  for (const s of shots ? screens : []) {
    for (const width of s.id.startsWith('phone') ? [390] : [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await page.goto(`file://${OUT}${s.path}`);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, `${s.id}-${width}.png`) });
      await page.close();
    }
  }
} finally {
  await browser.close();
  process.kill(-vite.pid);
}
