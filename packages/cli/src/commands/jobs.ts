// `patch jobs *` — primitives over the host's jobs resource.
//
import { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { assertValidCron, assertValidTimeZone } from '@patch/wire';
import {
  JobGateTestResult,
  WEBHOOK_PRESETS,
  webhookPreset,
  type JobGateTestBody,
} from '@patch/wire/jobs';
import type { CommonOpts } from './_common.js';
import {
  hostDescribe,
  jobCreate,
  jobDelete,
  jobDisable,
  jobEnable,
  jobGateTest,
  jobPatch,
  jobRun,
  jobRuns,
  type RouteInput,
} from '@patch/wire/control';
import { emitJson, emitText, fail, getTransport, parseLimit, run } from './_common.js';
import { jobWebhookRows, listJobs } from './jobsApi.js';
import { RestError } from '../transport/rest.js';

/** A job file is sent as it is: the host (or server) validates it and a bad one is that service's 400. */
type JobBody = RouteInput<typeof jobCreate>['body'];
type JobPatch = RouteInput<typeof jobPatch>['body'];

function readJsonFile(path: string): unknown {
  const raw = readFileSync(path, 'utf8');
  return JSON.parse(raw) as unknown;
}

const JOB_FILE_HELP = `
File shape: { name, trigger, action, enabled?, filter?, gate?, concurrency? }

trigger (one of):
  {type:"cron", expression:"<5-field cron>", timezone:"<IANA zone>"}
      Write the expression in the user's own wall-clock time and name their zone
      (e.g. Europe/London); it tracks DST. Omit timezone only to mean UTC.
  {type:"recurrence", rrule:"FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYHOUR=9;BYMINUTE=0", timezone:"<IANA zone>"}
      For nth-weekday / date-range patterns cron cannot express. Bare RRULE
      value (no RRULE: label, no DTSTART); timezone is required.
  {type:"webhook", address}
      Listens on an address (its URL is /api/webhooks/<address>); several jobs can
      share one, each narrowing what it takes with its own filter.
  {type:"webhook", addressName?, check, secret?, handshake?, preset?}
      Creates a new address for the job. check: {type:"none"} |
      {type:"token", from:{in,name}, prefix?} |
      {type:"signature", header, hash, encoding, prefix?, content?, timestamp?, ...};
      secret is required for every check but none. 'patch jobs create --webhook
      --preset <id>' fills the check in for a known sender.
  {type:"follows", jobId, on?:"success"|"any"}   after another job's run settles.

action (one of; all but script need a prompt, a skill, or both):
  {type:"spawn", hostId, folder, prompt?, skill?, model?, permissionMode?, startHidden?, notifyOnComplete?, includePayload?, goal?}
  {type:"continue", hostId, folder, prompt?, skill?, key?, model?, permissionMode?, startHidden?, notifyOnComplete?, includePayload?, goal?}
      Messages ONE durable chat, created on the first fire; key is a mustache
      template ("{{payload.event_data.id}}") giving each subject its own chat.
  {type:"message", chatId, prompt?, skill?, includePayload?}
  {type:"script", hostId, folder, command, timeoutMs?}   no chat, no agent turn.

gate (optional, on any trigger): {hostId, folder, command, timeoutMs?}
  A shell command run before each fire, on that host in that folder. Its exit decides:
    exit 0                        run: the action starts, and the command's stdout is
                                  available to the prompt as {{gate.stdout}}
    exit 1 with a reason printed  skip: no action; the printed reason is recorded on the run
    anything else                 broken: no action, the run says the check broke
  (exit 1 with nothing printed, a timeout and a host that is offline are all broken).
  Example: "gate": {"hostId":"<hostId>","folder":"/srv/app","command":"./changes.sh || { echo 'nothing new'; exit 1; }"}
  update replaces the whole gate, so re-send every field; "gate": null removes it.
  Try one without firing the job: patch jobs test-gate <id | file.json>.

filter: JSONata evaluated against the trigger payload; a fire proceeds only if truthy.
update replaces the trigger wholesale: re-send timezone with expression.
hostId comes from \`patch chats list\`.

Scheduled or recurring work belongs here, not in cron, launchd or systemd timers.
One-liner for a scheduled command on this machine, from the folder it should run in:
  patch jobs create --name "Nightly sync" --cron "0 3 * * *" --script "./sync.sh"
`;

/** The account's time zone, which a cron job is read in unless it names another. */
async function accountTimeZone(opts: CommonOpts): Promise<string> {
  const state = await getTransport({ ...opts, remote: true }).get<{
    settings: { timezone: string };
  }>('/api/settings/shared');
  if (state.settings.timezone === '') {
    throw new Error(
      'the account time zone is not set: run `patch settings set timezone <zone>`, or pass --timezone or --utc',
    );
  }
  return state.settings.timezone;
}

/** Exit codes of `patch jobs test-gate`; 1 stays what it is everywhere else: the command itself failed. */
const GATE_EXIT = { run: 0, skip: 10, broken: 20 } as const;

const TEST_GATE_HELP = `
Runs the check once, on its host, the way a real fire would: no run is recorded,
no action starts, and it does not count toward the job's fire limit.

<id|file> is a saved job (its gate is tested) or a JSON file holding either a
job ({..., gate:{...}}) or a bare gate ({hostId, folder, command, timeoutMs?}).

Exit codes (for scripts):
  0   run     the check passed: a real fire would start the action
  10  skip    the check said not now, and why: a real fire would be skipped
  20  broken  the check failed to answer (bad exit code, no reason, timeout, host offline)
  1   the command itself failed: unreadable file, no such job, no gate, server error,
      or a server too old to test checks

--json prints one document: {result, reason?, exitCode, stdout}. Exit codes are the same.
`;

/** One job by id. The host socket has no route for one, so there it is found in the list. */
async function oneJob(opts: CommonOpts, id: string): Promise<{ gate?: unknown }> {
  const t = getTransport(opts);
  if (t.kind !== 'uds') return t.get(`/api/jobs/${id}`);
  const job = (await listJobs(t)).jobs.find((j) => j.id === id);
  if (!job) throw new Error(`job not found: ${id}`);
  return job;
}

/** The gate to test: from a job file, a bare gate file, or a saved job by id. */
async function gateToTest(arg: string, opts: CommonOpts): Promise<unknown> {
  if (existsSync(arg)) {
    const doc = readJsonFile(arg);
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Error(`${arg}: expected a JSON object (a job or a gate)`);
    }
    const o = doc as Record<string, unknown>;
    if ('gate' in o) {
      if (o['gate'] === null || o['gate'] === undefined)
        throw new Error(`${arg}: the job has no gate`);
      return o['gate'];
    }
    return o;
  }
  if (arg.endsWith('.json') || arg.includes('/')) throw new Error(`${arg}: no such file`);
  const job = await oneJob(opts, arg);
  if (job.gate === null || job.gate === undefined) throw new Error(`job ${arg} has no gate`);
  return job.gate;
}

