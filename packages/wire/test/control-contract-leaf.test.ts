// The host's mcp child and the CLI import the contract, so it must stay a leaf.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(import.meta.dirname, '../src/control');
const ALLOWED = (spec: string) => spec === 'zod' || /^\.\.?\/[\w-]+\.js$/.test(spec);

describe('control contract', () => {
  it('imports only zod, its own files and the wire schemas beside them', () => {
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
