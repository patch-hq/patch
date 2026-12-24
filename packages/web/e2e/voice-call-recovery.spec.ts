import { test, expect, type Page } from '@playwright/test';
import { fakeMicScript } from './support/fakeMic.js';

// Real-browser e2e for a dropped call coming back (spec/07 § A dropped call
// comes back, § Call logs), on the web and desktop app.
//
// The host is a fake audio socket that speaks the real wire frames: it answers
// `audio.session_start` with a turn state and a heartbeat every 200 ms. The
// first session's heartbeats stop after a few and its socket then closes, as a
// line the network has dropped does. The page must say Lost contact, resume
// asking for the same session, and once the new session is up send the log of
// the drop. (Silence alone never drops a line: spec/07 § A dropped call comes back.) Everything above the socket is real: the voice
// controller, the shared call line, the audio session decoder and the bar.

const CREDENTIAL = (() => {
  const b64 = (o: unknown): string =>
    Buffer.from(JSON.stringify(o))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${b64({ alg: 'EdDSA', typ: 'JWT' })}.${b64({
    surface_id: 'surface_e2e',
    surface_kind: 'web',
  })}.sig`;
})();

const BOOT = `
  window.localStorage.setItem('patch.credential.v1', ${JSON.stringify(CREDENTIAL)});
  ${fakeMicScript()}
  window.__audioSockets = [];
  window.__audioSessions = 0;
  window.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    binaryType = 'arraybuffer';
    constructor(url) {
      super();
      this.url = url;
      this.sent = [];
      window.__audioSockets.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 0);
    }
    frame(f) {
      if (this.readyState !== 1) return;
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(f) }));
    }
    send(data) {
      if (typeof data !== 'string') return; // mic PCM
      const f = JSON.parse(data);
      this.sent.push(f);
      if (f.type !== 'audio.session_start') return;
      const session = window.__audioSessions++;
      // A real host answers over the network, after the page has sent this.
      setTimeout(() => this.frame({ type: 'audio.state', sessionId: f.sessionId, state: 'listening' }), 20);
      let seq = 0;
      // The first session's line goes dead after three heartbeats, then closes.
      const beats = session === 0 && !window.__holdLine ? 3 : Infinity;
      if (session === 0 && !window.__holdLine) setTimeout(() => this.close(), 1200);
      this.timer = setInterval(() => {
        if (seq >= beats) return;
        this.frame({ type: 'audio.heartbeat', sessionId: f.sessionId, n: seq, rttMs: 12 });
        seq++;
      }, 200);
    }
    close(code, reason) {
      clearInterval(this.timer);
      this.readyState = 3;
      this.dispatchEvent(new CloseEvent('close', { reason: reason ?? '' }));
    }
  };