export function registerJobsCommands(program: Command): void {
  const jobs = program.command('jobs').description('Job CRUD');

  jobs
    .command('list')
    .description('List all jobs')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const res = await listJobs(t);
        if (opts.json) {
          emitJson(res);
          return;
        }
        if (res.jobs.length === 0) {
          emitText('(no jobs)');
          return;
        }
        for (const j of res.jobs) {
          const state = j.enabled === false ? 'disabled' : 'enabled';
          emitText(
            `${j.id}  ${j.name ?? '(unnamed)'}  [${state}]  trigger=${j.trigger?.type ?? '?'}`,
          );
        }
      });
    });

  jobs
    .command('get <id>')
    .description('Show a single job')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        if (t.kind === 'uds') {
          // No GET-by-id over UDS today — list and filter (still a primitive).
          const job = (await listJobs(t)).jobs.find((j) => j.id === id);
          if (!job) throw new Error(`job not found: ${id}`);
          if (opts.json) emitJson(job);
          else emitText(JSON.stringify(job, null, 2));
        } else {
          const job = await t.get<unknown>(`/api/jobs/${id}`);
          if (opts.json) emitJson(job);
          else emitText(JSON.stringify(job, null, 2));
        }
      });
    });

  jobs
    .command('create [file]')
    .description('Create a job from a JSON file, OR via flags')
    .addHelpText('after', JOB_FILE_HELP)
    .option(
      '--cron <expr>',
      'Cron expression (flag-mode shortcut). Evaluated in --timezone (default $TZ) unless --utc.',
    )
    .option(
      '--timezone <iana>',
      'IANA zone the cron expression is evaluated in (default: $TZ). Stored on the trigger, so DST is tracked.',
    )
    .option('--utc', 'Evaluate --cron in UTC (store no timezone on the trigger)')
    .option('--action <type>', "Action type when using flag-mode ('spawn', 'message' or 'script')")
    .option('--folder <path>', 'Spawn folder when --action spawn (or --action script)')
    .option('--chat-id <id>', 'Target chat when --action message')
    .option('--command <cmd>', 'Shell command to run when --action script')
    .option(
      '--host-id <id>',
      'Host the command runs on when --action script (default: this machine)',
    )
    .option(
      '--script <cmd>',
      'Shortcut for --action script --command <cmd>: run a shell command on a schedule, no chat. ' +
        'Folder defaults to the current directory and host to this machine. e.g. --script "./sync.sh" --cron "0 3 * * *"',
    )
    .option('--timeout-ms <ms>', 'Kill a --action script command after this long (default 60000)')
    .option('--prompt <prompt>', 'First-turn prompt (exactly one of --prompt | --skill required)')
    .option('--skill <name>', 'First-turn skill (exactly one of --prompt | --skill required)')
    .option('--name <name>', 'Job name (flag-mode)')
    .option('--filter <jsonata>', 'Optional jsonata filter expression')
    .option('--webhook', 'Flag-mode shortcut: build a webhook-trigger job (instead of --cron)')
    .option(
      '--preset <id>',
      `Webhook sender: ${WEBHOOK_PRESETS.map((p) => p.id).join(', ')} (default: no check)`,
    )
    .option('--secret <secret>', 'Webhook shared secret (required for any --preset)')
    .option(
      '--address <id>',
      'Webhook: listen on this existing address (see `patch hooks list`) instead of making a new one',
    )
    .option('--address-name <name>', 'Webhook: name for the new address (default: the job name)')
    .option('--json', 'JSON output')
    .action(
      async (
        file: string | undefined,
        opts: CommonOpts & {
          cron?: string;
          timezone?: string;
          utc?: boolean;
          action?: string;
          folder?: string;
          chatId?: string;
          command?: string;
          hostId?: string;
          script?: string;
          timeoutMs?: string;
          prompt?: string;
          skill?: string;
          name?: string;
          filter?: string;
          webhook?: boolean;
          preset?: string;
          secret?: string;
          address?: string;
          addressName?: string;
        },
        cmd: Command,
      ) => {
        await run(opts, async () => {
          let body: unknown;
          // Commander's parent program also defines `--folder` (for the
          // TUI default action), so it can shadow our subcommand option.
          // Fall back to the root opts when present.
          const rootOpts = cmd.parent?.parent?.opts() as { folder?: string } | undefined;
          let folder = opts.folder ?? rootOpts?.folder;
          if (opts.script !== undefined) {
            // --script is the one-liner for a scheduled command: it stands in for
            // --action script --command, and defaults folder to the cwd and the
            // host to this machine. Mixing it with the long form is ambiguous.
            if (file !== undefined) throw new Error('--script cannot be combined with a job file');
            if (opts.script.length === 0) throw new Error('--script must not be empty');
            if (
              opts.command !== undefined ||
              (opts.action !== undefined && opts.action !== 'script')
            ) {
              throw new Error('--script replaces --action/--command; do not pass them with it');
            }
            if (opts.cron === undefined && !opts.webhook) {
              throw new Error('--script needs a trigger: pass --cron <expr> (or --webhook)');
            }
            opts.action = 'script';
            opts.command = opts.script;
            folder = folder ?? process.cwd();
            if (opts.hostId === undefined) {
              const t = getTransport(opts);
              if (t.kind !== 'uds') {
                throw new Error(
                  '--script cannot tell which machine this is without the local host; pass --host-id <hostId>',
                );
              }
              const me = await t.call(hostDescribe, {});
              if (!me.hostId)
                throw new Error('local host reported no hostId; pass --host-id <hostId>');
              opts.hostId = me.hostId;
            }
          }
          if (file !== undefined) {
            body = readJsonFile(file);
          } else if (opts.action !== undefined && (opts.cron !== undefined || opts.webhook)) {
            // Flag-mode: an --action plus EITHER --cron (cron trigger) OR
            // --webhook (webhook trigger). Webhook authoring no longer requires
            // a JSON file (H1-d7), so the advertised --filter flag is reachable
            // for webhook jobs too. Exactly one trigger source is allowed.
            if (opts.cron !== undefined && opts.webhook) {
              throw new Error('jobs create: pass either --cron OR --webhook, not both');
            }
            const action: Record<string, unknown> = { type: opts.action };
            // A `script` action runs a command instead of delivering a first
            // turn (spec/08 § Action), so it is the one action type that takes
            // neither --prompt nor --skill — and it is checked before the
            // first-turn rules below rather than being exempted inside them.
            if (opts.action === 'script') {
              if (!opts.command) throw new Error('--command is required when --action script');
              if (!folder) throw new Error('--folder is required when --action script');
              if (!opts.hostId) throw new Error('--host-id is required when --action script');
              if (opts.prompt !== undefined || opts.skill !== undefined) {
                throw new Error('--action script takes --command, not --prompt / --skill');
              }
              action['command'] = opts.command;
              action['folder'] = folder;
              action['hostId'] = opts.hostId;
              if (opts.timeoutMs !== undefined) {
                const ms = Number(opts.timeoutMs);
                if (!Number.isInteger(ms)) throw new Error('--timeout-ms must be a whole number');
                action['timeoutMs'] = ms;
              }
            }
            // spec/08 §Actions: every action carries EXACTLY ONE first-turn —
            // a skill OR a prompt (all four where×what combinations are valid).
            // Validate client-side with an actionable, field-naming message so
            // the user never sees the server's opaque {"error":"invalid_input"}.
            const hasPrompt = opts.prompt !== undefined && opts.prompt.length > 0;
            const hasSkill = opts.skill !== undefined && opts.skill.length > 0;
            if (opts.action !== 'script' && hasPrompt && hasSkill) {
              throw new Error(
                `--action ${opts.action} accepts exactly one of --prompt or --skill, not both`,
              );
            }
            if (opts.action !== 'script' && !hasPrompt && !hasSkill) {
              throw new Error(
                `--action ${opts.action} requires a first-turn: pass --prompt <text> or --skill <name>`,
              );
            }
            if (opts.action === 'script') {
              // Already built above.
            } else if (opts.action === 'spawn') {
              if (!folder) throw new Error('--folder is required when --action spawn');
              action['folder'] = folder;
            } else if (opts.action === 'message') {
              if (!opts.chatId) throw new Error('--chat-id is required when --action message');
              action['chatId'] = opts.chatId;
            } else {
              throw new Error(
                `unknown --action '${opts.action}' (expected 'spawn', 'message' or 'script')`,
              );
            }
            if (hasPrompt) action['prompt'] = opts.prompt;
            if (hasSkill) action['skill'] = opts.skill;

            let trigger: Record<string, unknown>;
            if (opts.webhook) {
              if (opts.address !== undefined) {
                if (opts.preset !== undefined || opts.secret !== undefined || opts.addressName) {
                  throw new Error(
                    '--address joins an existing address: its sender, secret and name are not set here',
                  );
                }
                trigger = { type: 'webhook', address: opts.address };
              } else {
                // A new address. No preset means no check; a preset needs a --secret.
                const preset = opts.preset === undefined ? undefined : webhookPreset(opts.preset);
                if (opts.preset !== undefined && !preset) {
                  throw new Error(
                    `invalid --preset '${opts.preset}' (expected one of: ${WEBHOOK_PRESETS.map((p) => p.id).join(', ')})`,
                  );
                }
                if (
                  preset &&
                  preset.secret !== 'handshake' &&
                  (opts.secret === undefined || opts.secret.length === 0)
                ) {
                  throw new Error(`--secret is required with --preset ${preset.id}`);
                }
                trigger = {
                  type: 'webhook',
                  check: preset?.check ?? { type: 'none' },
                  ...(opts.addressName ? { addressName: opts.addressName } : {}),
                  ...(preset ? { preset: preset.id } : {}),
                  ...(preset?.handshake ? { handshake: preset.handshake } : {}),
                };
                if (opts.secret !== undefined && opts.secret.length > 0) {
                  trigger['secret'] = opts.secret;
                }
              }
            } else {
              // Cron trigger. NO FALLBACK (H1-d5): validate the cron expression
              // CLIENT-SIDE — regardless of $TZ — so a malformed cron is named
              // as the problem here, never forwarded to the server for an opaque
              // {"error":"invalid body"}.
              //
              // The expression is stored EXACTLY as typed and the zone travels
              // with it on the trigger (spec/08 § Cron). This CLI used to
              // rewrite a local expression into UTC here, which baked in
              // whichever offset happened to be current on the day the job was
              // created — a 9am job made in GMT then fired at 10am all summer.
              // --utc stores no zone at all (evaluated in UTC, the pre-timezone
              // behaviour); --timezone overrides the account's zone.
              const cronExpr = opts.cron!;
              assertValidCron(cronExpr);
              trigger = { type: 'cron', expression: cronExpr };
              if (!opts.utc) {
                // The zone is the one the account tells its times in
                // (`patch settings set timezone`), unless --timezone names another.
                const tz = opts.timezone ?? (await accountTimeZone(opts));
                if (tz.length === 0) throw new Error('--timezone was given but empty');
                assertValidTimeZone(tz);
                trigger['timezone'] = tz;
              } else if (opts.timezone !== undefined) {
                throw new Error('--utc and --timezone are mutually exclusive');
              }
            }
            body = {
              name: opts.name ?? `job-${Date.now()}`,
              enabled: true,
              trigger,
              filter: opts.filter ?? null,
              action,
            };
          } else {
            throw new Error(
              'jobs create: provide either a file path or --action + (--cron|--webhook) + ' +
                '(--folder|--chat-id) + (--prompt|--skill)',
            );
          }
          const t = getTransport(opts);
          const res =
            t.kind === 'uds'
              ? await t.call(jobCreate, { body: body as JobBody })
              : await t.post<unknown>('/api/jobs', body);
          if (opts.json) emitJson(res);
          else emitText(JSON.stringify(res, null, 2));
        });
      },
    );

  jobs
    .command('update <id> <file>')
    .description('Update a job from a JSON file (PATCH)')
    .addHelpText('after', JOB_FILE_HELP)
    .option('--json', 'JSON output')
    .action(async (id: string, file: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const body = readJsonFile(file);
        const t = getTransport(opts);
        const res =
          t.kind === 'uds'
            ? await t.call(jobPatch, { params: { id }, body: body as JobPatch })
            : await t.patch<unknown>(`/api/jobs/${id}`, body);
        if (opts.json) emitJson(res);
        else emitText(JSON.stringify(res, null, 2));
      });
    });

  jobs
    .command('delete <id>')
    .description('Delete a job')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const res =
          t.kind === 'uds'
            ? await t.call(jobDelete, { params: { id } })
            : await t.delete<{ ok: true }>(`/api/jobs/${id}`);
        if (opts.json) emitJson(res);
        else emitText('deleted');
      });
    });

  jobs
    .command('enable <id>')
    .description('Enable a job')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const res =
          t.kind === 'uds'
            ? await t.call(jobEnable, { params: { id } })
            : await t.post<unknown>(`/api/jobs/${id}/enable`);
        if (opts.json) emitJson(res);
        else emitText('enabled');
      });
    });

  jobs
    .command('disable <id>')
    .description('Disable a job')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const res =
          t.kind === 'uds'
            ? await t.call(jobDisable, { params: { id } })
            : await t.post<unknown>(`/api/jobs/${id}/disable`);
        if (opts.json) emitJson(res);
        else emitText('disabled');
      });
    });

  jobs
    .command('run <id>')
    .description("Fire a job's action once, now, without waiting for its trigger")
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const res =
          t.kind === 'uds'
            ? await t.call(jobRun, { params: { id } })
            : await t.post<{ status?: string; fireId?: string }>(`/api/jobs/${id}/run`, {});
        if (opts.json) emitJson(res);
        else emitText(`${res.status ?? 'sent'}${res.fireId ? `  fire ${res.fireId}` : ''}`);
      });
    });

  jobs
    .command('test-gate <id|file>')
    .description("Run a job's check once and say what it decided")
    .addHelpText('after', TEST_GATE_HELP)
    .option('--json', 'JSON output')
    .action(async (arg: string, opts: CommonOpts) => {
      let res: JobGateTestResult;
      try {
        const gate = await gateToTest(arg, opts);
        try {
          const body = { gate } as JobGateTestBody;
          const t = getTransport(opts);
          res = JobGateTestResult.parse(
            t.kind === 'uds'
              ? await t.call(jobGateTest, { body })
              : await t.post<unknown>('/api/jobs/gate-test', body),
          );
        } catch (err) {
          // An older server has no such route: say so, not a bare 404.
          if (err instanceof RestError && (err.status === 404 || err.status === 405)) {
            throw new Error(
              'this server cannot test checks (POST /api/jobs/gate-test is missing): update the server',
              { cause: err },
            );
          }
          throw err;
        }
      } catch (err) {
        fail(opts, err);
      }
      const code = GATE_EXIT[res.result];
      if (code === undefined) {
        fail(opts, new Error(`server answered an unknown result: ${String(res.result)}`));
      }
      if (opts.json) {
        emitJson(res);
      } else {
        emitText(res.reason ? `${res.result}: ${res.reason}` : res.result);
        if (res.stdout.length > 0) emitText(res.stdout.replace(/\n$/, ''));
      }
      process.exitCode = code;
    });

  jobs
    .command('runs <id>')
    .description('List run history (jsonl tail)')
    .option('--limit <n>', 'limit rows', '50')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts & { limit: string }) => {
      await run(opts, async () => {
        const limit = parseLimit(opts.limit);
        const t = getTransport(opts);
        const res =
          t.kind === 'uds'
            ? await t.call(jobRuns, { params: { id }, query: { limit } })
            : await t.get<{ runs: unknown[] }>(`/api/jobs/${id}/runs?limit=${limit}`);
        if (opts.json) emitJson(res);
        else for (const r of res.runs) emitText(JSON.stringify(r));
      });
    });

  jobs
    .command('hooks <id>')
    .description('List webhook history (jsonl tail)')
    .option('--limit <n>', 'limit rows', '50')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts & { limit: string }) => {
      await run(opts, async () => {
        const limit = parseLimit(opts.limit);
        const t = getTransport(opts);
        const res = await jobWebhookRows(t, id, limit);
        if (opts.json) emitJson(res);
        else for (const r of res.webhooks) emitText(JSON.stringify(r));
      });
    });
}
