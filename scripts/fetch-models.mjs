// Run through scripts/fetch-models.sh, which documents it.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINS, checkPinned, downloadPinned } from '../packages/auth/dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const models = process.env.PATCH_MODELS_DIR || join(root, 'models');

/** `[path under the models folder, pin]` for every file. */
const under = (dir, files) => Object.entries(files).map(([p, pin]) => [`${dir}/${p}`, pin]);
const wanted = [
  ...under('kokoro', PINS.kokoro),
  ...under('whisper/medium.en', PINS.whisper),
  ['vad/silero_vad.onnx', PINS.sileroVad],
  ['diarise/speaker.onnx', PINS.speaker],
];

const [mode] = process.argv.slice(2);
if (mode !== undefined && mode !== '--check' && mode !== '--force') {
  console.error(`unknown arg: ${mode} (expected --check | --force)`);
  process.exit(2);
}

let missing = 0;
for (const [name, pin] of wanted) {
  const file = join(models, name);
  if (mode === '--check') {
    console.log(`${existsSync(file) ? 'present' : 'MISSING'}  ${file}`);
    if (!existsSync(file)) missing += 1;
    continue;
  }
  if (mode !== '--force' && existsSync(file)) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    // A file already here is used only if it is the pinned one.
    checkPinned(pin, hash.digest('hex'));
    continue;
  }
  console.log(`==> fetching ${name}`);
  mkdirSync(dirname(file), { recursive: true });
  await downloadPinned(pin, file);
}
// Non-zero when anything is missing, so callers can gate on --check.
process.exit(missing === 0 ? 0 : 1);
