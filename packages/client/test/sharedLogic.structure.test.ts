// Logic that both surfaces need lives in this package once. The names that have an owner here are
// listed in scripts/lint/shared-logic-owners.json, which the patch/shared-logic-owner lint rule reads
// to refuse a copy in the web or phone app. A name no longer exported here would leave the rule
// guarding nothing.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as client from '../src/index.js';

const OWNED = Object.keys(
  (
    JSON.parse(
      readFileSync(resolve(process.cwd(), '../../scripts/lint/shared-logic-owners.json'), 'utf8'),
    ) as { owned: Record<string, string> }
  ).owned,
);

describe('shared logic has one owner', () => {
  it('every owned name is exported by @patch/client', () => {
    expect(OWNED.filter((n) => !(n in client))).toEqual([]);
  });
});
