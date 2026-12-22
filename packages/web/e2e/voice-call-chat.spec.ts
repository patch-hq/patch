import { test, expect, type Page } from '@playwright/test';
import { callNoteLine } from '@patch/wire';

// spec/07 § 2. Voice call, § Latency, § The fast voice and the chat's agent,
// § Call cost — a call is the chat it was started on, spoken. Real browser,
// real CSS, dev harness (no backend): spoken turns are ordinary bubbles in
// the chat that grow in place, the call control shows the call is on, the
// bar says what the line is doing without repeating the words, and on the
// desktop shell it clears the window controls.

const CHAT = 'thread_manager';
const CALL = `/app/dev-harness.html?chat=${CHAT}&voice=call`;

type VoiceStoreHandle = {
  getState(): {
    setCallTranscript(t: string): void;
    setCallPhase(p: string): void;
  };
};

async function voice(page: Page, fn: string, arg: string): Promise<void> {
  await page.evaluate(
    ([f, a]) => {
      const store = (window as unknown as { __voiceStore: VoiceStoreHandle }).__voiceStore;
      (store.getState() as unknown as Record<string, (x: string) => void>)[f]!(a);
    },
    [fn, arg] as const,
  );
}

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((ev) => {
    (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
      .getState()
      .applyEvent(ev);
  }, event);
}

