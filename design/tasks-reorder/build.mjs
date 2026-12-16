// Builds the Tasks reorder / drag / modal screens from Patch's REAL markup and
// stylesheet (captured into _src/ and real.css by capture.mjs). Each screen
// loads a capture, applies DOM edits in the page, and saves the result.
// New styles live in proposal.css. Run: node build.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../packages/web/package.json'));
const { chromium } = require('playwright');

const W = 1400;
const H = 900;

function wrap(body) {
  body = body.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Tasks</title>' +
    '<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head>' +
    `<body>${body}</body></html>`
  );
}

// Runs in the page. Every screen goes through base(), then its own edit.
function edit(screen) {
  const svg = (body, size = 13, cls = '') =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${cls}" aria-hidden="true">${body}</svg>`;
  const PLUS = svg('<path d="M5 12h14"/><path d="M12 5v14"/>');
  const GRIP = svg(
    '<circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/>',
    14,
  );
  const UP = svg('<path d="m18 15-6-6-6 6"/>', 14);
  const CHECK = svg('<path d="M20 6 9 17l-5-5"/>', 14, 'menu-tick');
  const SEARCH = svg('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', 15);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const html = (s) => {
    const t = document.createElement('template');
    t.innerHTML = s.trim();
    return t.content.firstElementChild;
  };
  const chatRow = (name) => $$('.sb-row').find((r) => r.textContent.includes(name));

  // ---- base: the redesigned Tasks list at rest ----
  $$('.gs-card').forEach((e) => e.remove());
  const times = ['2m', '14m', '1h', '3h', '5h', 'yest', '2d', '3d', '4d', '6d'];
  let ti = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeValue.trim() === '20801d') n.nodeValue = times[ti++ % times.length];
  }
  // Unsorted: keep five rows; one is the chat that would not drag.
  const loose = $('[data-testid="tasks-unsorted"]');
  const looseRows = $$('.sb-row', loose);
  looseRows.slice(5).forEach((r) => r.remove());
  const todo = looseRows[1];
  const label = $('.name', todo) ?? todo;
  label.firstChild.nodeValue = 'todoist app queue';
  todo.dataset.testid = 'chat-row-todoist';

  for (const area of $$('.task-area').filter((a) => a !== loose)) {
    $('.folder-head-actions', area)?.remove();
    $('.folder-head', area).prepend(
      html(`<span class="drag-grip" aria-hidden="true">${GRIP}</span>`),
    );
    area.append(
      html(
        `<button type="button" class="add-task" aria-label="New task in ${$('.folder-head-label', area).textContent}"><span class="add-task-tick">${PLUS}</span><span>New task</span></button>`,
      ),
    );
  }
  for (const r of $$('.task-row'))
    r.prepend(html(`<span class="drag-grip" aria-hidden="true">${GRIP}</span>`));
  $('.add-area').replaceWith(
    html(
      `<button type="button" class="add-area add-area-v2" data-testid="new-area">${PLUS}<span>New area</span></button>`,
    ),
  );

  const area = (id) => $(`[data-testid="task-area-area-${id}"]`);
  const task = (id) => $(`[data-testid="task-task-${id}"]`);
  const place = (ghost, anchor, dx = 18, dy = 10) => {
    document.body.append(ghost);
    const r = anchor.getBoundingClientRect();
    ghost.style.left = `${r.left + dx}px`;
    ghost.style.top = `${r.top + dy}px`;
    ghost.style.width = `${r.width - 12}px`;
  };
  const slot = (cls, text) => html(`<div class="drop-slot ${cls}"><span>${text}</span></div>`);

  if (screen === 'index') {
    $('[data-testid="task-row-task-review"]').classList.add('is-hover');
  }

  if (screen === 'adding') {
    const add = $('.add-task', area('work'));
    add.replaceWith(
      html(
        '<div class="task-row task-new"><span class="task-tick" aria-hidden="true"></span><input class="task-input" value="Book the team offsite" aria-label="New task" autofocus></div>',
      ),
    );
  }

  if (screen === 'drag-chat') {
    document.body.classList.add('is-dragging');
    const src = chatRow('Tea prices');
    const ghost = src.cloneNode(true);
    src.classList.add('drag-source');
    const target = task('timesheet');
    target.classList.add('drop-into');
    const landing = slot('chat-slot', 'Tea prices');
    $('.task-empty', target).replaceWith(landing);
    ghost.className = 'sb-row drag-ghost';
    place(ghost, landing, 14, 4);
  }

  if (screen === 'drag-scroll') {
    document.body.classList.add('is-dragging');
    const scroll = $('[data-testid="sb-scroll"]');
    const list = $('.tasks-list', scroll);
    const src = $('[data-testid="chat-row-todoist"]');
    // Pretend the list was scrolled to Unsorted; it is now scrolling back up.
    list.style.marginTop = '-250px';
    const ghost = src.cloneNode(true);
    src.classList.add('drag-source');
    ghost.className = 'sb-row drag-ghost';
    const sr = scroll.getBoundingClientRect();
    const edge = html(`<div class="autoscroll-edge">${UP}<span>Scrolling up</span></div>`);
    document.body.append(edge);
    edge.style.left = `${sr.left}px`;
    edge.style.top = `${sr.top}px`;
    edge.style.width = `${sr.width}px`;
    document.body.append(ghost);
    ghost.style.left = `${sr.left + 30}px`;
    ghost.style.top = `${sr.top + 30}px`;
    ghost.style.width = `${sr.width - 44}px`;
  }

  if (screen === 'drag-task') {
    document.body.classList.add('is-dragging');
    const src = task('timesheet');
    const ghost = html(`<div class="task drag-ghost task-ghost"></div>`);
    ghost.append($('.task-row', src).cloneNode(true));
    ghost.append(html('<span class="drag-caption">Move to Home</span>'));
    src.classList.add('drag-source-task');
    const landing = slot('task-slot', 'Timesheet for November');
    task('veg').after(landing);
    place(ghost, landing, 14, 4);
  }

  if (screen === 'drag-area') {
    document.body.classList.add('is-dragging', 'areas-folded');
    for (const a of $$('.task-area').filter((x) => x !== loose)) {
      const n = $$('.sb-row', a).length;
      $('.folder-head', a).append(html(`<span class="folder-head-count">${n}</span>`));
    }
    const src = area('work');
    const ghost = html('<section class="sb-folder task-area drag-ghost area-ghost"></section>');
    ghost.append($('.folder-head', src).cloneNode(true));
    src.classList.add('drag-source-area');
    const landing = slot('area-slot', 'Work');
    area('home').before(landing);
    place(ghost, landing, 14, 4);
  }

  if (screen === 'chat-menu' || screen === 'task-menu') {
    for (const item of $$('.context-menu .menu-item, [role="menu"] [role="menuitem"]')) {
      const chev = $('.context-menu-chevron', item);
      if (!chev) continue;
      chev.remove();
      item.removeAttribute('aria-expanded');
      const t = [...item.childNodes].find((c) => c.nodeType === 3 && c.nodeValue.trim() !== '');
      if (t) t.nodeValue = `${t.nodeValue.trim()}…`;
    }
    $$('[role="menu"] .sub, .context-menu-sub').forEach((e) => e.remove());
  }

  const modal = (title, sub, body, foot) =>
    html(
      `<div class="modal-overlay"><div class="modal-backdrop"></div><div class="modal-card picker-modal" role="dialog" aria-modal="true" aria-label="${title}"><h2 class="modal-title">${title}</h2><p class="picker-sub">${sub}</p>${body}<div class="modal-actions picker-actions">${foot}</div></div></div>`,
    );
  const opt = (name, cur = false, hi = false) =>
    `<button type="button" class="picker-opt${cur ? ' is-current' : ''}${hi ? ' is-active' : ''}"><span>${name}</span>${cur ? CHECK : ''}</button>`;
  const sec = (name) => `<div class="picker-sec">${name}</div>`;

  if (screen === 'move-task' || screen === 'move-task-typed') {
    const typed = screen === 'move-task-typed';
    $('[data-testid="chat-row-chat_md"]').classList.add('active');
    const list = typed
      ? sec('Home') +
        opt('Get the boiler serviced', false, true) +
        `<button type="button" class="picker-opt picker-create">${PLUS}<span>New task “boil” in Home</span></button>`
      : sec('Home') +
        opt('Plan the veg patch', true) +
        opt('Get the boiler serviced', false, true) +
        sec('Work') +
        opt('Cadence PR review flow') +
        opt('Timesheet for November') +
        sec('Patch') +
        opt('Patch tasks view') +
        `<button type="button" class="picker-opt picker-create">${PLUS}<span>New task…</span></button>`;
    document.body.append(
      modal(
        'Move to task',
        'July Seasonal Food',
        `<label class="picker-search">${SEARCH}<input class="prompt-modal-input" placeholder="Find or name a task" value="${typed ? 'boil' : ''}"></label><div class="picker-list">${list}</div>`,
        '<button type="button" class="btn btn-lg picker-out">Take out of task</button><span class="spacer"></span><button type="button" class="btn btn-lg">Cancel</button>',
      ),
    );
  }

  if (screen === 'move-area') {
    $('[data-testid="task-row-task-timesheet"]').classList.add('is-hover');
    const list =
      opt('Home') +
      opt('Work', true, true) +
      opt('Patch') +
      `<button type="button" class="picker-opt picker-create">${PLUS}<span>New area…</span></button>`;
    document.body.append(
      modal(
        'Move to area',
        'Timesheet for November',
        `<div class="picker-list">${list}</div>`,
        '<span class="spacer"></span><button type="button" class="btn btn-lg">Cancel</button>',
      ),
    );
  }
}

