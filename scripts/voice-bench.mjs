// Voice provider benchmark: places short scripted calls against each voice agent
// provider through Patch's own host audio path and records, per call, how long
// the first audio took to come back after the caller stopped speaking, what the
// call cost as the provider reported it, and how the provider's context grew
// per turn. docs/voice-bench.md says how to run it and keeps the results.
//
//   node scripts/voice-bench.mjs --server https://patch.example --host <host name>
//     [--providers gemini,openai,elevenlabs,local]  which providers, in order
//     [--local-stt groq|whisper|parakeet|elevenlabs]  the Local voice agent's speech to text
//     [--local-model <provider>:<id>]         its text model, e.g. openai:gpt-6-luna
//     [--local-tts kokoro|openai|gemini|elevenlabs] [--local-voice <id>]  its text to speech
//                                             (each defaults to the account's own Local setup)
//     [--calls 10]                            calls per provider
//     [--budget 5]                            stop before total spend passes this (USD)
//     [--noise 20]                            the room's noise, as the peak of uniform noise in PCM16
//                                             units (20 is a quiet room, ~ -65 dBFS; 1000 is a noisy one,
//                                             ~ -35 dBFS), mixed into the speech and between words
//     [--max-call 0.25]                       the most one call can cost (USD): a run stops before
//                                             a call that could take the total past the budget
//     [--credential ~/.patch/credential.jwt]  a surface credential for the account, labelled `test-...`
//     [--folder <dir>]                        folder for the throwaway chat (default: a new temp dir)
//     [--chat <id> --chat-title <title>]      call into this existing chat instead of a throwaway one;
//                                             refused unless its title is exactly <title>; never archived
//     [--out results.json]                    write the raw results here
//
// Each call is one session of three spoken turns: a short question, a follow-up
// question, and a request to hand off to the chat. The speech is synthesised
// with macOS `say`, so it runs on a Mac. The account's settings are only read,
// never written: each call asks the server for a voice agent setup of its own
// (a per-session override that only a credential labelled `test-...` may
// request), so a bench that is killed leaves nothing to put back. Calls are made in a hidden throwaway chat that is archived afterwards.
// Calls bill the account's real provider keys: that is the point.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dialCall, mintBody } from './voice-bench-call.mjs';
import {
  callUsd,
  contextPerTurn,
  markdownTable,
  parseCallLine,
  summarise,
} from './voice-bench-lib.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WebSocket = createRequire(`${REPO}/packages/host/`)('ws');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const SERVER = (arg('server', process.env.PATCH_SERVER_URL) ?? '').replace(/\/$/, '');
const HOST = arg('host');
if (!SERVER || !HOST) {
  console.error(
    'usage: voice-bench.mjs --server <url> --host <name of the host that runs the chat> [options]',
  );
  process.exit(2);
}
const PROVIDERS = arg('providers', 'gemini,openai,elevenlabs').split(',');
const CALLS = Number(arg('calls', '10'));
const LOCAL_STT = arg('local-stt');
const LOCAL_MODEL = arg('local-model');
const CHAT = arg('chat');
const CHAT_TITLE = arg('chat-title');
const LOCAL_TTS = arg('local-tts');
const LOCAL_VOICE = arg('local-voice');
const NOISE_PEAK = Number(arg('noise', '20'));
const BUDGET_USD = Number(arg('budget', '5'));
const CRED = readFileSync(arg('credential', resolve(homedir(), '.patch/credential.jwt')), 'utf8')
  .trim()
  .split('\n')[0];
const OUT = arg('out');
const TRACE = process.argv.includes('--trace'); // print each event of each call, for working out a failure
const t0 = Date.now();

// What a call costs at most, so a run stops before a call that could pass the budget.
const MAX_CALL_USD = Number(arg('max-call', '0.25'));
const FRAME = 480; // 30 ms of 16 kHz PCM16
const FIRST_AUDIO_MS = 60_000;
const REPLY_END_MS = 90_000;
const TURN_GAP_MS = 700; // a person's pause between a reply finishing and their next words

