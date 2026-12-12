// Golden text for prompts the server itself writes (the host's goldens live in
// packages/wire/test/golden and are checked by the host). Captured from the code as it was before
// the catalogue took the wording; a part that moves a prompt asserts its output equals the file.
// `PROMPT_GOLDEN=update` rewrites a file, which is a wording change and needs Tom's agreement.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'prompts');

/** The golden text for `key`; throws when there is none, so a typo cannot pass as "no prompt". */
export function serverGolden(key: string, actual?: string): string {
  const file = join(DIR, `${key}.txt`);
  if (process.env['PROMPT_GOLDEN'] === 'update' && actual !== undefined) {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(file, actual);
  }
  return readFileSync(file, 'utf8');
}
