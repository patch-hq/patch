// What a real-browser dictation spec needs: a microphone that is a generated marker WAV (no sound, no device) and
// a stand-in for the host's live leg. The audio is marker audio: a word every 0.4 s, each a tone of its own pitch, so
// what the server was given can be read back and counted.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { entryText, withAccountConnected, type RealStack } from './realStack.js';

export const WORD_SAMPLES = 6400;
export const CYCLE = 100;
const pitch = (word: number): number => 200 + 40 * word;
const dir = mkdtempSync(join(tmpdir(), 'patch-dictation-'));
const wav = join(dir, 'marker.wav');
{
  // 48 kHz stereo, the format Chromium's fake capture reads.
  const frames = WORD_SAMPLES * 3;
  const pcm = Buffer.alloc(CYCLE * frames * 4);
  for (let i = 0; i < CYCLE * frames; i++) {
    // A tone whose pitch is the word's number: a constant level would be filtered out as DC.
    const word = Math.floor(i / frames) + 1;
    const v = Math.round(12000 * Math.sin((2 * Math.PI * pitch(word) * (i % frames)) / 48000));
    pcm.writeInt16LE(v, i * 4);
    pcm.writeInt16LE(v, i * 4 + 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(2, 22);
  head.writeUInt32LE(48000, 24);
  head.writeUInt32LE(48000 * 4, 28);
  head.writeUInt16LE(4, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  writeFileSync(wav, Buffer.concat([head, pcm]));
}

/** `test.use` this: Chromium's fake microphone plays the marker WAV. */
export const markerMic = {
  permissions: ['microphone' as const],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
    ],
  },
};

/** The word numbers a clip holds, read off its WAV: one per 0.4 s window. */
export function wordsOf(audio: Buffer): number[] {
  const pcm = new Int16Array(
    audio.buffer.slice(audio.byteOffset + 44, audio.byteOffset + audio.length),
  );
  const out: number[] = [];
  const mid = WORD_SAMPLES / 4;
  for (let i = 0; i + WORD_SAMPLES <= pcm.length; i += WORD_SAMPLES) {
    let crossings = 0;
    for (let j = i + mid + 1; j < i + WORD_SAMPLES - mid; j++)
      if (pcm[j - 1]! < 0 !== pcm[j]! < 0) crossings++;
    const hz = crossings / 2 / ((WORD_SAMPLES - 2 * mid) / 16000);
    out.push(hz < 100 ? 0 : Math.round((hz - 200) / 40));
  }
  return out;
}

const paired = new WeakSet<BrowserContext>();

export type Host = {
  heard: () => number;
  cut: () => void;
  /** Sessions the page has opened on the stand-in host. */
  sessions: () => number;
  mode: 'whole' | 'error' | 'settling';
};

export async function setUp(stack: RealStack, page: Page, hostMode: Host['mode']): Promise<Host> {
  // One credential per browser context: every tab of it is the same signed-in surface.
  if (!paired.has(page.context())) {
    paired.add(page.context());
    const credential = await stack.credential(`dictation-${Date.now()}`);
    await page.context().addInitScript((jwt) => {
      if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', jwt);
    }, credential);
  }
  await withAccountConnected(page);
  // Dictation on Deepgram: the engine is the account's setting.
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const state = (await res.json()) as {
      preferences: { voiceConfig: typeof DEFAULT_SHARED_SETTINGS.voiceConfig };
    };
    state.shared.secrets.claude = [{ id: 'a1', label: 'Default', connected: true }];
    state.shared.secrets.providerKeys = [
      ...state.shared.secrets.providerKeys.filter((k) => k['id'] !== 'deepgram'),
      { id: 'deepgram', set: true },
    ];
    const base = state.preferences.voiceConfig;
    state.preferences.voiceConfig = {
      ...base,
      dictation: { ...base.dictation, computer: 'deepgram' },
    };
    await route.fulfill({ response: res, json: state });
  });
  await page.route('**/api/voice/token*', (route) =>
    route.fulfill({
      json: {
        token: 't',
        sessionId: 'sess-1',
        audioUrl: '/audio/fake-host',
        expiresAt: 0,
        // A host that settles words says so in the token; the others stay silent, as an older one does.
        ...(hostMode === 'settling' ? { resumable: true } : {}),
      },
    }),
  );
  let samples = 0;
  let live: import('@playwright/test').WebSocketRoute | null = null;
  let opened = 0;
  await page.routeWebSocket(/\/audio\/fake-host/, (ws) => {
    live = ws;
    opened++;
    // What this session has been given, and the words it has settled (one per whole 0.4 s window).
    let heardHere = Buffer.alloc(0);
    let settled: number[] = [];
    ws.onMessage((m) => {
      if (typeof m !== 'string') {
        samples += (m as Buffer).length / 2;
        if (hostMode === 'settling') {
          heardHere = Buffer.concat([heardHere, m as Buffer]);
          const whole = Math.floor(heardHere.length / 2 / WORD_SAMPLES);
          if (whole > settled.length) {
            settled = wordsOf(
              Buffer.concat([Buffer.alloc(44), heardHere.subarray(0, whole * WORD_SAMPLES * 2)]),
            );
            ws.send(
              JSON.stringify({
                type: 'audio.dictation_confirmed',
                sessionId: 'sess-1',
                samples: whole * WORD_SAMPLES,
                text: settled.map((w) => `w${w}`).join(' '),
              }),
            );
          }
        }
        return;
      }
      if (m.includes('audio.dictation_finish') && hostMode === 'settling') {
        ws.send(
          JSON.stringify({
            type: 'audio.transcript_final',
            sessionId: 'sess-1',
            text: settled.map((w) => `w${w}`).join(' '),
            addressed: true,
          }),
        );
      } else if (m.includes('audio.dictation_finish')) {
        if (hostMode === 'error')
          ws.send(
            JSON.stringify({
              type: 'audio.error',
              code: 'deepgram_unavailable',
              message: 'did not cover everything',
              sessionId: 'sess-1',
            }),
          );
        else
          ws.send(
            JSON.stringify({
              type: 'audio.transcript_final',
              sessionId: 'sess-1',
              text: 'w1 w2 w3',
              addressed: true,
            }),
          );
      }
    });
  });
  return {
    heard: () => samples / 16000,
    cut: () => void live?.close({ code: 1011, reason: 'bad link' }),
    sessions: () => opened,
    mode: hostMode,
  };
}

export async function open(stack: RealStack, page: Page, chatId = 'chat-dictation'): Promise<void> {
  await page.goto(`${stack.appUrl}/app/chats/${chatId}`);
  await expect(page.getByText(entryText(2))).toBeVisible({ timeout: 60_000 });
}

export const input = (page: Page) => page.getByTestId('composer-input');
export const mic = (page: Page) => page.getByTestId('voice-note-btn');

/** The word numbers in the composer, which must be one unbroken run: nothing missing, nothing twice. */
export function expectOneRun(text: string, minWords: number): number[] {
  const all = text
    .trim()
    .split(/\s+/)
    .map((w) => Number(w.slice(1)));
  // The browser's microphone starts and ends in silence (word 0): that is not a word.
  const nums = all.filter(
    (n, i) =>
      n !== 0 || (i > all.findIndex((x) => x !== 0) && i < all.findLastIndex((x) => x !== 0)),
  );
  expect(nums.length, text).toBeGreaterThanOrEqual(minWords);
  for (let i = 1; i < nums.length; i++)
    expect(nums[i], text).toBe(nums[i - 1]! >= CYCLE ? 1 : nums[i - 1]! + 1);
  return nums;
}