// The fixed script: three turns per call, call i uses question i of each list.
const QUESTIONS = [
  'What is the capital of France?',
  'How many days are there in a leap year?',
  'What colour do you get by mixing blue and yellow?',
  'Which planet is closest to the sun?',
  'How many legs does a spider have?',
  'What is the boiling point of water in Celsius?',
  'Who wrote Romeo and Juliet?',
  'What is the largest ocean on Earth?',
  'How many minutes are there in two hours?',
  'What is the opposite of ancient?',
];
const FOLLOW_UPS = [
  'And what is the capital of Italy?',
  'And how many days in a normal year?',
  'And what do you get from red and white?',
  'And which planet is the furthest?',
  'And how many legs does an insect have?',
  'And at what temperature does it freeze?',
  'And who wrote Hamlet?',
  'And what is the smallest ocean?',
  'And how many seconds in one minute?',
  'And what is the opposite of heavy?',
];
const HANDOFF =
  'Please ask the chat to reply with just the single word done, and tell me what it says.';

const sh = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const patch = (...args) => sh('patch', args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, init = {}) {
  const res = await fetch(`${SERVER}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${CRED}`, 'content-type': 'application/json' },
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** Speak `text` with the system voice into 16 kHz mono PCM16. */
function synth(dir, name, text) {
  const wav = join(dir, `${name}.wav`);
  sh('say', ['-o', wav, '--file-format=WAVE', '--data-format=LEI16@16000', text]);
  const buf = readFileSync(wav);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      const pcm = new Int16Array(size >>> 1);
      for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(off + 8 + i * 2);
      return pcm;
    }
    off += 8 + size + (size % 2);
  }
  throw new Error(`${wav}: no data chunk`);
}

/** What an open mic hears between words, not digital zero: uniform noise of peak `--noise`. */
function roomNoise() {
  const f = new Int16Array(FRAME);
  for (let i = 0; i < f.length; i++) f[i] = Math.round((Math.random() - 0.5) * 2 * NOISE_PEAK);
  return f;
}

/** The same room under the speech. */
function withRoom(clip) {
  return Int16Array.from(clip, (v) =>
    Math.max(-32768, Math.min(32767, v + Math.round((Math.random() - 0.5) * 2 * NOISE_PEAK))),
  );
}

/** Send one mic frame and wait out its 30 ms, so audio goes up in real time. */
async function sendFrame(call, frame) {
  call.sendMic(frame);
  await sleep(30);
}

