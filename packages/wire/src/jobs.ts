// Canonical Job + JobsInterface types.
//
// Per group 10 BLOCKER B.8: server (canonical owner of /data/jobs/*.json)
// and host (cross-chat tools relay) share these schemas. The host's
// `RemoteJobsStore` implements JobsInterface by sending `patch.jobs.request`
// events upstream over the host-link and awaiting the matching
// `patch.jobs.response` (see `./events.ts`).

import { z } from 'zod';
import { isValidTimeZone } from './cron-tz.js';
import { PermissionMode } from './events.js';
import { GoalSetInput } from './goals.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from './job-autonomy-prompt.js';
import type { Use } from './access/requests/index.js';
import { armsHandshake, WebhookCheck, WebhookHandshake } from './webhook.js';
import { zoneFormatter } from './zoneFormatter.js';

export * from './webhook.js';

/**
 * `j_` and 26 Crockford base32 characters. The server names a job's files by its
 * id, so nothing else is ever one, and it carries no `-` (see `ensureChatId`).
 */
export const JOB_ID_REGEX = /^j_[0-9A-HJKMNP-TV-Z]{26}$/;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The job id a device gives a job it creates, from a UUID the device made. */
export function jobIdFromUuid(uuid: string): string {
  let rest = BigInt(`0x${uuid.replaceAll('-', '')}`);
  let id = '';
  for (let i = 0; i < 26; i++) {
    id = CROCKFORD.charAt(Number(rest & 31n)) + id;
    rest >>= 5n;
  }
  return `j_${id}`;
}

/**
 * An IANA zone name (`Europe/London`, `UTC`, …). Validated against the
 * runtime's own ICU database, so a typo is refused at write time on every
 * surface rather than silently demoted to UTC (NO FALLBACK).
 */
export const IanaTimeZone = z
  .string()
  .min(1)
  .refine(isValidTimeZone, (tz) => ({ message: `invalid IANA timezone: "${tz}"` }));

export const CronTrigger = z
  .object({
    type: z.literal('cron'),
    /** Standard 5-field cron, evaluated in `timezone`. */
    expression: z.string().min(1),
    /**
     * IANA zone the expression is evaluated in (spec/08 § Cron). The
     * expression is stored EXACTLY as authored and node-cron is handed the
     * zone, so DST is handled for us: `0 9 * * *` in `Europe/London` is 09:00
     * local in both GMT and BST.
     *
     * OPTIONAL, and omitted means UTC — three reasons it can never become
     * required:
     *   1. Every job stored before this field existed has a UTC expression.
     *      Absent === UTC keeps them firing at exactly the same instant.
     *   2. `CronTrigger` is `.strict()` and travels the host-link. A host
     *      OTAs its host on a different cadence to the server, so a host
     *      on an older `@patch/wire` has a `CronTrigger` with no `timezone`
     *      key at all — posting one to that host's `/internal/jobs` is a
     *      loud 400 `invalid_input` from its own bundled schema. An agent on
     *      such a host must still be able to create a cron job.
     *   3. `patch.jobs.response.result` is `z.unknown()`, so READING a job
     *      that carries a timezone is safe on any host; only the write path
     *      is version-sensitive.
     */
    timezone: IanaTimeZone.optional(),
  })
  .strict();
export type CronTrigger = z.infer<typeof CronTrigger>;

/**
 * A webhook job listens on an address (spec/08 § Addresses) or on a group of
 * them (§ Webhook groups). The address holds the name, sender, secret, check and
 * URL; the job holds only which one. Exactly one of `address` and `group` is
 * set; the server refuses a trigger with both or neither (`webhookTarget`).
 */
export const WebhookTrigger = z
  .object({
    type: z.literal('webhook'),
    /** The address the job listens on: `/api/webhooks/<address>`. */
    address: z.string().min(1).optional(),
    /** The group the job listens on: every request to an address in it. */
    group: z.string().min(1).optional(),
    /** Cosmetic label only. */
    path: z.string().optional(),
  })
  .strict();
export type WebhookTrigger = z.infer<typeof WebhookTrigger>;

/** What a webhook trigger listens on, or null when it names neither or both. */
export function webhookTarget(t: {
  address?: string | undefined;
  group?: string | undefined;
}): { kind: 'address'; id: string } | { kind: 'group'; id: string } | null {
  if (t.address !== undefined && t.group === undefined) return { kind: 'address', id: t.address };
  if (t.group !== undefined && t.address === undefined) return { kind: 'group', id: t.group };
  return null;
}

/**
 * What a client sends for a webhook trigger: an existing address, or the
 * settings of a new one, which the server creates for the job. The second form
 * is also what older clients send.
 */
export const WebhookTriggerInput = z.union([
  WebhookTrigger.refine((t) => webhookTarget(t) !== null, {
    message: 'a webhook trigger names exactly one of `address` and `group`',
  }),
  z
    .object({
      type: z.literal('webhook'),
      /** Names the new address; the job's name when omitted. */
      addressName: z.string().min(1).optional(),
      check: WebhookCheck,
      secret: z.string().min(1).optional(),
      handshake: WebhookHandshake.optional(),
      preset: z.string().min(1).optional(),
      path: z.string().optional(),
    })
    .strict(),
]);
export type WebhookTriggerInput = z.infer<typeof WebhookTriggerInput>;

/**
 * What a person is asked about for the webhook trigger of a job an agent writes, as it was sent: listening on a
 * webhook or group that is already there reads what it receives, as a subscription does, and one made for the
 * job may open to whoever posts first.
 */
export function webhookTriggerUses(
  job: { trigger?: unknown; name?: unknown; filter?: unknown },
  nameOf: (id: string) => string = (id) => id,
): Use[] {
  const { name, filter } = job;
  const { address, group, addressName, handshake, secret } = (job.trigger ?? {}) as {
    address?: string;
    group?: string;
    addressName?: string;
    handshake?: WebhookHandshake;
    secret?: string;
  };
  const target = address ?? group;
  return [
    ...(target === undefined
      ? []
      : [
          {
            request: 'webhook.wake' as const,
            subject: {
              target: nameOf(target),
              filter: typeof filter === 'string' ? filter : undefined,
              description: name,
            },
          },
        ]),
    ...(armsHandshake({ handshake, secret })
      ? [
          {
            request: 'webhook.change' as const,
            subject: { webhook: addressName ?? name, change: 'Arm its handshake' },
          },
        ]
      : []),
  ];
}

/**
 * A general recurring schedule expressed as an RFC 5545 RRULE (spec/08 §
 * Recurrence) — cron can only say "these exact clock fields, every day",
 * which has no way to express "every 3rd Sunday, May through August" or any
 * other nth-weekday / date-range pattern. RRULE is the same recurrence-rule
 * standard iCal uses, and the `rrule` npm package (server-side only —
 * `packages/server/src/jobs/recurrence.ts`) already knows how to enumerate
 * it, so this trigger stores the rule text rather than inventing a second
 * rules engine.
 *
 * `rrule` is the bare RRULE value string (e.g.
 * `FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTH=5,6,7,8;BYHOUR=9;BYMINUTE=0`) —
 * no leading `RRULE:` label and no `DTSTART` line. `DTSTART` is deliberately
 * NOT part of this trigger: the schedule's clock time lives in the rule
 * itself (`BYHOUR`/`BYMINUTE`), and its start-of-enumeration anchor is a
 * runtime concern of the scheduler, not stored state — the two triggers that
 * do carry stored clock state (`CronTrigger.expression`, `CronTrigger.timezone`)
 * both stay exactly as authored for the same reason: nothing here should have
 * to be rewritten as time passes.
 *
 * `timezone` is REQUIRED, unlike `CronTrigger.timezone` (optional, absent ⇒
 * UTC) — this is a NEW trigger type with no pre-existing jobs to keep
 * byte-identical, so there is no back-compatibility reason to allow an
 * implicit UTC default here. Every recurrence job names its zone explicitly,
 * the same DST-tracking reason cron's zone exists at all: `BYHOUR=9` in
 * `Europe/London` must mean 9am local through a DST transition, not 9am UTC.
 */
