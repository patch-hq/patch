#!/usr/bin/env node
// Puts a built relay Worker live. Run by the `relay` job of release.yml, the only
// one given the Cloudflare token, so it uses no dependency: wrangler builds
// the bundle in a job without the token. What the Worker may reach is read from this
// commit's wrangler.json, never from the build.
//
//   node scripts/deploy-relay.mjs <bundle.js>
//
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID   a token that can deploy Workers

import { readFileSync } from 'node:fs';
import { isMain } from './lib/is-main.mjs';

const CONFIG = new URL('../packages/relay-worker/wrangler.json', import.meta.url);

/** Set once, by `wrangler deploy`, when the Worker was first made; an upload leaves them alone. */
const KEPT = ['$schema', 'name', 'main', 'workers_dev', 'routes'];

/** The upload's metadata, for a Worker whose last applied migration is `publishedTag`. */
export function metadataOf(config, publishedTag) {
  const { compatibility_date, durable_objects, ratelimits, migrations, observability, ...rest } =
    config;
  const unsent = Object.keys(rest).filter((key) => !KEPT.includes(key));
  if (unsent.length > 0) {
    throw new Error(`scripts/deploy-relay.mjs does not send wrangler.json's ${unsent.join(', ')}`);
  }
  const applied = migrations.findIndex(({ tag }) => tag === publishedTag);
  if (applied === -1) {
    throw new Error(`the live relay's migration, ${publishedTag}, is not in wrangler.json`);
  }
  const due = migrations.slice(applied + 1);
  return {
    main_module: 'index.js',
    compatibility_date,
    observability,
    bindings: [
      ...durable_objects.bindings.map((b) => ({ type: 'durable_object_namespace', ...b })),
      ...ratelimits.map((b) => ({ type: 'ratelimit', ...b })),
    ],
    ...(due.length > 0 && {
      migrations: {
        old_tag: publishedTag,
        new_tag: due.at(-1).tag,
        steps: due.map(({ tag: _tag, ...step }) => step),
      },
    }),
  };
}

async function cloudflare(path, init) {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
  if (!token || !account) {
    throw new Error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must both be set');
  }
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/workers/${path}`,
    { ...init, headers: { authorization: `Bearer ${token}` } },
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`Cloudflare answered ${res.status} to ${path}: ${text}`);
  return JSON.parse(text).result;
}

if (isMain(import.meta.url)) {
  const bundle = readFileSync(process.argv[2]);
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const live = await cloudflare(`services/${config.name}`);
  const metadata = metadataOf(config, live.default_environment.script.migration_tag);
  const body = new FormData();
  body.set('metadata', JSON.stringify(metadata));
  body.set(
    metadata.main_module,
    new File([bundle], metadata.main_module, { type: 'application/javascript+module' }),
  );
  await cloudflare(`scripts/${config.name}`, { method: 'PUT', body });
  console.log(`deployed ${config.name} (${bundle.length} bytes)`);
}