/** One call: dial it through the shared call line, run each turn, hang up. Returns what it measured. */
async function placeCall(chatId, clips, agent) {
  let firstAudioAt = null;
  let replyBytes = 0;
  let ended = false;
  let sessionId = null;
  const call = await dialCall({
    chatId,
    cred: CRED,
    WebSocket,
    wsUrl: (audioUrl) => `${SERVER.replace(/^http/, 'ws')}${audioUrl}`,
    serverWsUrl: `${SERVER.replace(/^http/, 'ws')}/ws`,
    mint: () =>
      api('/api/voice/token', {
        method: 'POST',
        body: JSON.stringify(mintBody({ chatId, agent })),
      }),
    onAudio: (bytes) => {
      if (firstAudioAt === null) {
        firstAudioAt = Date.now();
        if (TRACE) console.log(`  ${((firstAudioAt - t0) / 1000).toFixed(1)}s first audio`);
      }
      replyBytes += bytes;
    },
    onEvent: (ev) => {
      if (TRACE && ev.type !== 'audio.heartbeat')
        console.log(
          `  ${((Date.now() - t0) / 1000).toFixed(1)}s ${ev.type}${ev.state ? ` ${ev.state}` : ''}${ev.text ? ` "${ev.text}"` : ''}`,
        );
      if (ev.type === 'audio.tts_end') ended = true;
      if (ev.type === 'audio.error') console.warn(`  notice ${ev.code}: ${ev.message}`);
    },
  });
  sessionId = call.line.sessionId;
  const turns = [];
  try {
    for (const clip of clips) {
      firstAudioAt = null;
      replyBytes = 0;
      ended = false;
      for (let i = 0; i < clip.length; i += FRAME) {
        const slice = clip.subarray(i, Math.min(i + FRAME, clip.length));
        await sendFrame(
          call,
          slice.length === FRAME
            ? slice
            : Int16Array.from([...slice, ...new Int16Array(FRAME - slice.length)]),
        );
      }
      const speechEnd = Date.now();
      call.line.turn('speech_end');
      // The mic stays open and quiet, as it does on a real call, until the reply has been played.
      let turnOver = false;
      const quiet = (async () => {
        while (!turnOver && call.isOpen()) await sendFrame(call, roomNoise());
      })();
      try {
        await call.until('first audio', FIRST_AUDIO_MS, () => firstAudioAt !== null);
        call.line.turn('reply_audio');
        const firstAudioMs = firstAudioAt - speechEnd;
        await call.until('end of reply', REPLY_END_MS, () => ended);
        call.line.turn('reply_end');
        // The host's end of reply comes when the provider has finished generating, which is
        // faster than real time; a device is still playing it. Speaking before it has
        // finished would be barging in, so wait out its length (spec/07 § Fixed timings).
        const replySeconds = replyBytes / 2 / 24000;
        await sleep(Math.max(0, firstAudioAt + replySeconds * 1000 - Date.now()) + TURN_GAP_MS);
        turns.push({ firstAudioMs, replySeconds });
      } finally {
        turnOver = true;
        await quiet;
      }
    }
  } finally {
    await call.hangUp();
  }
  return { sessionId, turns };
}

const callLines = (chatId) =>
  JSON.parse(patch('chats', 'history', chatId, '--limit', '200', '--json')).events.filter(
    (e) =>
      e.type === 'chat.message' &&
      e.role === 'system' &&
      String(e.content).startsWith('[call] Call ended'),
  );

/** Wait for the summary line the host writes when the session ends. */
async function awaitCallLine(chatId, before) {
  for (let i = 0; i < 30; i++) {
    const lines = callLines(chatId);
    if (lines.length > before) return parseCallLine(lines[lines.length - 1].content);
    await sleep(1000);
  }
  throw new Error('no call summary line within 30s of hanging up');
}

// ---- run -----------------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), 'voice-bench-'));
const folder = arg('folder', tmp);
const original = (await api('/api/settings')).preferences.voiceAgent;
if (!original)
  throw new Error('the account has no voice agent setup to start from; set one in Settings first');
let chatId = null;
const results = { date: new Date().toISOString(), server: SERVER, providers: {} };
let spent = 0;
let failed = false;

// Leaves nothing behind: the chat archived, the clips gone. The account is never written.
// Each step is tried whatever the others do, and a step that fails says so loudly.
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  results.spentUsd = spent;
  const steps = {
    'write results': () => OUT && writeFileSync(OUT, JSON.stringify(results, null, 2)),
    'archive the throwaway chat': () => !CHAT && chatId && patch('chats', 'archive', chatId),
    'remove the clips': () => rmSync(tmp, { recursive: true, force: true }),
  };
  for (const [name, step] of Object.entries(steps)) {
    try {
      await step();
    } catch (e) {
      failed = true;
      console.error(`CLEANUP FAILED: ${name}: ${e.message}`);
    }
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => cleanup().finally(() => process.exit(130)));
}