export const RecurrenceTrigger = z
  .object({
    type: z.literal('recurrence'),
    rrule: z.string().min(1),
    timezone: IanaTimeZone,
  })
  .strict();
export type RecurrenceTrigger = z.infer<typeof RecurrenceTrigger>;

/**
 * Fires when another job's run settles (spec/08 § Follows). `jobId` is the job
 * being followed; `on` picks which outcomes count — `success` (the default,
 * absent) only a run that settled `ok`, `any` every settled run, failures
 * included.
 */
export const FollowsTrigger = z
  .object({
    type: z.literal('follows'),
    jobId: z.string().min(1),
    on: z.enum(['success', 'any']).optional(),
  })
  .strict();
export type FollowsTrigger = z.infer<typeof FollowsTrigger>;

export const JobTrigger = z.discriminatedUnion('type', [
  CronTrigger,
  WebhookTrigger,
  RecurrenceTrigger,
  FollowsTrigger,
]);
export type JobTrigger = z.infer<typeof JobTrigger>;

/** A trigger as a create or patch body states it. */
export const JobTriggerInput = z.union([
  CronTrigger,
  WebhookTriggerInput,
  RecurrenceTrigger,
  FollowsTrigger,
]);
export type JobTriggerInput = z.infer<typeof JobTriggerInput>;

/**
 * The model the action's chat runs on (spec/08 § Action), from the catalogue of
 * the host the action NAMES — which is why only the folder-addressed actions
 * carry it. `message` has no host of its own; it inherits host, folder and model
 * from the chat it delivers into, so a model there would have nothing to
 * resolve against and is refused by `.strict()`.
 *
 * Optional, and its absence is a real setting rather than a missing one: an
 * action storing no model leaves each fire to take that host's last-used model,
 * so the job tracks the host instead of pinning a value that will eventually
 * be retired. Both states must survive a round-trip through the editor.
 *
 * Shared between the two actions rather than written twice so they cannot drift
 * — as is `startHidden` (`jobActionStartHiddenField`), which both folder-carrying actions
 * carry for the same reason: each of them CREATES the chat it places.
 */
const jobActionModelField = { model: z.string().min(1).optional() };

/**
 * The stored account the action's chat is locked to (spec/08 § Action,
 * spec/10 § Backend credentials — preferred account): a spent account is
 * waited on, not walked past. Fixed when the chat is
 * created, like `model`, so on `continue` it reaches the NEXT chat the job
 * creates. Omitted, the host's strategy alone decides.
 */
const jobActionAccountField = { preferredAccountId: z.string().min(1).optional() };

/**
 * Keep this job's chat out of the inbox — it is spawned into Hidden, running
 * but drawn only in the sidebar's Hidden section (spec/04 § Hidden, spec/08 ##
 * Action). Omitted/false — the default — means a job's chat lands in
 * the sidebar exactly like one the user started, so a run that stops on a
 * QUESTION is visible and answerable without hunting through Hidden.
 * Set it for a job whose chats are pure background noise.
 *
 * On `spawn` that is every fire (every fire makes a chat). On `ensure` it is
 * every fire that CREATES a chat — the job-wide chat unkeyed, a subject's chat
 * when `key` is set — so a later edit reaches the NEXT chat the job creates
 * rather than the ones it already owns, exactly as `model` does. A keyed
 * `ensure` is the case that needs it most: one chat per subject is one inbox row
 * per subject. `message` has no `startHidden`, having no chat of its own to
 * place.
 *
 * Lives on the ACTION, not the job: `patch jobs create`/`patch jobs update`
 * forward `action` as an opaque blob (host `mcp.ts`), so an agent on a
 * not-yet-OTA'd host can still set it. A new top-level `Job` field could
 * not reach the server from those tools until the host shipped.
 *
 * OPTIONAL, and every writer must OMIT it rather than write `false`: both
 * actions are `.strict()` and a host OTAs separately from the server,
 * so a job that nobody has ticked the box on must serialise byte-identically to
 * how it did before this field existed.
 */
const jobActionStartHiddenField = { startHidden: z.boolean().optional() };

/**
 * Set the chat's goals (spec/04 § Goals) the moment this fire creates it, so
 * the chat's judge starts from the first turn. Optional and additive, same
 * back-compat shape as `startHidden`/`notifyOnComplete`: an untouched job
 * never writes this key.
 *
 * Unlike the composer's `/goal`, setting it here does NOT also send the
 * condition as the chat's first turn — the action's own `prompt`/`skill`
 * already does that, and the two need not be the same text (a job can brief
 * the agent one way and hold it to a differently-worded stopping condition).
 */
const jobActionGoalField = { goals: GoalSetInput.optional() };

/**
 * Arm a recurring loop on the chat the moment this fire creates it (spec/02 §
 * Self-wake, spec/08 ## Action) — the same `every` + `message` the composer's
 * `/loop <every> <message>` takes. `message` is the user's own loop prompt,
 * written separately from the action's `prompt` because the two differ (a first
 * briefing versus a recurring nudge) and the agent must not invent its own.
 *
 * Creation-time only, same back-compat shape as `goal`: an untouched job never
 * writes this key. `every` is a duration string ("10m", "1h30m").
 */
const jobActionLoopField = {
  loop: z
    .object({ every: z.string().min(1), message: z.string().min(1) })
    .strict()
    .optional(),
};

/**
 * Ring the completion doorbell when this job's chat settles (spec/09 § Chat
 * completion, spec/08 ## Action). A fire's turn is a `user` turn — the job
 * dispatched it on the user's behalf, not the host for itself — so a job's
 * chat already notifies on every fire, and this is how a job whose fires are
 * not worth a push each stops doing that.
 *
 * DEFAULT-ON, which inverts the encoding `startHidden` uses: ABSENT MEANS
 * NOTIFY, and only an explicit `false` suppresses. That is what lets every job
 * written before this field existed keep the behaviour it already had with no
 * migration and no rewrite of stored job JSON — a `.strict()` action plus a
 * host that OTAs separately from the server means an untouched job must
 * serialise byte-identically to how it did before. So every writer OMITS the
 * field rather than writing `true`, exactly as `startHidden` omits rather
 * than writing `false`; the editor writes the key only when the user turns the
 * option OFF.
 *
 * `true` is nonetheless ACCEPTED on read — an agent calling `patch jobs create`
 * will reasonably spell the default out, and refusing the whole job over a
 * redundant key that says what the default already says would be hostile. It
 * means the same as absent. Only `false` changes anything.
 *
 * Read SERVER-SIDE and nowhere else: the server holds the chatId -> jobId link
 * and the job store, so it gates the notification itself when the chat settles.
 * Nothing about this field reaches the host, so no host needs to OTA for it.
 *
 * On the ACTION, not the job, for the same reason as `startHidden`:
 * `patch jobs create`/`patch jobs update` forward `action` as an opaque blob
 * (host `mcp.ts`), so an agent on a not-yet-OTA'd host can still set it.
 * Carried by the two actions that CREATE a chat; `message` delivers into a chat
 * the user already owns and already hears from, and has no such flag.
 */
