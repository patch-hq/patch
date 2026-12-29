// Run: node --test scripts/deploy-relay.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { metadataOf } from './deploy-relay.mjs';

const config = JSON.parse(
  readFileSync(new URL('../packages/relay-worker/wrangler.json', import.meta.url), 'utf8'),
);

test('the relay is uploaded with every binding wrangler.json gives it', () => {
  const metadata = metadataOf(config, config.migrations.at(-1).tag);
  assert.deepEqual(
    metadata.bindings.map((b) => `${b.type} ${b.name}`),
    [
      'durable_object_namespace CHANNEL',
      'durable_object_namespace SLOTS',
      'ratelimit CONNECTS',
      'ratelimit LOOKUPS',
      'ratelimit CLAIMS',
    ],
  );
  assert.equal('migrations' in metadata, false);
});

test('only the migrations the live relay has not had are sent', () => {
  assert.deepEqual(metadataOf(config, 'v1').migrations, {
    old_tag: 'v1',
    new_tag: 'v2',
    steps: [{ new_sqlite_classes: ['PairSlots'] }],
  });
  assert.throws(() => metadataOf(config, 'v0'), /migration, v0, is not in wrangler\.json/);
});

test('a setting the upload would drop stops the deploy', () => {
  assert.throws(() => metadataOf({ ...config, vars: { A: '1' } }, 'v2'), /does not send .* vars/);
});
