// The benchmark's call speaks the wire protocol through the wire package's own
// codec, so this fails when its frames stop decoding: a fake host decodes every
// frame the script sends with `decodeAudio` (the host's own check, which is
// strict), and answers as a real host does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
  endCallViaServer,
  dialCall,
  mintBody,
  micFrame,
  sessionStartFrame,
  MIC_FRAME_SAMPLES,
} from './voice-bench-call.mjs';
import { decodeAudio, encodeAudio } from '../packages/wire/dist/audio.js';

const { WebSocket, WebSocketServer } = createRequire(new URL('../packages/host/', import.meta.url))(
  'ws',
);

const claims = { accountId: 'acct', surfaceId: 'surf' };
const header = Buffer.from(JSON.stringify({ alg: 'EdDSA' })).toString('base64url');
const token = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const cred = `${header}.${Buffer.from(JSON.stringify({ surface_id: 'surf' })).toString('base64url')}.sig`;

test('the session start frame decodes as the host decodes it', () => {
  const frame = sessionStartFrame({ minted: { sessionId: 's1', token }, claims, chatId: 'c1' });
  const ev = decodeAudio(frame);
  assert.equal(ev.type, 'audio.session_start');
  assert.equal(ev.sessionId, 's1');
});

test('a mic frame is raw PCM16, and the wrong size is refused', () => {
  const pcm = new Int16Array(MIC_FRAME_SAMPLES).fill(7);
  assert.equal(micFrame(pcm).byteLength, MIC_FRAME_SAMPLES * 2);
  assert.throws(() => micFrame(new Int16Array(10)), /480 samples/);
});

test('a call against a host that decodes strictly goes live, streams mic, and ends through the server', async () => {
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  const seen = { text: [], binary: 0, ended: null, hello: null };
  wss.on('connection', (ws, req) => {
    if (req.url === '/ws') {
      ws.on('message', (d) => {
        const ev = JSON.parse(d.toString());
        const record = (state) => ({
          callId: 'call-1',
          kind: 'app',
          chatId: 'c1',
          state,
          surfaceId: 'surf',
          surfaceKind: 'desktop',
        });
        if (ev.type === 'hello') {
          seen.hello = ev;
          ws.send(JSON.stringify({ type: 'auth.ok' }));
          ws.send(JSON.stringify({ type: 'call.set', records: [record('live')] }));
        } else if (ev.type === 'call.command') {
          seen.ended = ev;
          ws.send(JSON.stringify({ type: 'call.record', record: record('ended') }));
        }
      });
      return;
    }
    ws.on('message', (d, isBinary) => {
      if (isBinary) return void seen.binary++;
      const ev = decodeAudio(d.toString()); // throws on a frame the host would reject
      seen.text.push(ev.type);
      if (ev.type === 'audio.session_start') {
        ws.send(encodeAudio({ type: 'audio.state', sessionId: ev.sessionId, state: 'listening' }));
        // The host's heartbeat carries the call's running cost; the call line must take it.
        ws.send(
          encodeAudio({
            type: 'audio.heartbeat',
            sessionId: ev.sessionId,
            n: 0,
            cost: { usd: 0.01, estimate: true },
          }),
        );
      }
    });
  });
  await new Promise((r) => http.listen(0, r));
  const base = `ws://127.0.0.1:${http.address().port}`;
  try {
    const call = await dialCall({
      chatId: 'c1',
      cred,
      WebSocket,
      wsUrl: (p) => `${base}${p}`,
      serverWsUrl: `${base}/ws`,
      mint: async () => ({ sessionId: 's1', token, audioUrl: '/audio/s1' }),
      onEvent: () => {},
      onAudio: () => {},
    });
    call.sendMic(new Int16Array(MIC_FRAME_SAMPLES));
    await new Promise((r) => setTimeout(r, 100));
    await call.hangUp();
    assert.equal(seen.text[0], 'audio.session_start');
    assert.equal(seen.binary, 1);
    assert.equal(seen.ended.op, 'end');
    assert.equal(seen.ended.callId, 'call-1');
    assert.match(seen.hello.deviceId, /^[0-9a-f-]{36}$/);
    assert.equal(seen.hello.deviceName, 'Voice bench');
  } finally {
    wss.close();
    http.close();
  }
});

test('a bench call carries its own voice agent setup in the token request', () => {
  const agent = { provider: 'local', setups: {} };
  assert.deepEqual(mintBody({ chatId: 'c1', agent }).agent, agent);
  assert.throws(() => mintBody({ chatId: 'c1' }), /voice agent setup/);
});

test('the bench never writes the account settings', () => {
  const src = readFileSync(new URL('./voice-bench.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\/api\/settings['"`][^)]*PATCH/s);
  assert.doesNotMatch(src, /method: 'PATCH'/);
});

test('a server that closes the channel fails the end at once, not after the 20 s wait', async () => {
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  wss.on('connection', (ws) => ws.close(4401, 'refused'));
  await new Promise((r) => http.listen(0, r));
  try {
    const started = Date.now();
    await assert.rejects(
      endCallViaServer({
        WebSocket,
        serverWsUrl: `ws://127.0.0.1:${http.address().port}/ws`,
        cred,
        chatId: 'c1',
      }),
      /server closed the channel \(4401 refused\)/,
    );
    assert.ok(Date.now() - started < 5_000);
  } finally {
    wss.close();
    http.close();
  }
});