test.describe('a call is the chat, spoken', () => {
  test('the call button is lit while on a call on this chat, and ends it', async ({ page }) => {
    await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
    const btn = page.getByTestId('call-btn');
    await expect(btn).toBeVisible();
    await expect(btn).not.toHaveAttribute('data-live', 'true');
    const idleBg = await btn.evaluate((el) => getComputedStyle(el).backgroundColor);

    await page.goto(CALL);
    const live = page.getByTestId('call-btn');
    await expect(live).toHaveAttribute('data-live', 'true');
    await expect(live).toHaveAttribute('aria-pressed', 'true');
    const liveBg = await live.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(liveBg).not.toBe(idleBg);

    await live.click();
    await expect(page.getByTestId('voice-bar')).toHaveCount(0);
  });

  test('a spoken turn is an ordinary bubble that grows in place as the words stream', async ({
    page,
  }) => {
    await page.goto(CALL);
    const spoken = (content: string, role: 'user' | 'assistant', seq: number) =>
      emit(page, {
        type: 'chat.message',
        chatId: CHAT,
        role,
        content: `[voice • web] ${content}`,
        seq,
        createdAt: 1_000,
      });
    await spoken('add milk to', 'user', 9101);
    const stream = page.getByTestId('chat-stream');
    const bubble = stream.locator('.msg-user.voice');
    await expect(bubble).toHaveCount(1);
    await expect(bubble.locator('.content')).toHaveText('add milk to');
    // Tag stripped, the small phone mark kept, typed-message typography (no italics).
    await expect(bubble.getByTestId('msg-voice')).toHaveCount(1);
    const style = await bubble.locator('.content').evaluate((el) => getComputedStyle(el).fontStyle);
    expect(style).toBe('normal');

    // More words arrive for the same message: the same bubble grows, none is added.
    await spoken('add milk to the shopping list', 'user', 9101);
    await expect(bubble).toHaveCount(1);
    await expect(bubble.locator('.content')).toHaveText('add milk to the shopping list');

    // The voice's reply is its own bubble beneath, grown the same way.
    await spoken('Adding', 'assistant', 9102);
    await spoken('Adding it now.', 'assistant', 9102);
    const reply = stream.locator('.msg-assistant.voice');
    await expect(reply).toHaveCount(1);
    await expect(reply.locator('.content')).toHaveText('Adding it now.');

    // The bar says what the line is doing and carries no captions.
    // No surface-local live bubble exists any more.
    await expect(page.getByTestId('voice-live-bubble')).toHaveCount(0);
  });

  test('the bar shows no words while the user speaks', async ({ page }) => {
    await page.goto(CALL);
    await voice(page, 'setCallTranscript', 'add milk to');
    await expect(page.getByTestId('voice-bar')).not.toContainText('add milk');
    await expect(page.getByTestId('voice-live-bubble')).toHaveCount(0);
  });

  test('a hand-off is one box that opens to both sides; a finished call leaves its cost', async ({
    page,
  }) => {
    await page.goto(CALL);
    const handoff = (seq: number, rest: Record<string, unknown>) => ({
      type: 'chat.voice_handoff',
      chatId: CHAT,
      handoffId: 'h1',
      rowSeq: 9001,
      request: 'Add milk to the shopping list',
      sentAt: 1_000,
      seq,
      ...rest,
    });
    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'user',
      content: '[voice hand-off • web] Add milk to the shopping list',
      seq: 9001,
      createdAt: Date.now(),
    });
    await emit(page, handoff(9002, { state: 'waiting' }));
    const row = page.getByTestId('voice-handoff');
    const source = row.getByTestId('tool-source');
    await expect(row).toContainText('Asked the agent');
    await expect(row).toContainText('Add milk to the shopping list');
    await expect(row).not.toContainText('[voice');
    await expect(source).toHaveText('Hand-off · waiting');
    // The one tool-call box: a working dot for its icon, not a bubble.
    await expect(row).not.toHaveClass(/msg-user/);
    await expect(row.getByTestId('tool-icon')).toHaveAttribute('data-state', 'working');

    await emit(page, handoff(9003, { state: 'working', startedAt: Date.now() - 24_000 }));
    await expect(source).toContainText('working 0:2');
    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'assistant',
      content: 'Added milk.',
      seq: 9004,
      createdAt: Date.now(),
    });
    await emit(
      page,
      handoff(9005, {
        state: 'answered',
        endedAt: 39_000,
        answer: 'Added milk.',
        answerSeqs: [9004],
      }),
    );
    await expect(source).toHaveText('Hand-off · answered in 38s');
    await expect(row.getByTestId('tool-icon')).toHaveAttribute('data-state', 'done');
    // The answer belongs to the row: not a second copy in the transcript.
    await expect(page.getByTestId('chat-stream').getByText('Added milk.')).toHaveCount(0);
    await page.getByTestId('voice-handoff-summary').click();
    await expect(page.getByTestId('voice-handoff-body')).toContainText('Voice');
    await expect(page.getByTestId('voice-handoff-body')).toContainText(
      'Add milk to the shopping list',
    );
    await expect(page.getByTestId('voice-handoff-answer')).toContainText('Added milk.');

    await emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'system',
      content: '[call] Call 0:52 · Gemini Flash · $0.017',
      line: callNoteLine('Call 0:52 · Gemini Flash · $0.017'),
      seq: 9006,
      createdAt: Date.now(),
    });
    const summary = page.locator('[data-line-type="call"]');
    await expect(summary).toHaveText('Call 0:52 · Gemini Flash · $0.017');
  });

  test('on the desktop shell the bar clears the window controls and stays readable', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as { patch: unknown }).patch = { overlayTitleBar: true };
    });
    await page.goto(CALL);
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toBeVisible();
    // Three 12px lights from x=18 on a 20px pitch end at x=70, bottom at y=43.
    const head = await page.getByTestId('voice-bar-chat').boundingBox();
    expect(head!.x).toBeGreaterThanOrEqual(70);
    const box = await bar.boundingBox();
    expect(box!.y + box!.height).toBeGreaterThanOrEqual(43);
    const region = await bar.evaluate((el) =>
      getComputedStyle(el).getPropertyValue('-webkit-app-region').trim(),
    );
    expect(region).toBe('drag');
    const endRegion = await page
      .getByTestId('voice-bar-end')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region').trim());
    expect(endRegion).toBe('no-drag');

    // WCAG AA contrast for every piece of text on the bar.
    const ratios = await bar.evaluate((el) => {
      const lum = (c: string): number => {
        const [r, g, b] = (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number) as [
          number,
          number,
          number,
        ];
        const ch = (v: number): number => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
      };
      const bg = lum(getComputedStyle(el).backgroundColor);
      return [...el.querySelectorAll('[data-testid^="voice-bar-"]')]
        .filter((n) => (n.textContent ?? '').trim().length > 0)
        .map((n) => {
          const fg = lum(getComputedStyle(n).color);
          const [hi, lo] = fg > bg ? [fg, bg] : [bg, fg];
          return (hi + 0.05) / (lo + 0.05);
        });
    });
    expect(ratios.length).toBeGreaterThan(0);
    for (const r of ratios) expect(r).toBeGreaterThanOrEqual(4.5);
  });
});
