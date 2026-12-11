import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Real-browser e2e (dev harness, real Sidebar/ChatHeader/SnoozeSheet + real
// CSS, no backend) for spec/04 § Snooze and spec/14 § Snooze sheet: the sheet
// opened from the header and from the folder clock, preset selection and button
// copy, the "Run in background" box, the confirmation toast with Undo, the
// snoozed line folded into its project, and the Back state (pill, row lines,
// clearing as a set, the permanent transcript divider).
//
// The host owns outcomes and clearing (host/test/snooze-back.test.ts); here the
// REST routes are stubbed and the host's broadcast is played through the real
// reducer, so what is proved is what a browser draws and sends.
const HARNESS = '/app/dev-harness.html?chat=chat_md';
const FOLDER = '/home/tom/projects/work';
const HOUR = 3_600_000;

type Row = Record<string, unknown>;

function row(chatId: string, name: string, over: Row = {}): Row {
  return {
    chatId,
    hostId: 'd1',
    permissionMode: 'auto',
    name,
    folder: FOLDER,
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 10,
    lastUserActivity: 10,
    ...over,
  };
}

async function seed(page: Page, rows: Row[]): Promise<void> {
  await page.goto(HARNESS);
  await page.evaluate((r) => {
    const w = window as unknown as { __store: { getState(): { hydrate(rows: unknown[]): void } } };
    w.__store.getState().hydrate(r);
  }, rows);
}

async function stubSnooze(page: Page): Promise<Array<{ chatId: string; body: Row }>> {
  const calls: Array<{ chatId: string; body: Row }> = [];
  await page.route('**/api/chats/*/snooze', async (route) => {
    const chatId = route.request().url().split('/api/chats/')[1]!.split('/')[0]!;
    calls.push({ chatId, body: route.request().postDataJSON() as Row });
    await route.fulfill({ json: { ok: true } });
  });
  return calls;
}

const THREE = (running: Row = {}): Row[] => [
  row('chat_md', 'Migrate billing', {
    chatStatus: { state: 'running', since: 0 },
    runningSince: Date.now() - 130 * 60_000,
    statusSummary: 'Shadow run, pass 1 of ~4',
    ...running,
  }),
  row('w2', 'Fix flaky checkout', {
    chatStatus: { state: 'running', since: 0 },
    runningSince: Date.now() - 25 * 60_000,
  }),
  row('w3', 'Tempo timesheet'),
];

const cleared: string[] = [];

  const LAPSED = async (page: Page): Promise<void> => {
    await page.route('**/api/chats/*/snooze/back-clear', async (route) => {
      const url = route.request().url();
      cleared.push(url.split('/api/chats/')[1]!.split('/')[0]!);
      await route.fulfill({ json: { ok: true } });
      // The host clears the whole set and broadcasts every chat.
      for (const id of ['chat_table', 'w2', 'w3']) {
        await page.evaluate((chatId) => {
          const w = window as unknown as {
            __store: {
              getState(): {
                applyEvent(e: unknown): void;
                chats: Record<string, { snoozeRecords?: unknown[] }>;
              };
            };
          };
          const s = w.__store.getState();
          const recs = (s.chats[chatId]?.snoozeRecords ?? []) as Array<Record<string, unknown>>;
          s.applyEvent({
            type: 'chat.state',
            chatId,
            chatStatus: { state: 'idle', since: 0 },
            permissionMode: 'auto',
            lastUpdated: 10,
            status: 'active',
            snoozeRecords: recs.map((r) => ({ ...r, backCleared: true })),
          });
        }, id);
      }
    });
    // chat_md is the chat on screen and is NOT in the set: opening the set's
    // chats is what clears it.
    await seed(page, [
      row('chat_md', 'On screen', { folder: '/home/tom/projects/other' }),
      row('chat_table', 'Migrate billing'),
      row('w2', 'Fix flaky checkout'),
      row('w3', 'Tempo timesheet'),
    ]);
    const mk = (over: Row): Row => ({
      setId: 'set-1',
      startedAt: 0,
      startSeq: 0,
      until: 0,
      backCleared: false,
      ...over,
    });
    await page.evaluate(
      ([a, b, c]) => {
        const w = window as unknown as {
          __store: { getState(): { applyEvent(e: unknown): void } };
        };
        const end = Date.now() - 60_000;
        const fix = (r: Record<string, unknown>, outcome: Record<string, unknown>) => ({
          ...r,
          startedAt: end - 12 * 3_600_000,
          until: end,
          endedAt: end,
          outcome,
        });
        const at = (h: number, m: number) => new Date(2026, 9, 15, h, m).getTime();
        const recs: Record<string, unknown> = {
          chat_table: fix(a as Record<string, unknown>, { kind: 'finished', at: at(3, 52) }),
          w2: fix(b as Record<string, unknown>, { kind: 'waiting', at: at(21, 14) }),
          w3: fix(c as Record<string, unknown>, { kind: 'none' }),
        };
        for (const [chatId, rec] of Object.entries(recs)) {
          w.__store.getState().applyEvent({
            type: 'chat.state',
            chatId,
            chatStatus: { state: 'idle', since: 0 },
            permissionMode: 'auto',
            lastUpdated: 10,
            status: 'active',
            snoozedUntil: null,
            snoozeRecords: [rec],
          });
        }
      },
      [mk({}), mk({}), mk({})],
    );
  };
  
const OUT = process.env.KIT_OUT!;
async function save(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  const body = await page.evaluate(() => document.body.innerHTML);
  fs.writeFileSync(`${OUT}/_src/${name}.html`, body);
}
test('capture', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-21T10:00:00Z'));
  await stubSnooze(page);
  await page.route('**/api/chats/*/goal-draft', (r) => r.fulfill({ json: { goal: 'Finish the billing migration and get it reviewed' } }));
  await seed(page, THREE());
  // CSS + fonts once
  const css = await page.evaluate(() => [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n'));
  fs.mkdirSync(`${OUT}/fonts`, { recursive: true });
  const fixed = css.replace(/url\("(\/app\/@fs(\/[^"]+\.woff2?))"\)/g, (_m, _u, file) => {
    const base = path.basename(file);
    if (!/-latin-/.test(base) || /-ext-/.test(base)) return 'url("data:,")';
    fs.copyFileSync(file, path.join(OUT, 'fonts', base));
    return `url("fonts/${base}")`;
  });
  fs.writeFileSync(`${OUT}/real.css`, fixed);

  // 1 sheet
  await page.getByTestId('action-more').click();
  await page.getByTestId('action-snooze').click();
  await page.getByTestId('snooze-sheet-preset-1-hour').click();
  await save(page, 'sheet-before');
  await page.evaluate(() => { document.querySelector('.snooze-rule')?.remove(); document.querySelector('.snooze-run')?.remove(); });
  await save(page, 'sheet-after');
  await page.keyboard.press('Escape');

  // 2 goal step
  await seed(page, [row('chat_md', 'Migrate billing'), row('w2', 'Fix flaky checkout')]);
  await page.getByTestId('action-more').click();
  await page.getByTestId('action-snooze').click();
  await page.getByTestId('snooze-sheet-preset-until-complete').click();
  await page.getByTestId('snooze-sheet-confirm').click();
  await page.getByTestId('goal-edit-input').waitFor();
  await save(page, 'goal-before');
  await page.evaluate(() => {
    const m = document.querySelector('[data-testid=goal-edit-modal]') as HTMLElement;
    const ta = m.querySelector('.goal-edit-input')!;
    const acts = m.querySelector('.modal-actions')!;
    const title = document.createElement('div');
    title.className = 'snooze-sheet-titles proposal-goal-head';
    title.innerHTML = '<h2 class="display">Snooze until done</h2><span>Migrate billing</span>';
    [...m.children].forEach((c) => { if (c !== ta && c !== acts) c.remove(); });
    m.insertBefore(title, ta);
    const btns = [...acts.querySelectorAll('button')];
    btns.forEach((b) => { if (b.getAttribute('data-testid') === 'goal-edit-save') b.remove(); });
    const go = acts.querySelector('[data-testid=goal-edit-save-snooze]');
    if (go) go.textContent = 'Snooze until done';
  });
  await save(page, 'goal-after');
  await page.keyboard.press('Escape');

  // 3 back state
  await LAPSED(page);
  await page.waitForTimeout(300);
  await save(page, 'back-before');
  await page.evaluate(() => document.querySelectorAll('.snooze-back-row').forEach((e) => e.classList.remove('snooze-back-row')));
  await save(page, 'back-after');

  // 4 project snoozed: before = folder gone; after = folder keeps one line
  const H = 3_600_000;
  await seed(page, [
    row('chat_md', 'Elsewhere', { folder: '/home/tom/projects/other' }),
    row('w2', 'Fix flaky checkout', { snoozedUntil: Date.now() + 25 * H }),
    row('w3', 'Tempo timesheet', { snoozedUntil: Date.now() + 25 * H }),
  ]);
  await page.waitForTimeout(300);
  await save(page, 'project-before');
  await seed(page, [
    row('chat_md', 'Elsewhere', { folder: '/home/tom/projects/other' }),
    row('w2', 'Fix flaky checkout'),
  ]);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const r = document.querySelector('[data-testid=chat-row-w2]') as HTMLElement;
    const line = document.createElement('div');
    line.className = 'proposal-snoozed-line';
    line.innerHTML = '<span>2 snoozed</span><span>back Thu 11:00</span>';
    r.replaceWith(line);
  });
  await save(page, 'project-after');

  // 5 needs you while snoozed (new behaviour)
  await page.goto('/app/dev-harness.html?chat=chat_question');
  await page.waitForTimeout(1500);
  await save(page, 'needs-base');
});
