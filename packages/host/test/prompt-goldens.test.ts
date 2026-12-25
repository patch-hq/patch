// Golden prompts: what Patch writes for a model, captured from the code that builds it today.
// The files live in packages/wire/test/golden/prompts (see the README there). This test fails when
// the code's output and the manifest of their hashes differ; `PROMPT_GOLDEN=update pnpm exec vitest run
// test/prompt-goldens.test.ts` rewrites them, which is a wording change and needs Tom's yes.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
  const recorded = (): Record<string, string> =>
    JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, string>;

  it('renders every prompt the manifest records and no other', () => {
    expect(Object.keys(rendered).sort()).toEqual(Object.keys(recorded()).sort());
  });

  it('renders each prompt to the text the manifest has the hash of', () => {
    const manifest = recorded();
    const changed = Object.entries(rendered)
      .filter(([key, text]) => sha(text) !== manifest[key])
      .map(([key]) => key);
    expect(changed).toEqual([]);
  });
});