const jobActionNotifyOnCompleteField = { notifyOnComplete: z.boolean().optional() };

/**
 * Whether a `todoist`/`webhook` fire's event JSON is appended after the prompt
 * (spec/08 § Action). Default ON: absent and `true` mean the same, only `false`
 * changes anything, so the editors write the key only when it is unticked.
 *
 * Read SERVER-SIDE only, when it renders the first user turn; nothing about it
 * reaches the host. On all three user-turn actions (a `script` has no prompt).
 */
const jobActionIncludePayloadField = { includePayload: z.boolean().optional() };

/**
 * A folder-carrying action names the HOST it runs on (spec/08 § Action: the
 * action is dispatched to the host it names). The folder alone is ambiguous
 * once there is more than one host — the same path on two hosts is two
 * different directories — so the host travels with it.
 */
export const SpawnAction = z
  .object({
    type: z.literal('spawn'),
    hostId: z.string().min(1),
    folder: z.string().min(1),
    prompt: z.string().optional(),
    skill: z.string().optional(),
    ...jobActionStartHiddenField,
    ...jobActionNotifyOnCompleteField,
    ...jobActionIncludePayloadField,
    ...jobActionGoalField,
    ...jobActionLoopField,
    /**
     * The permission mode this fire's chat runs under, applied as that chat's
     * per-chat override (spec/08 § Action, spec/02 § Permission mode).
     *
     * OPTIONAL here but never absent on the wire: omitted, the dispatcher sends
     * `'auto'` rather than leaving the field off. A job's mode is the job's
     * business, not the host's — a host whose default is a blocking mode (set
     * by whoever is sitting at that host) would otherwise stall every
     * unattended job that lands on it, with nobody watching the archived chat
     * it stalled in. The schema keeps it optional so a job written before this
     * field existed still parses, and so an editor can express "unset".
     *
     * Spawn-only — unlike `startHidden`, which both folder-carrying actions carry: a
     * `message` action inherits everything from the chat it delivers into, and
     * an `ensure` action's chat is a durable one the user can set an override
     * on directly.
     *
     * Reuses `permissionMode` as it already exists on `chat.spawn_request` —
     * no new daemon-bound field, so a host on an older host accepts the
     * frame unchanged.
     */
    permissionMode: PermissionMode.optional(),
    ...jobActionModelField,
    ...jobActionAccountField,
  })
  .strict();
export type SpawnAction = z.infer<typeof SpawnAction>;

export const MessageAction = z
  .object({
    type: z.literal('message'),
    chatId: z.string().min(1),
    prompt: z.string().optional(),
    skill: z.string().optional(),
    ...jobActionIncludePayloadField,
  })
  .strict();
export type MessageAction = z.infer<typeof MessageAction>;

/**
 * Upsert action — "message a persistent chat, creating it on the first fire."
 * Like `spawn` it carries a `folder` (where the chat is created), but unlike
 * `spawn` (a fresh chat every fire) it targets ONE durable chat derived
 * deterministically from the job id: the first fire spawns it, every later fire
 * delivers into the SAME chat so context accumulates. Lets a recurring job own
 * a long-running chat without the user pre-creating one. See spec/08 ## Action.
 */
