#!/usr/bin/env node
// Render the call sounds (spec/07 § Call sounds) to WAV files for the phone, and
// the notification sounds (spec/09 § Notification sounds) for the phone and the
// desktop shell.
//
// The web app synthesises them in the page from src/lib/callSoundSynth.ts. The
// phone plays files, so this renders that same module in Chromium's
// OfflineAudioContext — the same engine the web app plays them with — and
// writes one 16-bit mono WAV per sound into apps/mobile/assets/sounds. A
// looping sound is one cycle long, so the phone loops it seamlessly.
//
//   node packages/web/scripts/render-call-sounds.mjs
//
// A notification sound is rendered from src/lib/notificationSoundSynth.ts the
// same way, once into apps/mobile/assets/sounds (patch_<name>.wav, played by the
// Android channels) and once into packages/desktop/build/sounds (<name>.wav,
// played by the shell's main process). The timer rings TIMER_FILE_RINGS times
// in its file: Android plays a channel's sound once, and the desktop raises a
// ringing timer again every ten seconds, so the alarm sounds the whole time.
//
// Run it after changing either module; the files are committed.

import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const synth = join(here, '../src/lib/callSoundSynth.ts');
const notificationSynth = join(here, '../src/lib/notificationSoundSynth.ts');
const out = join(here, '../../../apps/mobile/assets/sounds');
const desktopOut = join(here, '../../desktop/build/sounds');
const SAMPLE_RATE = 22050;
const NOTIFICATION_SAMPLE_RATE = 44100;
const TIMER_FILE_RINGS = 6;

const bundle = async (entry, globalName) =>
  (
    await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: 'iife',
      globalName,
      target: 'es2020',
    })
  ).outputFiles[0].text;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><title>render</title>');
  await page.addScriptTag({ content: await bundle(synth, 'callSoundSynth') });
  await page.addScriptTag({ content: await bundle(notificationSynth, 'notificationSoundSynth') });
  const rendered = await page.evaluate(async (rate) => {
    const { CALL_SOUND_NAMES, renderCallSound } = window.callSoundSynth;
    const result = {};
    for (const name of CALL_SOUND_NAMES) {
      const buf = await renderCallSound(name, rate);
      result[name] = Array.from(buf.getChannelData(0));
    }
    return result;
  }, SAMPLE_RATE);
  for (const [name, samples] of Object.entries(rendered)) {
    const file = join(out, `call_${name.replace(/-/g, '_')}.wav`);
    writeFileSync(file, wav(samples, SAMPLE_RATE));
    console.log(`${file}  ${(samples.length / SAMPLE_RATE).toFixed(2)}s`);
  }
  const notifications = await page.evaluate(
    async ({ rate, timerRings }) => {
      const { NOTIFICATION_SOUND_NAMES, renderNotificationSound } = window.notificationSoundSynth;
      const result = {};
      for (const name of NOTIFICATION_SOUND_NAMES) {
        const buf = await renderNotificationSound(name, rate, name === 'timer' ? timerRings : 1);
        result[name] = Array.from(buf.getChannelData(0));
      }
      return result;
    },
    { rate: NOTIFICATION_SAMPLE_RATE, timerRings: TIMER_FILE_RINGS },
  );
  mkdirSync(desktopOut, { recursive: true });
  for (const [name, samples] of Object.entries(notifications)) {
    const file = wav(samples, NOTIFICATION_SAMPLE_RATE);
    writeFileSync(join(out, `patch_${name}.wav`), file);
    writeFileSync(join(desktopOut, `${name}.wav`), file);
    const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    console.log(
      `patch_${name}.wav / ${name}.wav  ${(samples.length / NOTIFICATION_SAMPLE_RATE).toFixed(2)}s  peak ${peak.toFixed(2)}`,
    );
  }
} finally {
  await browser.close();
}

function wav(samples, rate) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => {
    const clamped = Math.max(-1, Math.min(1, v));
    data.writeInt16LE(Math.round(clamped * 32767), i * 2);
  });
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
