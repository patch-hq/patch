// Captures the Pad's screens from the real web app: PATCH_PW_PORT must name a running vite dev server.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(new URL('../../packages/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const OUT = new URL('./', import.meta.url).pathname;
const SHOTS = process.argv[2];
const ORIGIN = `http://localhost:${process.env.PATCH_PW_PORT}`;

const FONT = `@font-face { font-family: 'Figtree Variable'; src: url(figtree.woff2) format('woff2'); font-weight: 300 900; }\n`;

const REPLY = `The Pad now shows a from-scratch design: a new app called **Do**, with its own look and icon.

I'm stopping here, because your process has me confirm with you before I build unattended. I need two answers:

1. **What order should the list be in?** I'd use Todoist's own order, project by project, because it's easy to check against Todoist. The alternative is dated tasks first, soonest at the top.
2. **Are you happy with the name, design and scope?** You can edit the Pad directly.`;

const ASKED = `The Pad now shows a from-scratch design: a new app called **Do**, with its own look and icon.

I'll start building once you've settled the order and the design.`;

const order = {
  id: 'order',
  kind: 'choice',
  createdAt: 1,
  title: 'What order should the task list be in?',
  context: "Todoist's own order is easy to check against Todoist, but your agent queues come first.",
  options: ["Todoist's order, project by project", 'Dated tasks first, soonest at the top'],
};
const scope = {
  id: 'scope',
  kind: 'yesno',
  createdAt: 2,
  title: "Build it with the name 'Do', this design and this scope?",
  context:
    'One flat list of every Todoist task to tick, add, edit and delete, synced both ways, on web and Android.',
  refs: [{ label: 'Do: flat task list', pad: 'pad_do' }],
  labels: ['Build it', 'Not yet'],
};
const todo = (title, items) => [
  {
    id: 'todo',
    kind: 'todo',
    createdAt: 1,
    title,
    items: items.map((text, i) => ({ id: `i${i}`, text, done: false })),
  },
];
const NOW = todo('Needs you', [
  "Choose the list order: Todoist's own order project by project (agent queues first), or dated tasks first, soonest at the top.",
  "Confirm you are happy with the name 'Do', the design in the Pad and the scope (reply 'go' to accept all, using Todoist order).",
]);
const WIFI = todo('Restart the router', ['Turn the router in the hall off and on again']);
const WIFI_REPLY =
  "The camera dropped off the network and I can't reach the router from here. Once it has restarted I'll carry on.";

const SCREENS = [
  {
    id: 'index',
    name: 'Proposed 1 of 2: the question is only on the card',
    say: [ASKED],
    cards: [order, scope],
  },
  {
    id: 'approve',
    name: 'Proposed 2 of 2: an approval, with the Pad on the card',
    say: [ASKED],
    cards: [order, scope],
    step: true,
  },
  {
    id: 'typed',
    name: 'Proposed: answered in the message box, and the agent takes the cards down',
    say: [
      ASKED,
      { user: "Go, Todoist's order is fine" },
      { line: { type: 'notice', text: `Withdrawn: ${order.title}` } },
      { line: { type: 'notice', text: `Withdrawn: ${scope.title}` } },
    ],
    cards: [],
  },
  {
    id: 'caught',
    name: 'Proposed: the agent asked in prose, so the goal check sends it back to use cards',
    say: [
      REPLY,
      { check: 'Two questions for the user are only in the message. Put each on a card.' },
      'Both are on cards now.',
    ],
    cards: [order, scope],
  },
  {
    id: 'todo',
    name: 'Proposed: a tick, only for something you do away from Patch',
    say: [WIFI_REPLY],
    cards: WIFI,
    goal: 'Front door camera back online',
  },
  {
    id: 'now',
    name: 'Now: asked three times (message, goal line, tick list)',
    say: [
      REPLY,
      {
        check:
          'The agent is paused at the design checkpoint and needs answers on the list order and the design.',
        needsUser: true,
      },
    ],
    cards: NOW,
  },
];

mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();

