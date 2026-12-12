// `patch hooks *` — webhook trigger introspection.
//
// `list`  → derive from `jobs list` + filter to webhook triggers.
// `tail`  → poll the most recent webhook lines for a job (or for all webhook
//           jobs if --id is not given).

import { Command } from 'commander';
import type { CommonOpts } from './_common.js';
import { emitJson, emitText, getTransport, parseLimit, run } from './_common.js';
import { jobWebhookRows, listJobs } from './jobsApi.js';
import { loadConfig } from '../config.js';

interface JobShape {
  id: string;
  name?: string;
  trigger?: { type: string; address?: string; group?: string };
}

/**
 * The live URL a webhook job's sender posts to: its address's. Several jobs on
 * one address share the URL, and each job's own conditions decide what it takes
 * (spec/08 § Addresses). A job on a group has no URL of its own: every address
 * in the group posts to it, so it is shown as `group <id>`. Null for a job with
 * no webhook trigger.
 */
function ingressUrl(serverUrl: string, job: JobShape): string | null {
  if (job.trigger?.type !== 'webhook') return null;
  if (job.trigger.address !== undefined) {
    return `${serverUrl.replace(/\/$/, '')}/api/webhooks/${job.trigger.address}`;
  }
  return job.trigger.group !== undefined ? `group ${job.trigger.group}` : null;
}

export function registerHooksCommands(program: Command): void {
  const hooks = program.command('hooks').description('Webhook trigger introspection');

  hooks
    .command('list')
    .description('List webhook URLs by job')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const serverUrl = loadConfig().serverUrl;
        const res = await listJobs(t);
        // Every webhook job has a discoverable POST URL, its address's; cron
        // jobs do not (spec/17 'List webhook URLs by trigger').
        const hooks = res.jobs.flatMap((j) => {
          const hookUrl = ingressUrl(serverUrl, j);
          return hookUrl === null ? [] : [{ ...j, hookUrl }];
        });
        if (opts.json) {
          emitJson({ hooks });
          return;
        }
        if (hooks.length === 0) {
          emitText('(no webhook jobs)');
          return;
        }
        for (const j of hooks) emitText(`${j.id}  ${j.hookUrl}`);
      });
    });

  hooks
    .command('tail')
    .description('Tail recent webhook deliveries')
    .option('--id <id>', 'Filter to a single job')
    .option('--limit <n>', 'rows per job', '20')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts & { id?: string; limit: string }) => {
      await run(opts, async () => {
        const limit = parseLimit(opts.limit);
        const t = getTransport(opts);
        const ids: string[] = [];
        if (opts.id) {
          ids.push(opts.id);
        } else {
          for (const j of (await listJobs(t)).jobs)
            if (j.trigger?.type === 'webhook') ids.push(j.id);
        }
        const out: Record<string, unknown[]> = {};
        for (const id of ids) {
          out[id] = (await jobWebhookRows(t, id, limit)).webhooks;
        }
        if (opts.json) emitJson(out);
        else
          for (const id of Object.keys(out)) {
            emitText(`# ${id}`);
            const list = out[id] ?? [];
            for (const r of list) emitText(JSON.stringify(r));
          }
      });
    });
}