const screens = [
  ['index', 'Tasks – New task and New area', 'sidebar'],
  ['adding', 'Adding a task', 'sidebar'],
  ['drag-chat', 'Dragging a chat into a task', 'sidebar'],
  ['drag-scroll', 'Dragging near the top scrolls', 'sidebar'],
  ['drag-task', 'Dragging a task to another area', 'sidebar'],
  ['drag-area', 'Reordering areas', 'sidebar'],
  ['chat-menu', 'Chat menu – no submenus', 'menu'],
  ['move-task', 'Move to task (modal)', 'sidebar'],
  ['move-task-typed', 'Move to task – typing', 'sidebar'],
  ['move-area', 'Move to area (modal)', 'sidebar'],
];

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: W, height: H } });
const manifest = [];
for (const [id, name, src] of screens) {
  fs.writeFileSync(
    path.join(here, '_work.html'),
    wrap(fs.readFileSync(path.join(here, '_src', `${src}.html`), 'utf8')),
  );
  await p.goto('file://' + path.join(here, '_work.html'));
  await p.waitForTimeout(200);
  await p.evaluate(edit, id);
  const body = await p.evaluate(() => document.body.innerHTML);
  const cls = await p.evaluate(() => document.body.className);
  fs.writeFileSync(
    path.join(here, `${id}.html`),
    wrap(body).replace('<body>', `<body class="${cls}">`),
  );
  manifest.push({ id, name, path: `${id}.html` });
}
fs.rmSync(path.join(here, '_work.html'));
await b.close();
const old = fs.existsSync(path.join(here, 'pad.json'))
  ? JSON.parse(fs.readFileSync(path.join(here, 'pad.json'), 'utf8')).screens
  : [];
const phone = old.filter((s) => s.id.startsWith('phone-'));
fs.writeFileSync(
  path.join(here, 'pad.json'),
  JSON.stringify({ screens: [...manifest, ...phone] }, null, 1),
);
console.log('built', manifest.map((s) => s.id).join(' '));
