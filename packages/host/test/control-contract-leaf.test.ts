// mcp.ts runs as its own child process and imports the contract, so the contract must stay a leaf.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(import.meta.dirname, '../src/control/contract');
const ALLOWED = (spec: string) =>
  spec === 'zod' || spec === '@patch/wire' || /^\.\/[\w-]+\.js$/.test(spec);

describe('control contract', () => {
  it('imports only zod, @patch/wire and its own files', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(DIR)) {
      const source = readFileSync(join(DIR, file), 'utf8');
      for (const [, spec] of source.matchAll(/\bfrom\s+'([^']+)'/g)) {
        if (!ALLOWED(spec!)) offenders.push(`${file}: ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