try {
  if (CHAT) {
    // A call lands in the chat it names, so the chat's own title is checked first.
    if (!CHAT_TITLE) throw new Error('--chat needs --chat-title: the title the chat must have');
    const found = JSON.parse(patch('list', '--json')).chats.find((c) => c.chatId === CHAT);
    if (!found) throw new Error(`no chat ${CHAT}`);
    if (found.name !== CHAT_TITLE) {
      throw new Error(`chat ${CHAT} is titled "${found.name}", not "${CHAT_TITLE}": not calling`);
    }
    chatId = CHAT;
    console.log(`calling into ${chatId} "${CHAT_TITLE}"`);
  } else {
    chatId = JSON.parse(patch('chats', 'spawn', folder, '--name', 'voice-bench', '--json')).chatId;
    patch('chats', 'hide', chatId);
    console.log(`throwaway chat ${chatId} (hidden)`);
  }
  const clips = [];
  for (let i = 0; i < CALLS; i++) {
    clips.push([
      withRoom(synth(tmp, `q${i}`, QUESTIONS[i % QUESTIONS.length])),
      withRoom(synth(tmp, `f${i}`, FOLLOW_UPS[i % FOLLOW_UPS.length])),
      withRoom(synth(tmp, 'handoff', HANDOFF)),
    ]);
  }
  for (const provider of PROVIDERS) {
    const setups = { ...original.setups };
    let model;
    if (provider === 'local') {
      const [mp, ...mid] = (LOCAL_MODEL ?? '').split(':');
      const local = original.setups.local;
      if (!local) throw new Error('the account has no Local setup: update the server first');
      setups.local = {
        ...local,
        ...(LOCAL_STT ? { stt: { engine: LOCAL_STT } } : {}),
        ...(LOCAL_MODEL ? { model: { provider: mp, id: mid.join(':') } } : {}),
        ...(LOCAL_TTS || LOCAL_VOICE
          ? {
              tts: {
                backend: LOCAL_TTS ?? local.tts.backend,
                ...(LOCAL_VOICE ? { voice: LOCAL_VOICE } : {}),
              },
            }
          : {}),
      };
      const l = setups.local;
      model = `${l.model.id} (${l.stt.engine} → ${l.tts.backend})`;
    } else {
      model = original.setups[provider]?.model;
      if (!model) throw new Error(`${provider} has no model chosen in Settings → Voice calls`);
    }
    const agent = { ...original, provider, setups };
    const calls = [];
    // Recorded as it goes, so a run that stops part-way still writes what it measured.
    const record = (results.providers[provider] = { model, calls });
    for (let i = 0; i < CALLS; i++) {
      if (spent + MAX_CALL_USD > BUDGET_USD) {
        throw new Error(
          `stopping: $${spent.toFixed(3)} spent and the next call could pass the $${BUDGET_USD} budget`,
        );
      }
      const call = { n: i + 1, turns: [], context: [] };
      try {
        const before = callLines(chatId).length;
        const placed = await placeCall(chatId, clips[i], agent);
        call.turns = placed.turns;
        call.line = await awaitCallLine(chatId, before);
        call.context = contextPerTurn(
          sh('patch', ['logs', '--host', HOST, '--lines', '4000', '--server', SERVER]),
          placed.sessionId,
        );
        // Credits are ElevenLabs' own unit; its dollars are on the line when ElevenLabs reports them.
        const usd = callUsd(call.line);
        if (usd === null)
          throw new Error(`the call line has no price or credits: ${JSON.stringify(call.line)}`);
        spent += usd;
        console.log(
          `${provider} #${i + 1}: first audio ${call.turns.map((t) => `${t.firstAudioMs}ms`).join(', ')}; $${usd.toFixed(4)}; context ${call.context.join('/') || 'not reported'}`,
        );
      } catch (e) {
        call.error = e.message;
        failed = true;
        console.error(`${provider} #${i + 1} FAILED: ${e.message}`);
      }
      calls.push(call);
    }
    record.summary = summarise(calls);
  }
} finally {
  await cleanup();
  console.log(
    '\n' +
      JSON.stringify(
        Object.fromEntries(
          Object.entries(results.providers).map(([p, r]) => [
            p,
            { model: r.model, ...(r.summary ?? summarise(r.calls)) },
          ]),
        ),
        null,
        2,
      ),
  );
  console.log('\n' + markdownTable(results.providers));
  console.log(`spent (as the providers reported): $${spent.toFixed(3)}`);
}
if (failed) process.exit(1);
