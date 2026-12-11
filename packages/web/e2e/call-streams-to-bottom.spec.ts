import { test, expect, type Page } from '@playwright/test';

// spec/14 § Main chat panel — Scroll position: during a call the host writes
// each spoken turn into the chat as soon as its first words arrive and rewrites
// it in place every ~150 ms as the transcript grows, the user's turn and the
// voice's reply alternating. The chat must stay on the bottom through all of
// it, never short of it, and never show the "new" button.

// A history longer than the window the panel paints (60 entries), so the window
// slides as the call adds turns.
const CHAT = 'chat_long_history';

test.use({ viewport: { width: 900, height: 600 } });

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((ev) => {
    (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
      .getState()
      .applyEvent(ev);
  }, event);
}

const words = (n: number): string => Array.from({ length: n }, (_v, i) => `word${i}`).join(' ');

test('rate-limited in-place edits of spoken turns keep the chat on the bottom', async ({
  page,
}) => {
  await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
  const stream = page.locator('.chat-stream');
  const gap = () => stream.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(gap, { timeout: 4000 }).toBeLessThan(2);

  await page.evaluate(() => {
    const w = window as unknown as {
      __voiceStore: { getState(): { applyCallRecord(r: object, surfaceId: string): void } };
    };
    w.__voiceStore.getState().applyCallRecord(
      {
        callId: 'scroll-call',
        kind: 'agent',
        chatId: 'chat_long_history',
        state: 'live',
        surfaceId: 'harness-self',
        surfaceKind: 'web',
        sessionId: null,
        startedAt: Date.now(),
        rev: 1,
      },
      'harness-self',
    );
  });
  await expect.poll(gap, { timeout: 4000 }).toBeLessThan(2);

  const spoken = (role: 'user' | 'assistant', content: string, seq: number) =>
    emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role,
      content: `[voice • web] ${content}`,
      seq,
      createdAt: 1_000,
    });

  // Sample the gap on every frame for the whole exchange. A line wrapping can
  // leave the bottom a frame behind (the pin lands before the next paint), so
  // what must never happen is the chat staying short of the bottom.
  await page.evaluate(() => {
    const el = document.querySelector('.chat-stream')!;
    const w = window as unknown as { __run: number; __longest: number; __stop: boolean };
    w.__run = 0;
    w.__longest = 0;
    w.__stop = false;
    const tick = (): void => {
      requestAnimationFrame(() => {
        const g = el.scrollHeight - el.clientHeight - el.scrollTop;
        w.__run = g > 4 ? w.__run + 1 : 0;
        w.__longest = Math.max(w.__longest, w.__run);
        if (!w.__stop) tick();
      });
    };
    tick();
  });

  let seq = 9200;
  for (let turn = 0; turn < 4; turn++) {
    const user = seq++;
    const reply = seq++;
    for (let n = 1; n <= 40; n += 3) {
      await spoken('user', words(n), user);
      await page.waitForTimeout(120);
    }
    // The voice hands the request on: a tool box, the hand-off's own row, its
    // state moving on, then the answer; all while its reply is still growing.
    const callId = `c${turn}`;
    await emit(page, {
      type: 'chat.tool_call',
      chatId: CHAT,
      tool: 'send_to_chat',
      args: { message: words(30) },
      callId,
      seq: seq++,
      startedAt: Date.now(),
    });
    const rowSeq = seq++;
    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'user',
      content: `[voice hand-off • web] ${words(25)}`,
      seq: rowSeq,
      createdAt: 1_000,
    });
    const handoff = (state: string, extra: Record<string, unknown> = {}) =>
      emit(page, {
        type: 'chat.voice_handoff',
        chatId: CHAT,
        handoffId: `h${turn}`,
        rowSeq,
        request: words(25),
        state,
        sentAt: 1_000,
        seq: seq++,
        ...extra,
      });
    await handoff('waiting');
    for (let n = 1; n <= 90; n += 6) {
      await spoken('assistant', words(n), reply);
      if (n === 19) await handoff('working', { startedAt: 1_100 });
      if (n === 37) {
        await emit(page, {
          type: 'chat.tool_result',
          chatId: CHAT,
          callId,
          result: { ok: true, text: words(60) },
          seq: seq++,
        });
      }
      if (n === 61)
        await handoff('answered', { startedAt: 1_100, endedAt: 2_000, answer: words(80) });
      await page.waitForTimeout(120);
    }
  }
  await page.evaluate(() => ((window as unknown as { __stop: boolean }).__stop = true));
  const longest = await page.evaluate(() => (window as unknown as { __longest: number }).__longest);
  expect(longest).toBeLessThan(5);
  await expect(page.getByTestId('scroll-to-bottom')).toHaveCount(0);
  await expect.poll(gap).toBeLessThan(2);
});
