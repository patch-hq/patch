// One benchmark call over the host audio path, spoken the way the web client
// speaks it: the frames are built and read with the wire package's own codec
// (`@patch/wire/audio`), and the line's lifecycle (acknowledgement, heartbeat,
// call log sent to the host, ending) is the shared `CallLine`
// (`@patch/wire/call-line`) that web, desktop and Android drive. Nothing here
// hand-writes a frame, so a change to the wire schema breaks this at the
// parse, not at the host.
//
// A benchmark never redials: a line that drops fails the call, loudly.

import { randomUUID } from 'node:crypto';
import {
  onCallOf,
  AudioSessionStartEvent,
  decodeAudio,
  encodeAudio,
  heartbeatEcho,
} from '../packages/wire/dist/audio.js';
import { CallLine } from '../packages/wire/dist/call-line.js';
import { WIRE_PROTOCOL_VERSION } from '../packages/wire/dist/index.js';

/** Who the bench is on the server channel: stated on every connect (spec/10 § Surface linking). */
const BENCH_DEVICE_ID = randomUUID();

export const MIC_FRAME_SAMPLES = 480; // 30 ms of 16 kHz PCM16

/** The first frame on the audio socket, validated against the wire schema. */
export function sessionStartFrame({ minted, claims, chatId }) {
  return encodeAudio(
    AudioSessionStartEvent.parse({
      type: 'audio.session_start',
      sessionId: minted.sessionId,
      accountId: claims.accountId,
      surfaceId: claims.surfaceId,
      surfaceKind: 'desktop',
      chatId,
      role: 'voice-call',
      token: minted.token,
      mode: 'call',
    }),
  );
}

/**
 * The token request for a bench call. `agent` is the voice agent setup this one
 * session runs (the server signs it into the token for a `test-` credential),
 * so a bench never changes the account's own setting.
 */
export function mintBody({ chatId, agent }) {
  if (!agent) throw new Error('a bench call needs the voice agent setup it runs');
  return { chatId, role: 'voice-call', surfaceKind: 'desktop', agent };
}

/** A mic frame is the raw PCM16 bytes, with no envelope (as the web client sends it). */
export function micFrame(pcm) {
  if (pcm.length !== MIC_FRAME_SAMPLES)
    throw new Error(`mic frame must be ${MIC_FRAME_SAMPLES} samples`);
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
}

/**
 * Dial one call. `mint` returns the server's voice token response for the
 * chat; `WebSocket` is the `ws` class. Resolves once the host has
 * acknowledged the session, with a handle to stream mic frames, read what the
 * host sends back, and hang up.
 */