async function capture(screen, view, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: 'dark' });
  page.on('pageerror', (e) => console.log(screen.id, view, String(e).slice(0, 200)));
  await page.route('**/api/pads/pad_do', (r) =>
    r.fulfill({
      json: { id: 'pad_do', name: 'Do: flat task list', thumbUrl: null, screens: [], pending: 0 },
    }),
  );
  await page.goto(`${ORIGIN}/app/dev-harness.html?chat=chat_needs`);
  await page.waitForFunction(() => window.__store);
  await page.evaluate((s) => {
    const running = s.cards.length === 0;
    const title = s.goal ?? 'Do It Now: one flat list of all tasks, synced with Todoist';
    const goal = {
      id: 'g1',
      title,
      instructions: '',
      items: [],
      judgeChatId: null,
      complete: false,
    };
    window.__store.getState().hydrate([
      {
        chatId: 'chat_needs',
        hostId: 'd1',
        permissionMode: 'auto',
        folder: '/home/me/projects/work',
        name: s.goal ?? 'Build Do It Now flat task list',
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: Date.now(),
        lastActivityAt: Date.now(),
        decisions: s.cards,
        chatStatus: running
          ? { state: 'running', since: Date.now() }
          : { state: 'waiting_for_user', since: 0, waitingOn: 'question' },
        goalSet: {
          goals: [goal],
          current: 0,
          phase: running ? 'working' : 'waiting',
          startedAt: Date.now() - 6e5,
          lastCheck: { at: Date.now(), result: 'waiting', message: 'x' },
        },
      },
    ]);
    const say = (seq, m) =>
      window.__store.getState().applyEvent({
        type: 'chat.message',
        chatId: 'chat_needs',
        seq,
        ts: Date.now(),
        messageId: `m${seq}`,
        ...m,
      });
    s.say.forEach((m, i) => {
      if (typeof m === 'string') return say(i + 1, { role: 'assistant', content: m });
      if (m.user) return say(i + 1, { role: 'user', content: m.user });
      const line = m.line ?? {
        type: 'goal',
        kind: 'checked',
        index: 0,
        goals: 1,
        title,
        done: 0,
        total: 0,
        verdict: m.needsUser ? 'waiting' : 'not_complete',
        judgeChatId: 'j1',
        message: m.check,
        ...(m.needsUser ? { needsUser: true } : {}),
      };
      say(i + 1, { role: 'system', content: '', line });
    });
  }, screen);
  await page.getByTestId('composer-input').waitFor();
  if (screen.cards.length) await page.getByTestId('decision-card').waitFor();
  await page.waitForTimeout(500);
  if (screen.step) await page.getByTestId('decision-next').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${screen.id}-${view}.png` });
  if (view === 'desktop') {
    const html = await page.evaluate(() => {
      document
        .querySelectorAll('script, [data-testid="dev-source-badge"]')
        .forEach((n) => n.remove());
      return {
        css: [...document.styleSheets]
          .flatMap((s) => [...s.cssRules].map((r) => r.cssText))
          .join('\n'),
        attrs: [...document.documentElement.attributes]
          .map((a) => `${a.name}="${a.value}"`)
          .join(' '),
        body: document.body.innerHTML,
        cls: document.body.className,
      };
    });
    writeFileSync(
      `${OUT}${screen.id}.html`,
      `<!doctype html><html ${html.attrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="real.css"></head><body class="${html.cls}">${html.body}</body></html>`,
    );
    if (screen.id === 'index') writeFileSync(`${OUT}real.css`, FONT + html.css.replace(/@font-face \{[^}]*\}\n?/g, ''));
  }
  await page.close();
}

try {
  await Promise.all(
    SCREENS.flatMap((s) => [capture(s, 'desktop', 1280, 800), capture(s, 'phone', 390, 780)]),
  );
} finally {
  await browser.close();
}
writeFileSync(
  `${OUT}pad.json`,
  JSON.stringify(
    { screens: SCREENS.map(({ id, name }) => ({ id, name, path: `${id}.html` })) },
    null,
    1,
  ),
);
