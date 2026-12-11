import { test, expect } from '@playwright/test';
import { fakeMicScript } from './support/fakeMic.js';

// Real-browser e2e for a call the page runs with OpenAI itself (spec/07 § Direct
// provider sessions). The host is a fake audio socket that answers
// `audio.session_start` with `audio.direct_session`, and OpenAI is a second
// peer connection in the same page that answers the SDP offer, so the
// WebRTC connection, the data channel and the events over it are real. Above
// the sockets everything is real: the voice controller, the audio session, the
// OpenAI call and the call bar.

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
  window.__openaiGot = [];
  window.__openaiCalls = [];
  // OpenAI: answers the offer with a peer of its own, and speaks on its data channel.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input);
    if (url !== 'https://api.openai.com/v1/realtime/calls') return realFetch(input, init);
    window.__openaiCalls.push({ auth: init.headers.authorization, type: init.headers['content-type'] });
    const server = new RTCPeerConnection();
    server.ondatachannel = (e) => {
      const dc = e.channel;
      window.__openaiChannel = dc;
      dc.onmessage = (m) => window.__openaiGot.push(JSON.parse(m.data));
      const start = () => {
        const say = (ev) => dc.send(JSON.stringify(ev));
        window.__openaiSay = say;
        setTimeout(() => {
          say({ type: 'response.created' });
          say({
            type: 'response.function_call_arguments.done',
            call_id: 'call_e2e',
            name: 'check_status',
            arguments: '{}',
          });
          say({ type: 'response.done', response: { status: 'completed' } });
        }, 100);
      };
      // A channel handed over by the remote side may already be open.
      if (dc.readyState === 'open') start();
      else dc.onopen = start;
    };
    await server.setRemoteDescription({ type: 'offer', sdp: init.body });
    await server.setLocalDescription(await server.createAnswer());
    if (server.iceGatheringState !== 'complete') {
      await new Promise((r) => {
        server.onicegatheringstatechange = () => server.iceGatheringState === 'complete' && r();
      });
    }
    return new Response(server.localDescription.sdp, { status: 201 });
  };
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
      if (typeof data !== 'string') { this.sent.push({ type: 'PCM' }); return; }
      const f = JSON.parse(data);
      this.sent.push(f);
      if (f.type === 'audio.session_start') {
        setTimeout(() => this.frame({
          type: 'audio.direct_session',
          sessionId: f.sessionId,
          provider: 'openai',
          model: 'gpt-realtime',
          clientSecret: 'ek_e2e',
          expiresAt: Date.now() + 60000,
        }), 20);
        this.timer = setInterval(() => this.frame({ type: 'audio.heartbeat', sessionId: f.sessionId, n: this.beat = (this.beat ?? -1) + 1, rttMs: 5 }), 200);
      }
      if (f.type === 'audio.direct_tool_call') {
        setTimeout(() => this.frame({
          type: 'audio.direct_tool_result',
          sessionId: f.sessionId,
          callId: f.callId,
          output: JSON.stringify({ result: 'nothing is running' }),
        }), 20);
      }
    }
    close() {
      clearInterval(this.timer);
      this.readyState = 3;
      this.dispatchEvent(new CloseEvent('close'));
    }
  };
`;

type Frame = { type: string; [k: string]: unknown };

test('a call opens with OpenAI over WebRTC, runs a tool through the host and reports the conversation', async ({
  page,
}) => {
  test.setTimeout(60_000);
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
  await page.route('**/api/voice/token', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        token: 't',
        sessionId: 'sess_direct',
        audioUrl: '/audio/sess_direct',
        expiresAt: Date.now() + 60_000,
      }),
    }),
  );
  await page.goto('/app/dev-harness.html?chat=thread_manager&ws=fake&shell=1');
  await page.getByTestId('call-btn').click();
  const bar = page.getByTestId('voice-bar');
  // The page opened the session with the client secret, and says it is listening.
  await expect(bar).toHaveAttribute('data-state', 'live', { timeout: 15_000 });
  // The bar is up as the call is placed; the session opens once the host's record is followed.
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __openaiCalls: unknown[] }).__openaiCalls),
    )
    .toEqual([{ auth: 'Bearer ek_e2e', type: 'application/sdp' }]);

  const sent = (): Promise<Frame[]> =>
    page.evaluate(
      () =>
        (window as unknown as { __audioSockets: Array<{ sent: Frame[] }> }).__audioSockets.find(
          (s) => s.sent[0]?.type === 'audio.session_start',
        )!.sent,
    );
  // The tool call went to the host, and the host's answer reached OpenAI with a reply asked for.
  await expect
    .poll(async () => (await sent()).filter((f) => f.type === 'audio.direct_tool_call').length)
    .toBe(1);
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (window as unknown as { __openaiGot: Frame[] }).__openaiGot.map((e) => e.type),
      ),
    )
    .toEqual(expect.arrayContaining(['conversation.item.create', 'response.create']));

  // OpenAI speaks: the bar shows it, and the words go to the host for the chat.
  await page.evaluate(() => {
    const say = (window as unknown as { __openaiSay: (e: unknown) => void }).__openaiSay;
    say({ type: 'output_audio_buffer.started' });
    say({
      type: 'response.output_audio_transcript.delta',
      item_id: 'r1',
      delta: 'Nothing is running.',
    });
    say({
      type: 'response.output_audio_transcript.done',
      item_id: 'r1',
      transcript: 'Nothing is running.',
    });
    say({ type: 'response.done', response: { status: 'completed', usage: { input_tokens: 3 } } });
  });
  await expect(bar.getByRole('img', { name: 'Speaking' })).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __openaiSay: (e: unknown) => void }).__openaiSay({
      type: 'output_audio_buffer.stopped',
    }),
  );
  await expect(bar.getByRole('img', { name: 'Listening' })).toBeVisible();
  const frames = await sent();
  expect(
    frames.find((f) => f.type === 'audio.direct_transcript' && f.final === true),
  ).toMatchObject({
    role: 'assistant',
    text: 'Nothing is running.',
  });
  expect(frames.find((f) => f.type === 'audio.direct_usage')).toMatchObject({
    usage: { input_tokens: 3 },
  });
  // No microphone audio went up the socket.
  expect(frames.some((f) => f.type === 'PCM')).toBe(false);
});
