// Golden prompts: what Patch writes for a model, captured from the code that builds it today.
// The files live in packages/wire/test/golden/prompts (see the README there). This test fails when
// the code's output and the files differ; `PROMPT_GOLDEN=update pnpm exec vitest run
// test/prompt-goldens.test.ts` rewrites them, which is a wording change and needs Tom's yes.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildPromptGoldens } from './prompt-goldens/cases.js';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../wire/test/golden/prompts');
const MANIFEST = join(GOLDEN_DIR, '..', 'manifest.json');
const update = process.env['PROMPT_GOLDEN'] === 'update';

describe('golden prompts', () => {
  const rendered = buildPromptGoldens();

  if (update) {
    it('rewrites the golden files', () => {
      rmSync(GOLDEN_DIR, { recursive: true, force: true });
      mkdirSync(GOLDEN_DIR, { recursive: true });
      const manifest: Record<string, string> = {};
      for (const [key, text] of Object.entries(rendered).sort(([a], [b]) => a.localeCompare(b))) {
        writeFileSync(join(GOLDEN_DIR, `${key}.txt`), text);
        manifest[key] = createHash('sha256').update(text).digest('hex');
      }
      writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
    });
    return;
  }

  it('has no empty prompt except the one that is empty by design', () => {
    const empty = Object.entries(rendered)
      .filter(([, text]) => text === '')
      .map(([key]) => key);
    expect(empty).toEqual(['agent.append.acp']);
  });

  it('has a golden file for every prompt and a prompt for every file', () => {
    const files = readdirSync(GOLDEN_DIR)
      .filter((f) => f.endsWith('.txt'))
      .map((f) => f.slice(0, -'.txt'.length))
      .sort();
    expect(Object.keys(rendered).sort()).toEqual(files);
  });

  for (const [key, text] of Object.entries(rendered)) {
    it(key, () => {
      expect(text).toBe(readFileSync(join(GOLDEN_DIR, `${key}.txt`), 'utf8'));
    });
  }
});