export function dialCall({ mint, WebSocket, wsUrl, serverWsUrl, cred, chatId, onEvent, onAudio }) {
  let ws = null;
  let failure = null;
  const waiters = new Set();
  const settle = () => waiters.forEach((w) => w());
  const fail = (e) => {
    failure ??= e;
    settle();
  };
  const line = new CallLine({
    dial: (attempt) => {
      void (async () => {
        const minted = await mint();
        const claims = JSON.parse(
          Buffer.from(minted.token.split('.')[1], 'base64url').toString('utf8'),
        );
        ws = new WebSocket(wsUrl(minted.audioUrl));
        ws.binaryType = 'arraybuffer';
        ws.on('open', () => ws.send(sessionStartFrame({ minted, claims, chatId })));
        ws.on('message', (data, isBinary) => {
          // A frame the call line or the caller cannot take fails the call, loudly, and never the process.
          try {
            handleMessage(data, isBinary);
          } catch (e) {
            fail(e);
          }
        });
        const handleMessage = (data, isBinary) => {
          if (isBinary) return onAudio(data.byteLength ?? data.length);
          const frame = decodeAudio(typeof data === 'string' ? data : Buffer.from(data));
          if (frame.type === 'audio.heartbeat') ws.send(JSON.stringify(heartbeatEcho(frame)));
          if (frame.type === 'audio.heartbeat') line.heartbeat(attempt, frame);
          if (frame.type === 'audio.state' && frame.state !== 'connecting')
            line.acked(attempt, frame.sessionId);
          // A notice is shown and the call carries on; any other error ends it (as on every surface).
          if (frame.type === 'audio.error' && onCallOf(frame.code) === 'ends')
            line.fail(attempt, `audio.error ${frame.code}: ${frame.message}`);
          onEvent(frame);
          settle();
        };
        ws.on('close', (code) =>
          line.lost(attempt, 'connection_closed', `socket closed (${code})`),
        );
        ws.on('error', (e) => fail(e));
      })().catch(fail);
    },
    hangUp: () => ws?.close(),
    send: (_attempt, frame) => {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(encodeAudio(frame));
      return true;
    },
    phase: (next, _prev, reason) => {
      if (next === 'failed') fail(new Error(reason));
      if (next === 'reconnecting' || next === 'ended')
        fail(new Error(`line dropped mid-call (${next})`));
      settle();
    },
    contact: () => {},
    cost: () => {}, // the host's running cost; the call's final cost is read from the chat's call line
  });

  const until = (what, ms, pred) =>
    new Promise((resolve, reject) => {
      const check = () => {
        if (failure) return done(reject, failure);
        if (pred()) return done(resolve);
      };
      const t = setTimeout(
        () => done(reject, new Error(`${what}: nothing within ${ms / 1000}s`)),
        ms,
      );
      const done = (fn, v) => (clearTimeout(t), waiters.delete(check), fn(v));
      waiters.add(check);
      check();
    });

  line.start();
  return until('the host acknowledging the call', 30_000, () => line.phase === 'live').then(() => ({
    line,
    until,
    sendMic: (pcm) => ws.send(micFrame(pcm)),
    isOpen: () => ws?.readyState === WebSocket.OPEN,
    /**
     * Hang up as a surface does: the line sends its call log to the host, then
     * the end goes through the server's channel (spec/07 § Ending a call) and
     * the bench waits until the server has recorded it.
     */
    hangUp: async () => {
      line.end();
      try {
        await endCallViaServer({ WebSocket, serverWsUrl, cred, chatId });
      } finally {
        ws.close();
      }
    },
  }));
}

/**
 * End the bench's call on `chatId` through the server channel: the server's call set
 * (sent on connect) names it, a `call.command` ends it, and its record turning `ended`
 * is the server having recorded the end.
 */
export function endCallViaServer({ WebSocket, serverWsUrl, cred, chatId }) {
  const surfaceId = JSON.parse(
    Buffer.from(cred.split('.')[1], 'base64url').toString('utf8'),
  ).surface_id;
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(serverWsUrl);
    let callId;
    const t = setTimeout(
      () => done(reject, new Error('the server did not record the end of the call within 20s')),
      20_000,
    );
    const done = (fn, v) => (clearTimeout(t), sock.close(), fn(v));
    sock.on('open', () =>
      sock.send(
        JSON.stringify({
          type: 'hello',
          clientType: 'surface-cli',
          clientVersion: 'voice-bench',
          protocol: WIRE_PROTOCOL_VERSION,
          auth: cred,
          deviceId: BENCH_DEVICE_ID,
          deviceName: 'Voice bench',
        }),
      ),
    );
    sock.on('error', (e) => done(reject, e));
    // A server that closes the channel (a refused hello, a drop) will never record the end.
    sock.on('close', (code, reason) =>
      done(
        reject,
        new Error(
          `the server closed the channel (${code} ${reason.toString()}) before recording the end`,
        ),
      ),
    );
    sock.on('message', (data) => {
      const ev = JSON.parse(data.toString());
      if (ev.type === 'call.set' && callId === undefined) {
        const live = ev.records.find(
          (r) => r.chatId === chatId && r.surfaceId === surfaceId && r.state !== 'ended',
        );
        if (!live) return done(reject, new Error(`the server holds no open call on ${chatId}`));
        callId = live.callId;
        sock.send(
          JSON.stringify({ type: 'call.command', requestId: `end-${callId}`, op: 'end', callId }),
        );
      } else if (
        ev.type === 'call.record' &&
        ev.record.callId === callId &&
        ev.record.state === 'ended'
      )
        done(resolve);
      else if (ev.type === 'auth.revoked' || ev.type === 'auth.expired')
        done(reject, new Error(`server: ${ev.type}`));
    });
  });
}