export const ContinueAction = z
  .object({
    type: z.literal('continue'),
    hostId: z.string().min(1),
    folder: z.string().min(1),
    prompt: z.string().optional(),
    skill: z.string().optional(),
    // Applies to the fire that CREATES the durable chat: a chat's model is
    // fixed for its life, so a later edit reaches the next chat this job
    // creates, not the one it already owns (spec/08 § Action).
    ...jobActionModelField,
    // Same creation-time rule as the model.
    ...jobActionAccountField,
    // Same creation-time rule, and the same field the `spawn` action carries —
    // an `ensure` chat is placed once, when it is created. A KEYED ensure is
    // what makes this worth having: it creates a chat per subject, so without
    // it a per-task job is a per-task inbox row (spec/08 ## Action).
    ...jobActionStartHiddenField,
    // Same rule and same encoding as on `spawn` — absent means notify. A
    // `continue` job is the one that needs it most: a keyed action is a chat
    // per subject, so an unsilenced high-volume job is a push per subject.
    ...jobActionNotifyOnCompleteField,
    // Read per fire, not at creation: it shapes each turn's text.
    ...jobActionIncludePayloadField,
    // Same creation-time rule as `startHidden`/`permissionMode` — set once,
    // when a KEYED `continue` creates a new subject's chat.
    ...jobActionGoalField,
    ...jobActionLoopField,
    // Same creation-time rule and same field as on `spawn`: applied when this
    // fire creates the durable chat.
    permissionMode: PermissionMode.optional(),
    /**
     * Mustache template naming the SUBJECT this fire is about, turning the
     * job's one durable chat into one durable chat PER SUBJECT (spec/08 ##
     * Action). Omitted — the default — keeps the original behaviour: a single
     * chat for the whole job.
     *
     * The motivating case is a Todoist project firing on `item:added` AND
     * `item:updated`. With `key: "{{payload.event_data.id}}"` an edit to a task
     * lands in the chat already working on that task, while a different task
     * opens its own. Unkeyed, every task would pile into one chat; as a
     * `spawn`, an edit would start a second build of the same task.
     *
     * Lives on the ACTION for the same reason as `startHidden`: `patch jobs create` /
     * `patch jobs update` forward `action` as an opaque blob, so an agent on a
     * not-yet-OTA'd host can still set it.
     *
     * NO FALLBACK: a key that renders empty — a payload without that field, as
     * a manual run has — is REFUSED, never quietly collapsed onto the unkeyed
     * chat. Collapsing would merge unrelated subjects into one chat, which is
     * the exact failure keying exists to prevent.
     */
    key: z.string().min(1).optional(),
    /**
     * With a `key`: when this job has no chat for the subject yet but ANOTHER
     * job already owns one with the same key, deliver into that chat instead of
     * opening a second. Lets a subject (a Todoist task) keep one conversation
     * when it moves between projects and so between jobs. Off by default —
     * two jobs that happen to render the same key are otherwise unrelated.
     */
    shareKey: z.boolean().optional(),
    /**
     * The connected app whose item the fire's chat is for (spec/01 § App items).
     * The server ties them as it sends the fire, so the chat can post to the
     * item from its first turn. `id` and `title` are Mustache templates.
     */
    appItem: z
      .object({ app: z.string().min(1), id: z.string().min(1), title: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type ContinueAction = z.infer<typeof ContinueAction>;

/**
 * Run a COMMAND on a host, with no chat and no model — the cheap tick.
 *
 * `spawn`, `message` and `continue` all cost an agent turn, so a job that mostly
 * finds nothing to do (poll an API, notice a file, check a queue) burns tokens
 * on every fire to discover that. A `script` action fires a shell command in a
 * folder on the host it names and records its exit code and output tail on the
 * job's runs — nothing else. Where the command DOES find work, it starts a chat
 * itself through the CLI (`patch chats spawn`), so the expensive path runs only
 * when there is something to run it on.
 *
 * It carries no `prompt`/`skill` for the same reason: there is no first user
 * turn, because there is no chat. The `JobAction` refinement below therefore
 * exempts it, and it is the ONLY action that is exempt.
 *
 * The command runs through the host's shell, as the host's user, in `folder`.
 * `timeoutMs` (default 60s, hard ceiling 10 min) kills it and records the run
 * as failed — a hung command must not wedge the job's concurrency slot.
 *
 * `command` IS THE SCRIPT, not a path to one. A multi-line body is handed to
 * `bash -lc` verbatim, so a whole script lives here rather than in a file on the
 * host — which is the point: a script kept in a file outside Patch is a command
 * nobody can read or change from the app that runs it. Every surface renders
 * this field as a code editor for that reason.
 *
 * ITS STDOUT IS ITS DECISION LOG. A script that does nothing most fires looks
 * identical on every one of them — `ok`, exit 0, over and over — so a script that
 * has silently stopped working is indistinguishable from one correctly doing
 * nothing. The contract that fixes that, and which every such script must keep:
 *
 *   - print a verdict on EVERY fire, including the ones that do nothing, and
 *     print it LAST (`scriptVerdictLine` shows it in the run row);
 *   - announce any chat you start with `patch:chat <chatId>`
 *     (`SCRIPT_CHAT_MARKER`), so the fire that spent money links to what it
 *     bought;
 *   - exit non-zero only for a FAULT — a script that did nothing on purpose succeeded.
 *
 * A script that DECIDES whether work is due belongs in a job's `gate`, not here (`JobGate`).
 */
export const ScriptAction = z
  .object({
    type: z.literal('script'),
    hostId: z.string().min(1),
    folder: z.string().min(1),
    command: z.string().min(1),
    timeoutMs: z.number().int().min(1000).max(600_000).optional(),
  })
  .strict();
export type ScriptAction = z.infer<typeof ScriptAction>;

/** What a `script` fire is given when the job names no timeout. */
export const SCRIPT_ACTION_DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Characters kept of each stream (the tail) of a command a job runs on a host: a `script` action's, and
 * a gate's too, so `{{gate.stdout}}` is at most this long. Enough to diagnose, not a log sink.
 */
export const SCRIPT_ACTION_OUTPUT_LIMIT = 4000;

/**
 * A `script` action's chat announcement. A script that starts a chat itself
 * (`patch chats spawn`) means the server never sees a
 * `chat.spawned` for it and the run log has no `chatId` to link — the expensive
 * half of the job is invisible from the job's own history. Printing
 *
 *     patch:chat <chatId>
 *
 * on stdout is how the command says which chat it started; the server lifts it
 * onto the run entry (`action.chatId`) so the row links straight into it.
 *
 * ONE LINE, anywhere in stdout, and the LAST one wins — a command that spawns
 * twice in a fire reports the chat a reader most likely wants. Unannounced is
 * the normal case for a script that found nothing to do, and carries no chat link.
 */
export const SCRIPT_CHAT_MARKER = 'patch:chat';

/**
 * The chat a `script` fire announced, or null. See `SCRIPT_CHAT_MARKER`.
 *
 * NO FALLBACK: only a whole line of exactly `patch:chat <id>` counts. A chat id
 * mentioned in passing inside other output is not an announcement, and a marker
 * with no id is not half an announcement — both yield null rather than a link
 * to a chat that may not exist.
 */
export function parseScriptChatId(output: string): string | null {
  let found: string | null = null;
  for (const raw of output.split('\n')) {
    const m = /^\s*patch:chat[ \t]+(\S+)\s*$/.exec(raw);
    if (m?.[1] !== undefined) found = m[1];
  }
  return found;
}

/**
 * The one line of a `script` fire's output worth putting in a run row: its
 * verdict.
 *
 * A script's output is its record, and its decision is the thing a reader is
 * looking for when they ask "why has nothing happened?". By convention a
 * script prints its verdict LAST, so the last
 * non-empty line is the headline and the rest stays behind the expander.
 * `patch:chat` lines are machinery, not prose, and are skipped.
 *
 * Returns null for a command that printed nothing — a silent success, which
 * the row shows as the bare status it already showed.
 */
export function scriptVerdictLine(output: string): string | null {
  const lines = output.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? '').trim();
    if (line.length === 0) continue;
    // Same test as `parseScriptChatId`: the marker word, then whitespace or the end.
    if (new RegExp(`^${SCRIPT_CHAT_MARKER}(?:\\s|$)`).test(line)) continue;
    return line;
  }
  return null;
}

/**
 * A shell command that decides whether a fire proceeds (spec/08 § Gate).
 *
 * `filter` asks a question of the trigger's PAYLOAD; a gate asks one of the
 * WORLD — is there a new photo, is the coach due, is the mac even awake. Both
 * sit in the same place in the pipeline and do the same job: turn a fire away
 * before it costs an agent turn. So a gate is a sibling of `filter`, not part of
 * the action, and it composes with every action type.
 *
 * It exists because the alternative was a `script` action that decided AND
 * spawned — shelling out to `patch chats spawn`, which meant the script had to
 * carry the model, the prompt, the folder and its own "don't start a second one"
 * check, and the job it created was not the job's own action, so none of the
 * machinery applied to it: no `chat.spawned`, so no chat on the run row; no
 * concurrency slot; no `startHidden`; no `notifyOnComplete`. A gate gives the
 * decision back to the script and the work back to the job.
 *
 * EXIT CODE IS THE VERDICT (`GateVerdict`):
 *
 *   0       run — proceed to the action
 *   1       hold — do not, and say why on stdout
 *   other   a FAULT: the gate broke, and the job's history must say so
 *
 * `grep`'s convention, for the same reason grep uses it: the ordinary "no" is
 * not an error. A killed gate, a gate that cannot start, and a gate that exits
 * 1 without saying why are all faults — see `gateVerdict`.
 *
 * A PASSING GATE'S STDOUT IS ALSO THE ACTION'S INPUT, as `{{gate.stdout}}` and
 * `{{gate.verdict}}` beside the trigger's own `{{payload.…}}` (server
 * `dispatcher.renderView`), and as part of the JSON a skill-only action is
 * handed. The gate is the half of the job that has already looked at the world,
 * so what it found is the agent's briefing rather than something the agent pays
 * to rediscover. Stdout only: stderr is where a gate's accidents go, and a
 * traceback read as a briefing is worse than no briefing.
 */
export const JobGate = z
  .object({
    hostId: z.string().min(1),
    folder: z.string().min(1),
    command: z.string().min(1),
    timeoutMs: z.number().int().min(1000).max(600_000).optional(),
  })
  .strict();
export type JobGate = z.infer<typeof JobGate>;

/** What a gate decided. */
export type GateVerdict = 'run' | 'hold' | 'fault';

/**
 * Read a gate's verdict from what it did.
 *
 * `exitCode` is null when the command was killed (its timeout) or never
 * started, both of which are faults — the gate did not answer.
 *
 * THE `exit 1` WITH NOTHING TO SAY IS A FAULT, and that is the load-bearing
 * rule here. A deliberate hold always has a reason — that reason is the whole
 * value of the row it writes. But 1 is also the code a half-written gate dies
 * with: `curl` that cannot connect, a failing `[ ]`, a python traceback, almost
 * anything under `set -e`. Treating a bare 1 as a hold is how a gate that broke
 * on Tuesday reads as a quiet week, which is the exact failure this whole
 * mechanism exists to make impossible. Accidents print to stderr or print
 * nothing; deliberate holds print their reason. So saying nothing is the fault.
 *
 * NO FALLBACK in either direction: a gate that cannot be read is never assumed
 * to mean run (that spends money on a broken signal) and never assumed to mean
 * hold (that stops the job silently forever).
 */
export function gateVerdict(exitCode: number | null, stdout: string): GateVerdict {
  if (exitCode === 0) return 'run';
  if (exitCode === 1 && stdout.trim().length > 0) return 'hold';
  return 'fault';
}

/**
 * The chat that wrote a job's script or gate, set by its host (spec/08 § Whose command it is): the
 * command calls Patch as that chat. Absent: a person wrote it.
 */
const CommandChatId = z.string().min(1).optional();

/**
 * `POST /api/jobs/gate-test`: ask a host to run a check once, for a job that may
 * not be saved yet. Nothing is recorded and nothing is started.
 */
export const JobGateTestBody = z
  .object({
    gate: JobGate,
    commandChatId: CommandChatId,
    restricted: z.literal(true).optional(),
  })
  .strict();
export type JobGateTestBody = z.infer<typeof JobGateTestBody>;

/**
 * What a test of a check found. `run` = exit 0; `skip` = exit 1 with a printed
 * reason; `broken` = anything else, with `reason` saying why (host offline,
 * timeout, bare exit 1, other exit code). `exitCode` is null when the command
 * never answered; `stdout` is what it printed.
 */
export const JobGateTestResult = z
  .object({
    result: z.enum(['run', 'skip', 'broken']),
    reason: z.string().optional(),
    exitCode: z.number().int().nullable(),
    stdout: z.string(),
  })
  .strict();
export type JobGateTestResult = z.infer<typeof JobGateTestResult>;

/** What `Run now` answers: how the fire was taken, and its id in the run history. */
export const JobManualRun = z.object({ status: z.string(), fireId: z.string() }).strict();
export type JobManualRun = z.infer<typeof JobManualRun>;

/** What a gate is given when the job names no timeout. Gates are meant to be quick. */
export const GATE_DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Reduce a rendered `ensure` key to something safe to embed in a chat id.
 * Returns null when nothing usable survives — the caller must REFUSE the fire
 * rather than fall back to the unkeyed chat (see `ContinueAction.key`).
 */
export function ensureChatKeySlug(key: string): string | null {
  const slug = key
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return slug.length > 0 ? slug : null;
}

/**
 * Deterministic chat id for an `ensure` action's persistent chat. Derived from
 * the job id so it's stable across fires and restarts — both the server (which
 * keys spawn-vs-message on it) and the web (which links the Schedules row to it)
 * compute the same value. Protocol-level convention, hence it lives in wire.
 *
 * `keySlug` (already through `ensureChatKeySlug`) scopes the chat to one
 * subject within the job; omitted gives the job-wide chat. `generation` is the
 * reset count of an `append` job (see `Queueing`).
 */
export function ensureChatId(jobId: string, keySlug?: string, generation = 0): string {
  const base = keySlug === undefined ? `jobchat-${jobId}` : `jobchat-${jobId}-${keySlug}`;
  // `append` queueing resets by moving to the next generation's chat; the first
  // generation keeps the original id so existing links and chats still match.
  return generation > 0 ? `${base}-g${generation}` : base;
}

// An action must carry AT LEAST ONE of `skill` / `prompt` — neither leaves no
// first user-turn to deliver (the job would fire as a no-op). BOTH is allowed:
// the first turn is then the skill invocation with the prompt as its body
// (`/<skill>\n\n<rendered prompt>`), so a job can run a skill AND hand it custom
// instructions (see dispatcher `renderPrompt`). The discriminated union proves
// the shape (spawn/message/continue); this refinement proves the payload semantic.
// NO FALLBACK — reject the empty case at write time on every surface.
const JobActionShape = z.discriminatedUnion('type', [
  SpawnAction,
  MessageAction,
  ContinueAction,
  ScriptAction,
]);
export const JobAction = JobActionShape.superRefine((action, ctx) => {
  // A `script` fire delivers no user turn — it runs a command (see ScriptAction).
  if (action.type === 'script') return;
  const hasSkill = typeof action.skill === 'string' && action.skill.length > 0;
  const hasPrompt = typeof action.prompt === 'string' && action.prompt.length > 0;
  if (!hasSkill && !hasPrompt) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'action must carry a skill, a prompt, or both',
      path: ['skill'],
    });
  }
});
export type JobAction = z.infer<typeof JobAction>;