`;

/** The harness with a fake host behind the audio socket. */
async function openHarness(page: Page): Promise<void> {
  await page.addInitScript(BOOT);
  await page.route('**/api/auth/me', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        account: { accountId: 'acct_e2e', userPublicKey: 'pk', createdAt: 0 },
      }),
    }),
  );
  let minted = 0;
  await page.route('**/api/voice/token', (r) => {
    minted += 1;
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        token: 't',
        sessionId: `sess_${minted}`,
        audioUrl: `/audio/sess_${minted}`,
        expiresAt: Date.now() + 60_000,
      }),
    });
  });
  await page.goto('/app/dev-harness.html?chat=thread_manager&ws=fake&shell=1');
}

test('a call whose socket drops says Lost contact, resumes, and sends the log once back', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await openHarness(page);
  await page.getByTestId('call-btn').click();
  const bar = page.getByTestId('voice-bar');
  await expect(bar).toHaveAttribute('data-state', 'live');

  // The heartbeats stop and the socket closes: the line is lost.
  await expect(bar).toHaveAttribute('data-state', 'reconnecting', { timeout: 6_000 });
  await expect(page.getByTestId('voice-bar-status')).toContainText('Reconnecting…');
  // …and the resume brings it back.
  await expect(bar).toHaveAttribute('data-state', 'live', { timeout: 6_000 });

  const sockets = await page.evaluate(() =>
    (
      window as unknown as { __audioSockets: Array<{ sent: Array<Record<string, unknown>> }> }
    ).__audioSockets.map((s) => s.sent),
  );
  const audio = sockets.filter((sent) => sent[0]?.type === 'audio.session_start');
  expect(audio).toHaveLength(2);
  const [first, second] = audio as [Array<Record<string, unknown>>, Array<Record<string, unknown>>];
  // Every heartbeat was echoed.
  expect(first.filter((f) => f.type === 'audio.heartbeat').map((f) => f.n)).toEqual([0, 1, 2]);
  // The redial is the same call, not a new one: it names the call's id and chat
  // (the host's record resolves the held session from the callId), and it does
  // not name a session to resume.
  expect(first[0]).toMatchObject({ type: 'audio.session_start', callId: expect.any(String) });
  expect(second[0]).toMatchObject({
    type: 'audio.session_start',
    callId: (first[0] as { callId: string }).callId,
    chatId: (first[0] as { chatId: string }).chatId,
  });
  expect(second[0]).not.toHaveProperty('resumes');
  // The log of the drop went on the new session.
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __audioSockets: Array<{ sent: Array<{ type: string }> }>;
            }
          ).__audioSockets
            .at(-1)!
            .sent.filter((f) => f.type === 'audio.call_log').length,
      ),
    )
    .toBe(1);
  const log = await page.evaluate(
    () =>
      (
        window as unknown as {
          __audioSockets: Array<{ sent: Array<{ type: string; entries?: unknown[] }> }>;
        }
      ).__audioSockets
        .at(-1)!
        .sent.find((f) => f.type === 'audio.call_log')!.entries,
  );
  expect(log).toEqual([
    expect.objectContaining({
      kind: 'audio_stopped',
      sessionId: 'sess_1',
      reason: 'connection_closed',
    }),
    expect.objectContaining({
      kind: 'quality',
      sessionId: 'sess_1',
      heartbeats: 3,
      rttMs: { min: 12, avg: 12, max: 12 },
    }),
    expect.objectContaining({ kind: 'reconnected', sessionId: 'sess_2', attempts: 1 }),
  ]);
});

test('a call that moves to a chat on another host dials it there at once, and never says it was lost', async ({
  page,
}) => {
  await page.addInitScript('window.__holdLine = true;');
  await openHarness(page);
  await page.getByTestId('call-btn').click();
  const bar = page.getByTestId('voice-bar');
  await expect(bar).toHaveAttribute('data-state', 'live');
  // The line itself is up once the page has answered a heartbeat on it.
  await page.waitForFunction(() =>
    (
      window as unknown as { __audioSockets: Array<{ sent: Array<{ type: string }> }> }
    ).__audioSockets.some((s) => s.sent.some((f) => f.type === 'audio.heartbeat')),
  );
  await page.evaluate(() => {
    const states: string[] = [];
    (window as unknown as { __states: string[] }).__states = states;
    const el = document.querySelector('[data-testid="voice-bar"]')!;
    new MutationObserver(() => states.push(el.getAttribute('data-state') ?? '')).observe(el, {
      attributes: true,
      attributeFilter: ['data-state'],
    });
  });

  // The server's record of the call on its new chat, then the old host letting go of its session.
  const callId = await page.evaluate(() => {
    const w = window as unknown as {
      __voiceStore: {
        getState(): {
          calls: { calls: Record<string, Record<string, unknown>> };
          applyCallRecord(record: unknown, surfaceId: unknown): void;
        };
      };
      __audioSockets: Array<{
        sent: Array<{ type: string }>;
        close(code: number, reason: string): void;
      }>;
    };
    const store = w.__voiceStore.getState();
    const record = Object.values(store.calls.calls)[0]!;
    store.applyCallRecord(
      {
        ...record,
        chatId: 'chat_forked',
        state: 'connecting',
        sessionId: null,
        rev: (record['rev'] as number) + 1,
      },
      record['surfaceId'],
    );
    w.__audioSockets.find((s) => s.sent[0]?.type === 'audio.session_start')!.close(1000, 'moved');
    return record['callId'] as string;
  });

  const starts = () =>
    page.evaluate(() =>
      (
        window as unknown as { __audioSockets: Array<{ sent: Array<Record<string, unknown>> }> }
      ).__audioSockets
        .map((s) => s.sent[0])
        .filter((f) => f?.['type'] === 'audio.session_start'),
    );
  // Well inside the second a dropped line waits before it redials.
  await expect.poll(async () => (await starts()).length, { timeout: 900 }).toBe(2);
  expect((await starts())[1]).toMatchObject({ callId, chatId: 'chat_forked' });
  await expect(bar).toHaveAttribute('data-state', 'live');
  expect(
    await page.evaluate(() => (window as unknown as { __states: string[] }).__states),
  ).not.toContain('reconnecting');
});
