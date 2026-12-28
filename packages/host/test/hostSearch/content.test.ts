import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { HostSearchMatch } from '@patch/wire';
import { searchContent } from '../../src/hostSearch/content.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'content-'));
  writeFileSync(join(dir, 'a.txt'), 'needle\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = async (timeoutMs?: number) => {
  const found: HostSearchMatch[] = [];
  const unit = { dir, rel: '', repo: false, excludes: [] };
  const plan = [Promise.resolve({ units: [unit], capped: false })];
  const cut = await searchContent(
    plan,
    'needle',
    false,
    (b) => void found.push(...b),
    new AbortController().signal,
    undefined,
    timeoutMs,
  );
  return { found: found.length, cut };
};

it('says it was cut short when time runs out, and not when it finishes', async () => {
  expect(await run()).toEqual({ found: 1, cut: false });
  expect((await run(0)).cut).toBe(true);
});