/**
 * The hours a job is allowed to START a fire (spec/08 § Run window). A fire
 * that arrives outside it is held and released when the window next opens —
 * "arrives late at night, runs in the morning". `start` is inclusive, `end`
 * exclusive, both wall-clock `HH:MM` in `timezone`; `end` earlier than `start`
 * wraps midnight (22:00–06:00). The zone is required, as for a recurrence: a
 * window with no stated zone would mean the server's.
 */
const WindowTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM (24-hour)');
export const RunWindow = z
  .object({
    start: WindowTime,
    end: WindowTime,
    timezone: IanaTimeZone,
    /** ISO weekdays the window opens on (1 = Mon … 7 = Sun); absent means every day. */
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'days must name at least one weekday')
      .refine((d) => new Set(d).size === d.length, 'days must not repeat')
      .optional(),
  })
  .strict()
  .refine((w) => w.start !== w.end, {
    message: 'window start and end are the same time — that is either never or always',
    path: ['end'],
  });
export type RunWindow = z.infer<typeof RunWindow>;

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

const windowClock = zoneFormatter('en-GB', {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Is `nowMs` inside the window, by the wall clock in the window's zone? */
export function inRunWindow(window: RunWindow, nowMs: number): boolean {
  const parts = windowClock(window.timezone).formatToParts(new Date(nowMs));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  const now = get('hour') * 60 + get('minute');
  const start = minutesOf(window.start);
  // 23:59 is as late as a time can be written, so it means to the end of the day.
  const end = window.end === '23:59' ? 24 * 60 : minutesOf(window.end);
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(
    parts.find((p) => p.type === 'weekday')?.value ?? '',
  );
  if (wd < 0) throw new Error('inRunWindow: could not read the weekday');
  const today = wd + 1;
  const { days } = window;
  if (start < end) return now >= start && now < end && (!days || days.includes(today));
  // Wrapping window: the part after midnight belongs to the day the window opened on.
  if (now >= start) return !days || days.includes(today);
  if (now < end) return !days || days.includes(today === 1 ? 7 : today - 1);
  return false;
}

/** A concurrency limit is a count of simultaneous fires — at least one. */
export const Concurrency = z.number().int().min(1);

/** Retired: how long a fire's chat could hold its slot. Older apps still send it; it is accepted and ignored. */
export const TimeoutMinutes = z.number().int().min(1);

/** Fires every job may start in a rolling hour unless it sets its own `fireBudget` (spec/08 § Fire budget). */
export const DEFAULT_FIRE_BUDGET = 120;

/** A job's own fire budget: fires it may start in a rolling hour. */
export const FireBudget = z.number().int().min(1).max(100_000);

/**
 * How a job's fires relate to one another (spec/08 § Queueing). Three modes:
 *
 *  - `parallel` — every fire runs at once. The default when `queueing` is
 *    absent; stating it is how a job says it means it.
 *  - `queue` — fires wait their turn, `concurrency` (default 1) at a time.
 *    With a `key` (a mustache template naming the fire's subject) the limit
 *    applies per subject instead of to the job as a whole, so two tasks run
 *    side by side but two fires for the same task run one after the other.
 *  - `append` — fires are delivered into one durable chat (a `continue`
 *    action) so context accumulates, which starts afresh when the chat has
 *    been idle for `idleTimeoutMs`, has lived for `resetAfterMs`, or has been
 *    sent `resetAfterMessages` fires. Every limit is optional; none means the
 *    chat is never reset. `followActivity` also starts afresh once the chat has
 *    finished its turn, and appends while it is still working.
 *
 * Mutually exclusive with the older bare `concurrency`, which is exactly
 * `{ mode: 'queue', concurrency }` without a key.
 */
export const Queueing = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('parallel') }).strict(),
  z
    .object({
      mode: z.literal('queue'),
      concurrency: Concurrency.optional(),
      key: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal('append'),
      idleTimeoutMs: z.number().int().min(1).optional(),
      resetAfterMs: z.number().int().min(1).optional(),
      resetAfterMessages: z.number().int().min(1).optional(),
      followActivity: z.boolean().optional(),
    })
    .strict(),
]);
export type Queueing = z.infer<typeof Queueing>;

/**
 * A person's grant of full access to what outside content starts: given by them, or kept from
 * before runs were restricted. Absent: restricted.
 */
export const OutsideAccess = z.enum(['granted', 'upgrade']);
export type OutsideAccess = z.infer<typeof OutsideAccess>;

export const Job = z
  .object({
    outsideAccess: OutsideAccess.optional(),
    /** A restricted turn created or edited it: every run is restricted. Set, never cleared. */
    restricted: z.literal(true).optional(),
    /** The last chat to write its script or gate. Set, never cleared. */
    commandChatId: CommandChatId,
    /**
     * The switched-off tools of every chat that wrote it: each chat it starts has them off
     * (spec/02 § Tools switched off). Added to, never taken from.
     */
    disabledTools: z.array(z.string().min(1)).optional(),
    id: z.string().min(1),
    name: z.string().min(1),
    enabled: z.boolean(),
    trigger: JobTrigger,
    /** JSONata expression. Null/empty → always pass. */
    filter: z.string().nullable(),
    /**
     * A shell command that decides whether each fire proceeds (`JobGate`).
     * Null/absent → every fire that passed `filter` runs its action.
     *
     * Beside `filter` rather than inside `action` because it is the same KIND of
     * thing — a precondition on the fire — and because it must compose with all
     * four action types. Being top-level does make it version-sensitive on the
     * write path, exactly as `CronTrigger.timezone` is: `patch jobs create` and
     * `patch jobs update` name their fields explicitly (only `action` is an
     * opaque blob), so an agent on a host older than this field cannot SET a
     * gate. Reading one is safe everywhere — `patch.jobs.response.result` is
     * `z.unknown()` — and the web and phone write to the server's REST directly,
     * so neither is affected.
     */
    gate: JobGate.nullable().optional(),
    action: JobAction,
    /**
     * Max fires this job may have in flight at once (spec/08 § Concurrency).
     * Omitted → no limit, every fire dispatches on arrival. Set to 1 for a job
     * that must serialise its own fires, which is what a high-volume trigger
     * (a Todoist project taking a batch of tasks) needs so one subscription
     * cannot start everything at once.
     */
    concurrency: Concurrency.optional(),
    /** Hours fires may start in; outside them a fire is held (`RunWindow`). */
    window: RunWindow.optional(),
    /** Retired: accepted from older builds, never acted on, and dropped when the job is saved. */
    timeoutMinutes: TimeoutMinutes.optional(),
    /** Parallel / queue / append (`Queueing`). Not combinable with `concurrency`. */
    queueing: Queueing.optional(),
    /**
     * Fires this job may start in a rolling hour (spec/08 § Fire budget). A fire
     * past it switches the job off. OPTIONAL: absent is `DEFAULT_FIRE_BUDGET`,
     * so only a job that sets its own carries the key.
     */
    fireBudget: FireBudget.optional(),
    /**
     * This job does its thing once and then retires itself (spec/08
     * § One-off jobs). The first of its fires to settle `ok` leaves the job
     * disabled with `expiredAt` stamped. Omitted/false — the default — is an
     * ordinary recurring automation that fires for as long as it is enabled.
     */
    oneOff: z.boolean().optional(),
    /** Retired: accepted from older builds and ignored. */
    wakeHost: z.boolean().optional(),
    /**
     * When the server retired this one-off job (epoch ms). PRESENCE is what
     * "expired" means — there is no second flag that could fall out of step
     * with it.
     *
     * Server-established: stamped when a fire settles `ok`, and deliberately
     * absent from `JobCreateBody`/`JobPatchBody`, whose `.strict()` therefore
     * REFUSES a client that sends one rather than silently dropping it.
     *
     * An expired job is always a disabled one: any write setting
     * `enabled: true` clears this, re-arming the job for one more fire.
     */
    expiredAt: z.number().int().optional(),
    /**
     * The user has put this job away (spec/08 § Archived jobs): it does not
     * fire, and the web list folds it into its own section.
     *
     * OPTIONAL, and absent means not archived — the `CronTrigger.timezone`
     * shape, and for the same reasons: `Job` is `.strict()`, every job stored
     * before this field existed has no such key, and a job travels the
     * host-link to hosts whose `@patch/wire` OTAs on their own clock.
     *
     * Orthogonal to `enabled` and never written together with it, so
     * un-archiving restores the job exactly as it was rather than guessing
     * whether it should now run.
     */
    archived: z.boolean().optional(),
    /**
     * Free-text label the user puts on a job to organise it in the web list
     * (spec/08 § Groups): "Home", "Finance", "Watchers". Purely organisational
     * — never read by any trigger, gate or action, and never compared
     * case-insensitively or trimmed server-side, so two jobs group together
     * only when their `group` strings are byte-identical.
     *
     * OPTIONAL, and absent means ungrouped — the same shape `archived` and
     * `CronTrigger.timezone` take, and for the same reason: `Job` is
     * `.strict()` and every job stored before this field existed has no such
     * key.
     */
    group: z.string().optional(),
    /**
     * This job's own override of the account-wide autonomy prompt (spec/08 §
     * Autonomy prompt). Every job runs unattended, so every fire carries
     * one; there is no "none" — hence OPTIONAL means "use the account's
     * `jobAutonomyPrompt` setting", not "use nothing": `jobAutonomyPrompt`
     * is the one place that reads this field.
     *
     * OPTIONAL, and absent means the account setting — the same shape `group` and
     * `archived` take, and for the same reason: `Job` is `.strict()` and
     * every job stored before this field existed has no such key, so an
     * untouched job must keep reading as "default" rather than gain a
     * stored copy of text the account setting might later change.
     */
    autonomyPrompt: z.string().min(1).optional(),
    /**
     * The chat this job belongs to (spec/08 § Chat watches). The server deletes
     * the job when that chat is archived or deleted. OPTIONAL: absent is an
     * ordinary job, which outlives every chat.
     */
    ownerChatId: z.string().min(1).optional(),
    /**
     * When the server deletes this job (epoch ms), whatever else is true of it.
     * OPTIONAL: absent never expires.
     */
    expiresAt: z.number().int().optional(),
    /**
     * A chat's subscription to a webhook or group (spec/08 § Subscriptions): a
     * chat watch with no end time that listens on something that already
     * exists. Tells it apart from a `patch_watch_webhook` watch.
     */
    subscription: z.boolean().optional(),
    /** Why the server switched this job off, shown on the job. Cleared when its trigger is rewritten. */
    problem: z.string().min(1).optional(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .strict();
export type Job = z.infer<typeof Job>;

export { DEFAULT_JOB_AUTONOMY_PROMPT };

/**
 * The text actually used to preface this job's first user-turn: the job's own
 * override, or the account-wide `jobAutonomyPrompt` setting the caller passes
 * in (spec/08 § Autonomy prompt). The one place `autonomyPrompt` is read.
 */
export function jobAutonomyPrompt(job: Pick<Job, 'autonomyPrompt'>, accountPrompt: string): string {
  return job.autonomyPrompt ?? accountPrompt;
}

/**
 * Why a job does not fire, or null when it does. The SINGLE definition of that
 * question (spec/08 § Archived jobs), consumed by every trigger ingress — cron
 * registration and the webhook / Todoist routes — so a second way to be
 * inert cannot be honoured by one of them and forgotten by the rest.
 *
 * Archived outranks disabled as the reported reason: it is a deliberate act,
 * where a disabled archived job is merely how it was left before being put
 * away.
 */
export function jobInertReason(
  job: Pick<Job, 'enabled'> & Partial<Pick<Job, 'archived'>>,
): 'archived' | 'disabled' | null {
  if (job.archived === true) return 'archived';
  if (!job.enabled) return 'disabled';
  return null;
}

/** True when this job's triggers are live. The inverse of `jobInertReason`. */
export function jobFires(job: Pick<Job, 'enabled'> & Partial<Pick<Job, 'archived'>>): boolean {
  return jobInertReason(job) === null;
}

/**
 * The outcome recorded for one fire of a job (spec/08 ## Logs). Shared so the
 * run log and the list response cannot drift apart on what an outcome can be.
 */
export const JobRunStatus = z.enum([
  'ok',
  'filter-rejected',
  'filter-error',
  'dispatch-error',
  'buffered',
  'queued',
  'slot-timeout',
  'chat-error',
  'gate-held',
  'gate-error',
]);
export type JobRunStatus = z.infer<typeof JobRunStatus>;

/**
 * A job as the SERVER hands it out. `inFlight`/`queued` are the concurrency
 * gate's live counts (spec/08 ## Concurrency), attached on the way out of
 * `GET /api/jobs` and `GET /api/jobs/:id` and present only when the server has
 * a dispatcher to read them from. They are runtime state and are NEVER part of
 * a written job — hence they live here rather than on `Job`, and are absent
 * from `JobCreateBody`/`JobPatchBody`, whose `.strict()` refuses them coming
 * back. Still strict itself: an unknown key is a real disagreement and fails.
 */
export const JobWithCounts = Job.extend({
  inFlight: z.number().int().nonnegative().optional(),
  queued: z.number().int().nonnegative().optional(),
}).strict();
export type JobWithCounts = z.infer<typeof JobWithCounts>;

/**
 * A job's most recent fire, as reported on the LIST response. Runtime state
 * read off the job's run log, not part of the stored job — the timestamp the
 * list draws its last-fired cell from, the outcome, and the chat the fire
 * landed in, which is what a `spawn` job's row links to.
 */
export const JobLatestRun = z
  .object({
    ts: z.number(),
    status: JobRunStatus,
    /** Present only once a fire actually landed in a chat. */
    chatId: z.string().optional(),
  })
  .strict();
export type JobLatestRun = z.infer<typeof JobLatestRun>;

/**
 * A row of `GET /api/jobs`. The list carries each job's latest run so the page
 * draws a last-fired per row from the one request, rather than every row
 * fetching its own history. The editors open a row of this list. Absent on
 * `GET /api/jobs/:id`, which is a `JobWithCounts`.
 */
export const JobListEntry = JobWithCounts.extend({
  latestRun: JobLatestRun.nullable().optional(),
  /** Next scheduled fire (epoch ms) of a cron/recurrence job; null when none is due. */
  nextFireAt: z.number().nullable().optional(),
}).strict();
export type JobListEntry = z.infer<typeof JobListEntry>;

export const JobCreateBody = z
  .object({
    /** The id the device chose; a repeat of a create that named it is answered with the job the first one made. */
    id: z.string().regex(JOB_ID_REGEX, 'not a job id').optional(),
    name: z.string().min(1),
    enabled: z.boolean().optional(),
    trigger: JobTriggerInput,
    filter: z.string().nullable().optional(),
    gate: JobGate.nullable().optional(),
    action: JobAction,
    concurrency: Concurrency.optional(),
    /** Retired: accepted from older builds and ignored. */
    timeoutMinutes: TimeoutMinutes.optional(),
    /** `null` is accepted so the editor's one body shape serves create and patch. */
    window: RunWindow.nullable().optional(),
    queueing: Queueing.optional(),
    /** Fires the job may start in a rolling hour (spec/08 § Fire budget). */
    fireBudget: FireBudget.optional(),
    /** Retire this job after its first successful fire (spec/08 § One-off jobs). */
    oneOff: z.boolean().optional(),
    /** Retired: accepted from older builds and ignored. */
    wakeHost: z.boolean().optional(),
    /** Free-text organisational label (spec/08 § Groups). Settable at birth. */
    group: z.string().optional(),
    /**
     * Custom text prepended to this job's first user-turn, replacing
     * `DEFAULT_JOB_AUTONOMY_PROMPT` (spec/08 § Autonomy prompt). Omitted, or
     * `null`, means the default — accepting `null` here too (though a new
     * job has nothing to clear) keeps the same body shape valid for both
     * `create` and `patch`, since the editor submits one either way.
     */
    autonomyPrompt: z.string().min(1).nullable().optional(),
    /** A chat watch: belongs to this chat and goes with it (spec/08 § Chat watches). */
    ownerChatId: z.string().min(1).optional(),
    /** Epoch ms at which the server deletes the job (spec/08 § Chat watches). */
    expiresAt: z.number().int().optional(),
    /** A chat's subscription (spec/08 § Subscriptions). */
    subscription: z.boolean().optional(),
    /** Set by the host for a restricted turn (spec/08 § Outside content). */
    restricted: z.literal(true).optional(),
    commandChatId: CommandChatId,
    /** Set by the host for a chat with tools switched off (spec/02 § Tools switched off). */
    disabledTools: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type JobCreateBody = z.infer<typeof JobCreateBody>;

export const JobPatchBody = z
  .object({
    name: z.string().min(1).optional(),
    enabled: z.boolean().optional(),
    trigger: JobTriggerInput.optional(),
    filter: z.string().nullable().optional(),
    /** `null` removes the gate; omitted leaves it as it is. */
    gate: JobGate.nullable().optional(),
    action: JobAction.optional(),
    /** `null` removes the limit; omitted leaves it as it is. */
    concurrency: Concurrency.nullable().optional(),
    /** Retired: accepted from older builds, `null` included, and ignored. */
    timeoutMinutes: TimeoutMinutes.nullable().optional(),
    /** `null` removes the run window; omitted leaves it as it is. */
    window: RunWindow.nullable().optional(),
    /** `null` removes the queueing mode (back to parallel); omitted leaves it. */
    queueing: Queueing.nullable().optional(),
    /** `null` goes back to the default budget; omitted leaves it. */
    fireBudget: FireBudget.nullable().optional(),
    /**
     * Make the job one-off, or make an existing one recurring again (spec/08
     * § One-off jobs). Clearing it does NOT un-expire an already-retired job —
     * enabling is what re-arms one.
     */
    oneOff: z.boolean().optional(),
    /** Retired: accepted from older builds and ignored. */
    wakeHost: z.boolean().optional(),
    /**
     * Put the job away, or bring it back (spec/08 § Archived jobs). Absent
     * from `JobCreateBody`, whose `.strict()` therefore refuses it: a job is
     * archived after it exists, never at birth.
     */
    archived: z.boolean().optional(),
    /**
     * Change or clear this job's organisational label (spec/08 § Groups).
     * `''` clears it to ungrouped, same as any other optional string field —
     * there is no separate null-to-clear convention here because `group` has
     * no server-established meaning for `null` to remove.
     */
    group: z.string().optional(),
    /**
     * Set a custom text to prepend to this job's first user-turn, or clear
     * back to `DEFAULT_JOB_AUTONOMY_PROMPT` (spec/08 § Autonomy prompt).
     * `null` is the explicit "back to default" instruction — the `gate` /
     * `concurrency` shape — because the editor's toggle has to be able to
     * say "default" again after a job has carried custom text, and an
     * omitted key here means "leave it as it is", not "clear it".
     */
    autonomyPrompt: z.string().min(1).nullable().optional(),
    /** Move or clear (`null`) the expiry (spec/08 § Chat watches). */
    expiresAt: z.number().int().nullable().optional(),
    /** Set by the host for a restricted turn; nothing takes it away. */
    restricted: z.literal(true).optional(),
    commandChatId: CommandChatId,
    /** Set by the host for a chat with tools switched off; added to the job's own, never replacing them. */
    disabledTools: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type JobPatchBody = z.infer<typeof JobPatchBody>;

/**
 * Canonical interface for managing jobs. Owned by the server, consumed by:
 *   - REST routes (`/api/jobs*`)
 *   - Cron scheduler — re-registers on changes
 *   - Webhook ingress (webhook/todoist)
 *   - Cross-chat commands on the host — host's `patch jobs …` commands
 *     forward to the server over the host-link via `patch.jobs.request`.
 *
 * Jobs DATA lives on the SERVER (persisted at `/data/jobs/*.json`); the
 * host is a thin RPC client.
 */
/** Who is changing what reaches a job: anyone but a person drops its full access (spec/08 § Outside content). */
export interface ChangedBy {
  person: boolean;
  /** An agent's call that was judged, and asked about where it had to be. A sign-in kept in a file is not one. */
  asked?: boolean;
}

/**
 * Server-side (synchronous) jobs interface. Implemented by JobStore which
 * has an in-memory cache backed by `/data/jobs/*.json`.
 */
export interface JobsInterface {
  list(): Job[];
  get(id: string): Job | null;
  create(body: JobCreateBody, by?: ChangedBy): Job;
  patch(id: string, body: JobPatchBody, by?: ChangedBy): Job;
  delete(id: string): boolean;
  enable(id: string): Job;
  disable(id: string): Job;
  /**
   * The job as it would be with `body` applied — validated like `patch`, never
   * persisted. Backs a manual run of an unsaved draft (spec/08 § Manual run).
   */
  preview(id: string, body: JobPatchBody): Job;
  /**
   * Retire a one-off job whose fire has just settled `ok` (spec/08 § One-off
   * jobs) — disable it and stamp `expiredAt`. Server-only, which is why it
   * lives here and not on `JobPatchBody`: this is the ONE write path for a
   * field no client may set.
   *
   * Returns the retired job, or null when there was nothing to do — the job is
   * gone, is not `oneOff`, or is already expired. Making the no-op cases a null
   * return rather than a throw is what makes a second settle harmless.
   */
  expireOneOff(id: string, at: number): Job | null;
  /** Subscribe to mutations (cron scheduler hooks here for re-registration). */
  onChange(handler: (event: JobsChangeEvent) => void): () => void;
}

/**
 * Async-tolerant interface, used by the host's `RemoteJobsStore` which
 * proxies every call over the host-link to the server. Structurally a
 * superset of `JobsInterface` (all methods may return `Promise<T>`).
 */
export interface AsyncJobsInterface {
  list(): Job[] | Promise<Job[]>;
  get(id: string): Job | null | Promise<Job | null>;
  create(body: JobCreateBody): Job | Promise<Job>;
  patch(id: string, body: JobPatchBody): Job | Promise<Job>;
  delete(id: string): boolean | Promise<boolean>;
  enable(id: string): Job | Promise<Job>;
  disable(id: string): Job | Promise<Job>;
  onChange?(handler: (event: JobsChangeEvent) => void): () => void;
  /** Optional read-only history endpoints. RemoteJobsStore implements them. */
  runs?(id: string, limit?: number): unknown[] | Promise<unknown[]>;
  webhooks?(id: string, limit?: number): unknown[] | Promise<unknown[]>;
}

export type JobsChangeEvent =
  | { type: 'created'; job: Job }
  | { type: 'updated'; job: Job }
  | { type: 'deleted'; id: string };

/**
 * One scheduled job that re-prompts a chat (`GET /api/chats/:chatId/jobs`), as
 * the chat's job bar shows it. A chat a recurring job keeps re-prompting is
 * effectively a loop, so the bar is persistent: `nextFireAt` drives a live
 * countdown and `periodMs` (the gap to the fire after that) the progress line.
 * Either is null when the schedule has no further occurrence to report.
 */
export interface ChatJobTick {
  jobId: string;
  name: string;
  trigger: 'cron' | 'recurrence';
  /** The cron expression or RRULE, as authored. */
  schedule: string;
  nextFireAt: number | null;
  periodMs: number | null;
}

/**
 * Whether `job`'s action delivers into `chatId`: a `message` to that chat, or a
 * `continue` into a chat it owns (unkeyed, keyed, or a later append generation —
 * all share the `jobchat-<jobId>` prefix; job ids carry no `-`).
 */
export function jobTargetsChat(job: Pick<Job, 'id' | 'action'>, chatId: string): boolean {
  const a = job.action;
  if (a.type === 'message') return a.chatId === chatId;
  if (a.type === 'continue') {
    const own = ensureChatId(job.id);
    return chatId === own || chatId.startsWith(`${own}-`);
  }
  return false;
}
