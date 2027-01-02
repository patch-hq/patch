# Triggers and Jobs

A job is a persistent automation — a trigger, an optional filter and gate, and one action, stored as a JSON file on the server. Jobs fire when something matches: a webhook arrives, a Todoist task lands, or a cron schedule ticks.

Jobs survive sessions, host restarts, and arbitrary time. They're for cross-session automations — the weekly newsletter, the morning bus check, the alert that spawns a fresh chat at 7am. For an in-chat reminder/loop use `patch_wake_me` or `patch_loop` (`02-host.md` § Self-wake).

## Disambiguation: `patch jobs …` vs `patch_wake_me`/`patch_loop`

| Situation                                                                                                 | Use                                           |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Re-invoke THIS chat after a delay, re-arming adaptively each time (durable across restarts)               | `patch_wake_me` (`02-host.md` § Self-wake)    |
| Re-invoke THIS chat on a FIXED interval, forever, without re-arming it yourself (durable across restarts) | `patch_loop` (`02-host.md` § Self-wake)       |
| Spawns a new chat, or messages a different chat                                                           | `patch jobs …`                                |
| Recurring wall-clock schedule (cron), indefinite                                                          | `patch jobs …`                                |
| Triggered by an external event (webhook / Todoist)                                                        | `patch jobs …`                                |
| Spawns or messages elsewhere, but only ever once                                                          | `patch jobs …` with `oneOff` (§ One-off jobs) |

> ⚠️ `CronCreate` / `CronList` / `CronDelete` are disallowed in patch (`principles.md` § Patch-owned state). The host drives the agent through its backend: each turn's `query()` exits when the turn ends, so an in-session cron would have no resident process to fire it. The host removes them from the model's context via `disallowedTools`. Every in-chat timer is `patch_wake_me` or `patch_loop`; cross-chat / external schedules are `patch jobs …`.

## Job shape

```json
{
  "id": "j_01HXYZ...",
  "name": "github merge alerts",
  "trigger": { ... },                   // exactly one — cron | recurrence | webhook | todoist
  "filter": "...",                      // optional JSONata expression over the payload
  "gate": { ... },                      // optional shell command that decides each fire
  "action": { ... },                    // exactly one — spawn | message | continue | script
  "concurrency": 1,                     // optional — max fires in flight at once
  "queueing": { ... },                  // optional — parallel | queue | append (§ Queueing)
  "fireBudget": 120,                    // optional — fires it may start in a rolling hour (§ Fire budget)
  "oneOff": false,                      // optional — retire after the first successful fire
  "expiredAt": "...",                   // set by the server when a one-off job has retired
  "archived": false,                    // optional — put away: does not fire, folded out of the list
  "group": "Home",                      // optional — free-text organisational label (§ Groups)
  "autonomyPrompt": "...",              // optional — this job's override of the account-wide autonomy prompt (§ Autonomy prompt)
  "enabled": true,
  "createdAt": "...",
  "updatedAt": "..."
}
```

Stored at `/data/jobs/<id>.json` on the server.

## Trigger types

### Cron

```json
{ "type": "cron", "expression": "57 8 * * 1-5", "timezone": "Europe/London" }
```

Standard 5-field cron, stored exactly as authored and evaluated in `timezone` — an IANA zone name. The expression is never rewritten: the zone is applied at every tick, so a job written as "weekdays at 9am" fires at 09:00 local on both sides of a daylight-saving change. A zone the server cannot resolve is rejected at write time.

`timezone` is optional and an absent one means UTC. The job editors on web and mobile default a new cron job to the account's time zone (`01-server.md` § Settings) and show the stored zone for an existing one; the CLI defaults to it too and refuses while none is set, and `--utc` stores no zone.

**The account's zone moves jobs with it.** When the account's `timezone` setting changes from A to B, every job whose cron or recurrence trigger, or whose run window, is in A is moved to B and its schedule registered again; jobs in any other zone stay, and the first time a zone is ever set moves nothing. It is not an edit of what a job runs, so a job keeps its outside-access grant. The zone the jobs were last brought to is kept in `<dataDir>/job-zone.json` and written only once every job is across; at start the server compares it with the account's zone, so a move the server died in the middle of is finished at the next start, and a job already moved is never moved twice.

Cron is agent-generated. The user describes the schedule in natural language ("every weekday morning", "every other Tuesday at 5pm"); the agent turns it into the cron expression at setup time. Server doesn't parse natural language at fire time. The job form's English-to-cron field accepts several exact times sharing one minute ("every day at 9am and 10pm" → `0 9,22 * * *`); times with different minutes cannot be one 5-field cron, so it declines to parse and the raw cron field stays authoritative.

Wherever a schedule is shown to a person — a job list row, a job editor's live preview, on any surface — the expression is rendered as a natural-language label by one shared describer, so the same expression reads identically everywhere: `*/30 7-22 * * *` is "every 30 minutes between 7am and 10pm", `17 7,11,15,19 * * *` is "at 7:17am, 11:17am, 3:17pm and 7:17pm", `0 8 * * 1-5` is "weekdays at 8am". On-the-hour times read "9am" and times with minutes read "8:57am"; a window names its bounds, preferring "midnight" and "noon".

The describer never guesses. A shape it cannot phrase exactly produces no label and the surface shows the raw expression instead, so a reader is never told a schedule the job does not keep: an evenly-spaced minute list is the same instants as the equivalent step and reads as one, but a list of hours names every time it fires rather than rounding to an interval it only covers part of the day with.

Payload to filter/action: `{ firedAt: <ISO timestamp> }`.

### Recurrence

```json
{
  "type": "recurrence",
  "rrule": "FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTH=5,6,7,8;BYHOUR=9;BYMINUTE=0",
  "timezone": "Europe/London"
}
```

An RFC 5545 RRULE, for the schedules cron cannot express. Cron can only say "these exact clock fields, every day" — it has no way to write "every 3rd Sunday, May through August" or any other nth-weekday / date-range pattern, because none of its five fields can mean "the 3rd occurrence" or "restricted to some months but not by exact date." RRULE is the same recurrence-rule standard iCal uses; the server enumerates it with the `rrule` npm package (`packages/server/src/jobs/recurrence.ts`).

`rrule` is the bare RRULE value string — no leading `RRULE:` label and no `DTSTART` line. `DTSTART` is deliberately not part of this trigger: the schedule's clock time lives in the rule itself (`BYHOUR`/`BYMINUTE`), and where enumeration _starts_ is a scheduler runtime concern, not stored state — nothing about a recurrence job should have to be rewritten as time passes.

`timezone` is **required**, unlike cron's optional/UTC-default zone — this is a new trigger type with no pre-existing jobs to keep byte-identical, so there is no back-compatibility reason to allow an implicit UTC default. `BYHOUR=9` in `Europe/London` means 9am local through a DST transition, the same reason cron's zone exists at all.

Unlike cron, which node-cron re-evaluates on its own wall-clock tick, RRULE has no built-in "call me at each occurrence" primitive. The server computes the next occurrence via `RRule.after(now)`, arms a single timer for it, and re-arms — from a fresh "now" — after every fire and immediately on every edit, so a change takes effect right away rather than after a restart. A rule with no future occurrences left (an `UNTIL` in the past, for example) is not silently inert: it is logged loudly, both to the server log and as a `dispatch-error` run-log entry naming the reason, so a job that will never fire again always leaves a trace.

Wherever a recurrence schedule is shown to a person, it is rendered as a natural-language label by one shared describer, the same contract cron's describer keeps: `FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTH=5,6,7,8;BYHOUR=9;BYMINUTE=0` reads "every 3rd Sunday, May through August at 9am". A shape it cannot phrase exactly — a `COUNT`/`UNTIL` bound, an `INTERVAL` other than 1, `BYMONTHDAY`, more than one weekday alongside `BYSETPOS`, and others — produces no label, and the surface shows the raw RRULE instead. Never a guess: "every 4 weeks" for a rule that actually stops after 6 occurrences is a lie about when it fires.

Payload to filter/action: `{ firedAt: <ISO timestamp> }` — same shape as cron's, for the same reason: a recurrence trigger carries no payload of its own, it just fires on its schedule.

### Webhook

A webhook job listens on an **address** (`§ Addresses` below) and keeps only its own conditions.

```json
{ "type": "webhook", "address": "todoist" }
```

The server exposes `POST /api/webhooks/<address id>` (GET and HEAD too; the body may be JSON, a form, or anything else, up to 25 MB). A job is checked by its address's `check`, which is data, so a new sender is a new preset and not new server code.

`check` is one of:

- `none`: URL secrecy only. Accept anything to that URL.
- `token`: a plain secret the sender puts in a header, a query parameter or a body field (`from: { in, name, key? }`, optional `prefix`, such as `Bearer `). Compared in constant time to the job's `secret`. Covers Home Assistant, GitLab and Telegram.
- `signature`: an HMAC of the request. `header` carries it; `hash` is `sha256`, `sha1` or `sha512`; `encoding` is `hex` or `base64`; `prefix` is text before the digest. `content` is the signed text, a template over `{body}`, `{timestamp}`, `{id}`, `{url}` and `{method}` (default `{body}`). `timestamp` (`{ source, unit }`) and `tolerance` (seconds) reject a stale request after the signature matches. `id` names the header the `{id}` comes from. `separator` splits a header that carries several signatures, and a `key=value` entry form (Stripe's `t=…,v1=…`) is read by naming the key. `secretFormat` says whether the secret is text or base64 and which prefix (`whsec_`) to strip.

`handshake` covers senders that verify the receiver first: `echo { when: { field, is }, value, reply }` answers a request (Slack's `url_verification`) with a value taken from it, after the check passes; `saveSecret { field }` stores the secret the sender offers (Notion's `verification_token`), before the check, while the address has none and its handshake window is open (§ Handshake window).

`preset` names the sender the check was copied from, for display and to default the chat key. The presets are GitHub, GitLab, Home Assistant, Linear, Notion, Slack, Standard Webhooks, Stripe, Svix, Telegram and Todoist; each was checked against the sender's own documentation and has a recorded real-format request in the server tests. The Home Assistant preset (`Authorization: Bearer <secret>`) is a convention, not something Home Assistant documents.

Security is server-side. The check passes before any chat is spawned.

The filter and a chat's `key` templates read `{ payload, now, headers }`. Headers are lower-cased; the header that carries the proof (the check's signature or token header, `authorization`, `proxy-authorization`, `cookie`) is removed. The sender of a `token` check sends the secret itself, so there it is masked (`••••`) wherever else it is, a body field the check reads included.

For high-volume sources (GitHub repos that fire on every push/comment), recommend the user configure the source itself to scope which events to send. Patch's filter is the second line of defence; the source's own scoping is the first.

#### Last request

Each address keeps the last request it accepted and the last it turned away (`<dataDir>/webhooks/<addressId>.received.json` and `.rejected.json`, overwritten, body kept to 256 KB). A rejection carries a code (`missing`, `mismatch`, `stale`, `malformed`, `no-secret`), and for a signature the received value and the signed text. The signature that was expected is never kept or logged: it is a valid one for whatever body the caller sent. Proof headers are shown as `••••`, and so is every secret of the address wherever the sender put it, plain or as JSON, a URL or a form writes it. A handshake that hands a secret over keeps no body. `GET /api/jobs/:id/webhooks` returns `{ webhooks, last }`. The editor shows it under "Last request" and uses it to offer the fields of a real request when choosing what makes one chat per item.

#### Addresses

An address is its own object, owned by the account: `name`, `preset` (the sender; it only pre-fills the check), `secret`, `check`, `handshake` and its URL `/api/webhooks/<id>`. It works for any sender. Any number of jobs listen on one (`GET /api/addresses`, `GET`/`PATCH /api/addresses/:id`; a change applies to every job on it). A create or patch body names an address (`{ type: "webhook", address }`) or sends the settings of a new one (`{ type: "webhook", addressName?, check, secret?, handshake?, preset? }`), which the server creates for the job; older clients send only the second form. An address's `secret` and `previousSecret` are not kept in its file: they are locked in the account folder's `webhook-secrets.json` under the account's secrets key, so they move with the account and a copy of the folder holds none. A file from a release that kept them in plain has them locked at the next start, and rewritten without them once the locked copy has been read back and matches. If it cannot be, the file stays as it is and the server logs an error. When the locked secrets cannot be read, a request to a signed address is answered 503 `secrets_unreadable`, never accepted unchecked.

One delivery fans out: every enabled job on the address whose own filter passes fires, so one request may fire several jobs. An address with no check can have only one listener, counting those on its groups (a second is refused, as is removing the check from an address with several, or putting an unchecked address in a group that would give it more). A request that fails the address's check is `401` and is written to the address's last-rejected file; an unknown address is `404`. Deleting a job keeps its address while other jobs use it; an address a job created for itself (the second body form) goes with its last job. An address made on its own, in Jobs → Webhooks or by `patch_webhook_create`, is `standalone` and stays until it is deleted. An address with no enabled job still takes requests: it checks and logs them and answers `200` with an empty `results`, because chats and the log read it too. Addresses are created and edited in the job editor, in Jobs → Webhooks, and by the webhook tools.

`POST /api/addresses { name, preset | bearer | check, groups? }` makes a standalone address and generates its secret (none for a check of `none`, or for a sender whose handshake saves it). Exactly one of `preset`, `bearer` (`Authorization: Bearer <secret>`) and `check` is given. The body may also carry `secret` (the sender's own, used instead of a generated one) and, with `check`, a `handshake`. `DELETE /api/addresses/:id` refuses while an ordinary job listens on the address, naming the jobs; subscriptions and watches on it are deleted with it, and the address's request log goes too. An address that has several jobs on it must have a check, as before, and that includes subscriptions.

#### Webhook groups

A group is a named set of addresses, like a label: an address can be in any number of groups ("Personal messages" and "All messages"), and a group holds any number of addresses. Groups are stored in `<dataDir>/webhook-groups.json` (`{ id, name, createdAt }`), and membership on the address as `groups: [groupId]`. Deleting a group leaves its addresses and ends every job and subscription on it. A job or subscription can listen on a group instead of one address, `{ "type": "webhook", "group": "<groupId>" }`; a request to any address in the group then reaches it, already checked by that address. The event a group listener sees is the address's payload with `webhook` (`{ id, name }`) added, so one filter can tell the senders apart.

`webhook` sits beside `payload`, not inside it, because a body is not always an object: a group listener's filter and message read `{ payload, headers, now, webhook: { id, name } }`, so `webhook.name = 'Phone'` picks one sender. A job on an address alone sees no `webhook`. A group job's request is checked, logged and answered by the address it came to; one request to an address in two groups reaches a job on each. Group names are unique, ignoring case; the chat tools name groups and webhooks by name (or id). `DELETE /api/webhook-groups/:id` ends every job and subscription on it and removes the group from its addresses. Membership is changed with `POST /api/webhook-groups/:id/addresses` and `.../addresses/remove`, or `PUT /api/addresses/:id/groups` for one address.

#### Request log

Every request to an address is logged, accepted or not: `<dataDir>/webhook-requests/<addressId>/<YYYY-MM-DD>.jsonl`, one line per request with `id`, `at`, `outcome` (`accepted`, `rejected`, `handshake`, `duplicate`), the rejection if any, method, headers (proof headers shown as `••••`; at most 100, names and values cut to 2 KB), body (to 256 KB) and `reached`: the jobs and chats whose filter passed. A request that no body could make right (no signature, id or time in its headers, a time out of tolerance, a wrong token outside the body, or an address with no secret that is not waiting to be sent one) is refused before its body is read. A rejected request is logged without its body (`body` empty, `bodyBytes` its real size, or 0 when it was not read), in a file of its own beside the day's (`<YYYY-MM-DD>.rejected.jsonl`), and the signed text and received signature of a rejected signature are cut to 4 KB. Lines older than the retention (default 30 days, `webhooks.requestRetentionDays` in server config) are removed daily, and an address whose log passes 32 MB loses its oldest requests, down to 16 MB, as the next one is written; its rejected ones have 4 MB of their own, so they push out none it accepted. An unknown address writes nothing. The log is read newest first, for one address or a whole group, with `filter` (JSONata over `{ payload, headers, now }`), `since`, `last` (the most recent N), or pages of `limit` (default 20, at most 100) and `cursor`; each read returns the total that match. Lists cut bodies to 2 KB; one request by id comes back in full. Secrets are masked in it as in the last request. Once, at its first start, a server writes the records an older one kept again, the last-request files included: they could hold a secret in the clear and, beside a rejected signature, the valid one. It takes those signatures out of its `server.log` too. No secret is changed.

A request's `id` is `r_` and a ULID, so its day is in it. Newest first means by arrival time, then id. `cursor` is opaque; it is the last request of the page before. `last` is at most 100, replaces `limit` and `cursor`, and returns no cursor. `since` is an ISO time or epoch milliseconds. A bad filter, cursor or time is a `400` saying which. The filter reads a JSON or form body as its fields and any other body as text; the proof headers (`••••`) are not in `headers`. A request whose address no longer exists is gone from the log with it. The sweep also runs at start.

`reached` lists, for each job whose filter passed, `{ jobId, name, chatId?, subscription?, status }` (`status` as in the response below); a request that reached nothing has an empty list. A log line that cannot be written is logged as an error and does not change the answer the sender gets.

The retention is `webhooks.requestRetentionDays` in the server's config, set with `PATCH_WEBHOOK_REQUEST_RETENTION_DAYS`; a value that is not a whole number of days stops the boot.

#### Secret rotation

Rotating an address's secret makes a new one and, if asked, keeps the old one valid for a while (`none`, `1h`, `24h`, `7d`) so the sender can be changed without losing requests. The address carries `previousSecret: { secret, until }` while the overlap lasts; a request that fails the check with the new secret is tried against the old one until `until`. "End now" removes it. A handshake that saves a secret never touches `previousSecret`.

`POST /api/addresses/:id/rotate-secret { keepOldFor?: 'none' | '1h' | '24h' | '7d' }` returns `{ address, secret }` (the new secret; `none` is the default and also ends any overlap still running). `POST /api/addresses/:id/end-previous-secret` is "End now". An address with no check has no secret to rotate and refuses. Rotating again replaces `previousSecret` with the secret just replaced; the one before it stops working.

#### Handshake window

A `saveSecret` handshake sets the secret of an address that has none, so it is taken only for 15 minutes from when the address is created with that handshake, or from when it is re-armed. The address carries `handshakeUntil` (epoch ms) while it waits. The first secret offered inside the window is saved and ends the window; a second offer is then an ordinary request and fails the check. Whoever posts first sets the secret, so it does not count as a person's change: a job the address reaches goes back to Always ask (§ Outside content) until a person changes it. An offer outside the window is answered 401, kept as the address's last rejection and logged with the code `handshake-closed`. Setting a handshake on an existing address does not open the window, and setting or clearing the secret by hand ends it.

`POST /api/addresses/:id/arm-handshake` drops the secret (and any previous secret) and opens the window again; it returns the address. It is for an app a person drives, or an agent a person approves (`10-auth.md` § Callers); a `terminal` credential is answered 403 `needs_person`, and a chat's webhook tools have no such operation. An agent's request follows Agent access. Making a webhook that waits for its secret, alone or on a job, follows the same rule. The address must have a `saveSecret` handshake (400 otherwise).

#### Replay

An address remembers the deliveries it has taken, so one sent again is not taken twice. It can when its check is a signature that covers a `{timestamp}` and sets a `tolerance`: a delivery is then named by the sender's `{id}` when the signature covers one (so the sender's own retry of an event is the same delivery), otherwise by its timestamp and body, with its method and URL only when the signature covers them (`{method}`, `{url}`: an unsigned value could be changed to make a copy look new), and it is remembered until the check would refuse it as stale (its timestamp plus the tolerance). A request that passes the check and names a delivery still remembered is answered 200 `{ "status": "duplicate" }`, logged with the outcome `duplicate`, and reaches no job or chat.

Any other check (a token, a signature with no signed timestamp or no tolerance, `none`) has nothing that ends a delivery's life, so a copy of a genuine request is taken as another genuine request. This is not hidden: a webhook is described with `replay: "remembered" | "undetectable"` (`patch_webhook_get`, `patch_webhooks`).

The memory is `<dataDir>/webhook-deliveries/<addressId>.jsonl`, one line per delivery, read when the address is first used after a start. Nothing sweeps it: each write drops what has run out, and the file is rewritten without those lines once they outnumber the ones still held. An address holds at most 10,000 deliveries at once; past that a new one is answered 503 and logged as rejected with the code `replay-memory-full`, never taken unremembered. The file goes with the address.

Response is the per-job outcome list: `{ "results": [ { "jobId": "j_...", "status": "sent" | "buffered" | "queued" | "refused" | "filter-rejected" | "filter-error", "fireId"?: "..." } ] }`.

#### Event text

A chat spawned or continued by a webhook gets the event JSON appended to its prompt, cut at 20,000 characters with a note saying how much was left out.

#### Older jobs

Jobs written with `scheme` are translated on read and on create/patch (none, bearer, hmac-sha256, github, stripe, todoist). On load, a stored webhook job that still carries its settings inline is moved onto an address, once, with the jobs backed up first and the write atomic: jobs on the shared URL (`shared`, or the old `todoist` scheme) share one address named after the sender (`todoist` keeps `/api/webhooks/todoist`) with their existing secret and check; every other webhook job gets its own address under its job id, so `/api/webhooks/<jobId>` keeps working. Shared jobs whose settings differ do not share. A stored `tap` job (a trigger since removed) is read as a disabled webhook with `problem` set to "This job listened to another job's webhook, which Patch no longer supports. Give it its own webhook." It cannot be enabled until its trigger is rewritten.

### Follows

A `follows` trigger — `{ type: 'follows', jobId, on? }` — fires the job when another job's run settles. `on: 'success'` (the default, absent) fires only after a run that settled `ok`; `on: 'any'` also fires after `dispatch-error`. "Settles" is the moment the followed job's run entry is written, so for a `script` action it is when the command finishes and for `spawn`/`message` it is when the host confirms the chat.

- The followed job must exist at write time, and a job may not follow itself directly or through a chain; both are refused with a validation error on `trigger.jobId`.
- A disabled or archived follower does not fire. The follower's own filter, gate, window and concurrency apply as for any trigger; the filter payload is `{ followedJobId, status, chatId? }`.
- Its run entries carry `trigger: 'follows'`.

## Chat watches

A chat watch is an ordinary job with two extra fields, which let a chat own it:

- `ownerChatId` — the chat it belongs to. The server deletes the job when that chat is archived or deleted.
- `expiresAt` — epoch ms. The server deletes the job once that time has passed, whatever else is true of it.

Both are optional on any job, so absent means the job outlives every chat as before. A server sweep (every 30 seconds) enforces them against the chat registry's mirrored status. A chat the registry has no row for is left alone, since the mirror is empty after a restart until each host re-announces its chats.

The chat sets one up with `patch_watch_webhook` (`06-threads-manager-speakers.md` § Cross-chat tools): it creates a new webhook job (a `token` check on `Authorization: Bearer`, with a generated secret) whose `message` action delivers into the calling chat with the payload. `filter` and an end time (`until` or `for`) are optional. `patch_watch_webhook_list` and `patch_watch_webhook_cancel` list and end the calling chat's own watches; a watch of another chat is reported as not found. A watch opens an address anyone can post to and asks nobody, so a chat that holds 20 watches and subscriptions is refused another with a new address until one ends; a subscription on a webhook that exists is not held to this. Watches show in the Jobs view like any job.

## Subscriptions

A subscription is how a chat waits for a webhook it does not own: a chat watch on an existing address or group, with no end time. It is a job with `ownerChatId`, a `webhook` trigger naming an address or a group, a filter, and a `message` action into the chat with the payload. Its `name` is the one line the chat gives for what it is waiting for ("Delivery updates from Royal Mail, Evri, DPD and Amazon"), shown on the chat's Subscribed row and on each request it delivers. It ends when the chat unsubscribes, or is archived or deleted. While it lasts the chat is waiting, not finished: it counts among the chat's watches wherever the server says what a chat has in flight (`patch_list_chats`, `patch_peek`, the answer to an archive, an app's item). `patch_subscribe`, `patch_subscription_update`, `patch_subscriptions` and `patch_unsubscribe` manage the calling chat's own (§ Webhook tools).

A delivery is a `chat.input` to the chat's host, sent through the server's message queue (`04-chats-and-folders.md` § Message queueing): the queue holds it while the host is away, delivers it in order and keeps it until the host acknowledges it. A subscription has no buffer, cap or resend of its own.

A subscription or watch is held to the fire budget a job has by default (§ Fire budget): 120 requests delivered in a rolling hour, counted on its record so a restart keeps it; filtered-out requests do not count. The request that would pass it is not delivered: the subscription ends, its chat is told once in words that begin `fire budget reached`, and the request log shows `budget-reached`.

A delivery shows in the chat as an inbound row from the webhook, marked Automatic, with the subscription's line as its summary; the payload is shown only when the row is opened.

The delivery says what it is, so no surface reads the message's text to find out. The dispatcher puts `webhook: { sender, line }` on the `job` source of the `chat.input` for a subscription, or a `patch_watch_webhook` watch, delivering a request (`sender` is the webhook that took it, `line` the subscription's line or the watch's name); every such request carries `webhook: { id, name }` beside its payload, so a subscription on one webhook names the sender as a group's does. The host writes the turn as a `trigger` line with source `job` (as before) and a `webhook: { sender, line }` field. It keeps `jobTrigger`, so the message is still a job fire. The row reads "<Sender> webhook", Automatic, summary the line, and opens to the payload. The row is the same after the chat unsubscribes.

## Outside content

A run started by webhook text (a webhook job, a chat watch or a subscription: a `job` source with a `mark`) is **restricted** unless a person has set that job or subscription to Use my settings. The row is `Agent access` on its page: Always ask, where every one starts, or Use my settings, with a link to Settings → Agent access. While the account is on Use my settings the row shows that and cannot be changed. The account's Work started by webhooks (`outsideContent`, Always ask or Use my settings, starting on Always ask) is the default for every job and subscription: on Use my settings no run is restricted, the server sends each without any mark it was stored with, and asks about a turn already restricted only what it would ask of any other. A host keeps the marks it holds itself and lets none of them hold while it is set, from the next turn on, so going back to Always ask restores them. A chat created restricted keeps its folder's hooks, servers and allow rules out either way. The host has one definition of restricted (`packages/host/src/chat/restriction.ts`):

- The turn never runs in bypass mode: it runs in Auto. A stricter mode stays.
- On Claude Code, its tool calls may name nothing in the Patch home but its folder's attachments and its own folders (`10-auth.md` § The authority of a turn, with what that cannot see).
- It asks a person before it uses the signed-in browser on a site, once for the turn, and `patch_browser_state` asks every time, for its own open sites too (`02-host.md` § Browser). A signed-out tab it opens is free, and reaches the public internet only.
- It asks a person about every use of the computer's screen, mouse and keyboard, one call at a time, whatever that computer's screen mode (`02-host.md` § Screen control).
- It asks about everything in Patch outside its own work's few free things, reads included, whatever the account's settings (`10-auth.md` § Agent access).
- It asks before a notification that is spoken or opens a link, before `patch_watch_webhook` or a job with a webhook of its own, either of which gives it an address that wakes the chat, before `patch_report`, and before a picture of the Patch app for a Pad. A plain notification, which opens the chat, and the chat's own Pads ask nothing.
- A chat the run creates loads none of its folder's hooks, `.mcp.json` servers or allow rules, for as long as it exists, and neither does a chat it spawns. Its `CLAUDE.md` files, rules, skills and commands, Patch's tools and the user's own settings are loaded (the folder's own only where it is trusted, `04-chats-and-folders.md` § Folder trust). Skills and commands are listed to the model as `repo:<name>`; project agents and other project settings are not loaded. A provider that cannot keep the folder's settings out (anything but Claude Code) refuses to create the chat.
- A delivery into an existing chat changes only that turn's mode. It waits for the running turn instead of joining it, and has an agent process of its own, resumed from the same session and replaced again when the restriction lifts. A person's message sent now ends it rather than wait for it.
- The restriction outlasts the restricted turn: it holds on that branch until the next prompted turn that is not restricted begins. A turn the agent opens by itself (a background task of its own finished) inherits it. What the turn left running, a `patch_watch` command or a process of its shell, is restricted for as long as it runs, also after the restriction lifts and after a reboot runs it again: the token it calls the host with says so (§ Control IPC in `02-host.md`), and whatever such a call sends, starts or schedules is marked. A watch never runs in the chat's bypass mode. A message that arrives during such a turn waits for its end instead of joining it, unless it is sent now. After a host restart this is read from the branch's ledger.
- A person's new message lifts it, as does a message whose sender keeps its own mark and has none (a job, another chat, a wake, a goal). Any other message is as restricted as the chat it lands in: one from a view, page, pad or MCP app (§ What a restricted chat sends or schedules), how a call ended, a session rotation, the Manager's finished-chat notes, and a person's retry.
- Its agent process has a config dir of its own, with a copy of the user's settings, skills, commands, plugins and instructions, so nothing it writes there (memories included) is loaded by an unrestricted one or joins the account's memories. Only the conversation is shared (`02-host.md` § Claude Code settings).
- Its agent process loads no change to settings, plugins or skills while it runs, since it can write its own config dir.
- What it changes of a folder's own hooks, servers or allow rules is loaded by no process started later, until a person trusts the folder again (`04-chats-and-folders.md` § Folder trust, with what that does not cover).
- A tool call names its chat and not its branch, so what a chat sends or schedules is marked while its active branch, or any branch with a process, is restricted.

The grant (`outsideAccess`: `granted`, or `upgrade` for those that existed when restriction arrived, which all kept what they could do) is stored on a subscription's record, and for a job in `outside-access.json` beside the job files, never in the job file, so that a server from before the grant still loads the job. A grant holds only while the job or subscription is what was granted: one changed by another server or by hand has none, a deleted one's grant goes with it, and what has no grant on record is restricted. Only `PUT /api/jobs/:id/outside-access` `{ full }` sets it (`full` is Use my settings), and only from an app a person drives, the `job` level on a card, or an agent a person approves (`10-auth.md` § Agent access); a terminal or a host is refused with `needs_person`. Anyone else also drops it by changing any job field but those that only file, pause, schedule or limit the job (so the name, which labels its fires, the action, trigger, filter, gate, autonomy prompt, queueing and any field added later drop it), or a subscription's filter or line; by putting an address into a group it listens on; or by changing the name, check, secret or handshake of an address whose requests reach it, rotation and address settings sent in a job's trigger included. Existing secrets are shown only to a person (§ Agents and webhooks), since whoever holds one can send what a granted job acts on.

A server from before `restricted` does not load a job or subscription that says it, so it does not run it at all, and it returns at the next upgrade. So that the older server cannot delete its address with another listener, an address a restricted job or subscription listens on is kept when its last listener goes.

The server states the grant on each run as it leaves (`source.access: 'full'`). A host below wire protocol 21 would ignore the restriction, so it is never handed a restricted run: the run fails with an error saying to update the host.

Each request of a restricted turn stays until it is answered, as any does, and its card offers `this chat` and, on a run of a job that carries no mark of its own, `this job` (`10-auth.md` § Asking a person).

### What a restricted chat sends or schedules

The restriction follows the work. A chat created restricted, or a restricted turn, marks what it sends or schedules `restricted`, and the turn that starts has the permission mode above. The mark is stored with the queued message or record, so it survives a restart, and nothing removes it.

- `patch_send_to` and a voice call's send, held, queued or waking an archived chat; a goal sent with it, and that goal's later turns.
- A goal or loop a person sets is theirs: the turn before it does not mark it.
- Wakes and loops, background task deliveries, goals and the todo list (set by an agent with a tool or over REST; a person's own are not marked by the turn before them), a subagent's follow-up and report, and a hook's resubmit. In a chat created restricted, every turn Patch starts.
- A side branch's conclusion sent back to its parent: the turn that carries it is restricted, even when a person's message starts it (`04-chats-and-folders.md` § Send back).
- A decision card: its answer starts restricted work, though a person gives it and whenever they do.
- A view, page, pad or MCP app: once a restricted turn wrote it, or the data file its page shows, what it sends starts restricted work, whoever presses Send and whenever. An ordinary turn that writes a view, page or pad again whole ends that. An app goes by its tool, so a call from a restricted turn marks that tool's panels in the chat for good. The host keeps this in the chat's meta (`packages/host/src/chat/panels.ts`); a panel from before it did is not marked.
- A notification's quick replies: the text is the agent's, so tapping one starts restricted work. What a person types into Reply is their own.
- A voice call's hand-offs: the voice agent writes them, from what the chat read as well as what the user said.
- Webhook watches and subscriptions set up or changed: their deliveries are restricted even when the subscription is on Use my settings, though not when the account is.
- Jobs created or edited: the job keeps `restricted` for good, and every run is restricted even when the job is on Use my settings, though not when the account is. A script action or a gate runs a command with no turn to hold back, so a person is asked for such a job each time.

A host below wire protocol 21 does not read the mark, so it is never handed marked work: the send or run fails with an error saying to update it.

Not marked: a person's own new messages; what the `patch` CLI does with a person's sign-in to the server. In a chat the CLI calls the host socket as that chat, so an agent gets there only by using the person's credential, which is refused to a tool call that names it but which an unsandboxed agent can still reach by hiding the path (`10-auth.md` § The authority of a turn).

## Agents and webhooks

Any chat can list webhooks and groups and read one's settings, which a restricted turn asks about, since they say the address its sender posts to. It can list its own subscriptions, which name the webhook without its address, and end them. Reading what a webhook received, subscribing or changing a subscription, showing a secret, and creating, changing or deleting webhooks and groups are held to Agent access (`10-auth.md` § Agent access). A subscription is made once a person allows it, and the card shows the webhook, the filter and the chat's line.

Signatures and secrets in kept requests are a person's only: for anyone else, an agent a person approved included, they are dropped or masked as the request is read, and a handshake that hands a secret over shows no body.

## Webhook tools

Every chat has: `patch_webhooks`, `patch_webhook_get`, `patch_webhook_create`, `patch_webhook_update`, `patch_webhook_rotate_secret`, `patch_webhook_end_previous_secret`, `patch_webhook_delete`; `patch_webhook_groups`, `patch_webhook_group_create`, `patch_webhook_group_rename`, `patch_webhook_group_delete`, `patch_webhook_group_add`, `patch_webhook_group_remove`; `patch_webhook_requests`, `patch_webhook_request`; and the subscription tools above. `patch_watch_webhook` stays: it makes a new address for one chat, where a subscription listens on one that exists.

The sender of `patch_webhook_create` and `patch_webhook_update` is a preset, `bearer`, `none` or `other`. `other` means the caller supplies the check: `check` is required with it, and `check` and `handshake` (the `WebhookCheck` and `WebhookHandshake` shapes) are valid only with it; `handshake: null` on an update removes one. There is no default check for `other`. `secret` is the sender's own secret for a sender that makes it itself (Stripe's `whsec_…`); omitted, Patch generates one, except for `none`, which has none, and for a handshake that saves the secret. `patch_webhook_get` returns the check, the handshake and the last request turned away (when, the reason code and the field it is about), and the existing secret only with `show_secret`, which a person must allow. A chat is otherwise given a secret only when it creates a webhook or rotates its secret. `patch_webhook_request` gives a rejected request's reason the same way. The request log keeps the signature received and the text signed in a `signature` field on a rejected request, which only a person's app is given. No secret is written to the log: the address's secrets, and one a handshake hands over, are masked wherever the request carried them. Over HTTP too, a terminal, host or agent is given no existing secret. A webhook is also described with `replay` (§ Replay) and, while its handshake window is open, `handshakeUntil`. No tool re-arms a handshake (§ Handshake window).

### Telling the chat

Anything that ends or changes a subscription without the chat asking is said to the chat, in a short plain message delivered as a chat input from the server (held while the chat's host is away, as a subscription's own deliveries are): deleting a webhook or a group says which subscription (or watch) ended and that the webhook or group was deleted. This holds whoever did it, the user or another chat. A chat whose host the server does not know is logged as an error and the change still stands.

## Filter

Optional JSONata expression applied to the trigger payload. Returns truthy → action fires. Returns falsy → action skipped (logged as `filter rejected`, not a run).

A filter is evaluated in a process of its own, one at a time, bounded to 500 ms and 64 MB, so none can stop the server. One that runs past either is stopped and is a filter error saying which; so is one that arrives while 1000 already wait for the same filter. Filters take turns, so one that a sender's payload makes slow holds another up by one evaluation at most.

```json
"filter": "payload.action = 'closed' and payload.pull_request.merged = true and payload.pull_request.base.ref = 'main'"
```

Filter is agent-generated. The user describes what they want in natural language; the agent generates the JSONata at setup time and stores it on the trigger. At fire time the server evaluates the stored JSONata in microseconds with no LLM call. This handles the firehose: a busy GitHub repo can fire 40k events/day; the filter rejects most of them server-side before any chat is spawned.

JSONata is shown in the UI for inspection; humans rarely edit it directly. It is declarative, purpose-built for JSON, and has no code-exec surface.

The root object every trigger type's filter runs against is `{ payload, now }` — `payload` is the trigger-specific data (`{ firedAt }` for cron/recurrence, the raw body for webhook/todoist), and `now` is a plain ISO 8601 field carrying this fire's instant, present identically on every trigger type. `now` is what makes `filter` the one generic way to express a date-bounded condition — "every Friday, starting 1 May 2027" is a plain recurrence trigger plus `filter: "now >= \"2027-05-01T00:00:00.000Z\""`, no bespoke start-date field needed, and it composes with a stop date the same way (`now <= "..."`) or with any other condition via `and`.

`now` is deliberately a plain field rather than a function call (`$now()`, a JSONata built-in that would work identically at evaluation time): the web Jobs editor's Starts/Stops widget round-trips a filter through `react-querybuilder`'s `parseJSONata`/`formatQuery`, whose grammar understands `field op value` but not an arbitrary expression on the left — `$now() >= "..."` parses back to an empty rule set, silently unrecognised, and quoting it as a field name (`` `$now()` ``) parses but evaluates to `undefined` (a literal, nonexistent field lookup, not the current time) — both dead ends for a structured editor. A plain `now` field has neither problem and is exactly as valid a comparison target as `payload.foo`.

A payload-bearing filter only makes sense for payload-bearing triggers (webhook / todoist) — cron and recurrence triggers carry only `{ firedAt }` in their payload, nothing meaningful to compare against beyond `now`. The web editor therefore hides the raw JSONata Filter group for cron and recurrence triggers, but the Starts/Stops widget (built on `now`, not `payload`) is offered on every trigger type, cron and recurrence included, since a date bound is meaningful everywhere a schedule is (`14-design-web.md` § Jobs view).

## Gate

Optional shell command that decides whether a fire proceeds at all.

```json
"gate": { "hostId": "d_abc", "folder": "/path", "command": "…", "timeoutMs": 30000 }
```

`filter` asks a question of the trigger's **payload**; a gate asks one of the **world** — is there a new photo, is the watcher due, is the desktop even awake, has the queue got anything in it. Both sit in the same place in the pipeline and do the same job: turn a fire away before it costs an agent turn. So a gate is a sibling of `filter`, not part of the action, and it composes with all four action types: a gated `spawn`, `message`, `continue` or `script` is the ordinary one with a precondition in front of it. Null/absent → every fire that passed the filter runs its action.

A gate is written for the cron watcher whose honest cadence is every few minutes and whose answer is almost always "nothing to do". A filter cannot help there — a cron payload is `{ firedAt }` and carries nothing to judge — so before gates the only ways to write such a job were to pay a model on every tick to discover there was nothing, or to run it hourly and be late.

It replaces a shape that was worse: a `script` action that decided **and then spawned**, shelling out to `patch chats spawn` when it found work. That script had to carry the prompt, the skill, the model, the folder and its own "don't start a second one" check, none of which a reader could change from the job — and the chat it made was not the job's action, so none of the job's machinery reached it. No `chat.spawned` came back through the server, so the run row had no chat to link. No concurrency slot was taken, so the script needed a hand-rolled is-the-last-one-still-running check against a state file on the host. `startArchived` and `notifyOnComplete` described a chat the job never created. A gate gives the decision back to the script and the work back to the job: the command decides, the action spawns, and everything a job knows how to do applies again.

Like a `script` action's `command`, a gate's **is the script, not a path to one** — a multi-line body handed to the host's shell verbatim. That is deliberate: a gate kept in a file outside Patch is a decision nobody can read or change from the app that runs it, and every surface renders this field as a code editor for that reason. It runs on the host it names, in the folder it names, as the host's user.

### The exit code is the verdict

| exit          | verdict   | what it must print            | recorded as               |
| ------------- | --------- | ----------------------------- | ------------------------- |
| `0`           | **run**   | its verdict, on stdout        | the row the action writes |
| `1`           | **hold**  | the reason it held, on stdout | `gate-held`               |
| anything else | **fault** | what broke, on stderr         | `gate-error`              |

`grep`'s convention, for `grep`'s reason: the ordinary "no" is not an error.

**An `exit 1` with nothing on stdout is a FAULT, not a hold.** That rule is load-bearing. A deliberate hold always has a reason, and that reason is the entire value of the row it writes. But 1 is also the code a half-written gate dies with — a `curl` that cannot connect, a failing `[ ]`, a Python traceback, almost anything under `set -e`. Reading a bare 1 as a hold is how a gate that broke on Tuesday reads as a quiet week, which is the exact failure this mechanism exists to make impossible. Accidents print to stderr or print nothing; deliberate holds print their reason. So saying nothing is the fault.

A gate that cannot be **asked** is a fault too, never a hold: a gate whose host is offline records `gate-error` and the fire is not dispatched. It is deliberately not `buffered` the way an action to an offline host is — replaying a gate when the host comes back would be answering "is this due?" hours after it was asked. A gate killed on its timeout, or one that could not start, has not said hold either; it has said nothing, and there is **no fallback in either direction**. An unreadable gate is never assumed to mean run (that spends money on a broken signal) and never assumed to mean hold (that stops the job silently for ever).

So a gate is written with its holds explicit and its faults loud:

```bash
set -euo pipefail
if [ "$(TZ=Europe/London date +%-H)" -ge 23 ]; then
  echo "quiet hours — holding"        # stdout + exit 1  = a deliberate no
  exit 1
fi
STATE=$(curl -s -m 10 "$OBSERVER/state") || STATE=''
if [ -z "$STATE" ]; then
  echo "observer unreachable" >&2     # stderr + exit 3  = the gate is broken
  exit 3
fi
echo "due — running"                  # stdout + exit 0  = the action fires
```

### A passing gate's stdout is the action's input

A fire the gate let through renders its prompt against `{{gate.stdout}}` — everything the gate printed, trimmed — and `{{gate.verdict}}`, its last line, alongside the trigger's own `{{payload.…}}`. A skill-only action, which is handed the trigger envelope as JSON, gets the same two fields inside it without anyone writing a template.

This is the point of splitting the job in two rather than merely the price of it. The gate is the half that has already looked at the world: it knows that eleven photos arrived, that Screwfix crossed its delivery threshold at £61.40, that this is the 21:00 audit and not an ordinary tick. Before this it could only write that on the run row, where nothing but a person ever reads it, and the agent it started opened on an empty prompt and paid a model to go and find out again what a shell script had established a second earlier. The script does the cheap deterministic half; the model starts from its answer.

**Stdout only, never stderr.** The gate contract already says stdout is what a gate meant to say and stderr is where its accidents land, and that division is exactly what makes stdout safe to feed a model. A Python traceback read as a briefing is worse than no briefing: it is a confidently wrong agent.

It changes nothing about the verdict. A gate that holds still starts nothing, so there is nothing for its stdout to be the input to — the reason it prints is for the run row, as it always was.

`timeoutMs` is optional; without one a gate gets 60 seconds (`GATE_DEFAULT_TIMEOUT_MS`), and the ceiling is 10 minutes as for a `script` action. Gates are meant to be quick — a gate is asking about **now**, so one that has to think for minutes is answering a question that has moved on. A gate asks about now, so one in flight when the server restarts is never answered afterwards, and its fire never runs. A scheduled fire (cron, recurrence) simply asks again at its next tick. A webhook, follows or manual fire has no next tick, so the server keeps a small record of each gate it has in flight (`<dataDir>/gates/`, removed when the gate answers or times out) and, starting up, writes a `gate-error` row for each one left: "the server restarted while the check was running, so the fire did not start". The host's answer, if it still arrives, is ignored. A gate sees at most the last 4000 characters of each stream (`SCRIPT_ACTION_OUTPUT_LIMIT`, the host's cap on any command a job runs), so `{{gate.stdout}}` is at most that long. A gate whose host has not answered within its timeout plus the host answer window (20 seconds) is a fault: it records `gate-error` and the fire is not dispatched.

### What a gate writes down

Every verdict writes a fact, because a gate that decided is as much a fact as a fire that ran.

A **hold** writes one `gate-held` run carrying the gate's exit code and its reason as the row's output. A **fault** writes one `gate-error` run carrying the code, whatever both streams said, and an `error` naming what went wrong — including, for the bare `exit 1`, that a hold must say why. A fire the gate **let through** writes no row of its own: it goes on to be an ordinary fire, and the gate's own words become the output of the row its action writes. So one fire stays one row, and opening it shows both why the fire was allowed and what it then did.

`gate-held` and `gate-error` are deliberately different statuses because they are different facts and only one of them is news. Held is the gate **working** — on a five-minute watcher nearly every fire is held, and the count of holds is the proof that the gate is alive and deciding. `gate-error` is the gate **broken**, and it has to stand out from the hundreds of holds around it.

That is also why a job's Recent runs panel treats them differently. Holds are **collapsed by default** — a panel 280 holds deep is a panel in which the launch you came to find is not on screen — but collapsed is not buried: the toggle is **counted** ("Show 47 held"), so the count itself says the gate is alive, and one click shows every hold with the reason it gave. A job whose every recent fire was held says so in words rather than reading as a job with no runs. `gate-error` is never collapsed: a watcher whose gate has broken is the one thing that must never need a click to notice.

A gate that cannot be **sent** at all (the link to the host refuses the request) is a `gate-error` at once, not a question left to time out. A gate that is asked and then passes is followed by one more look: the server reads the job again by id, and a job that was deleted, switched off, archived or edited in what it runs (name, action, filter, gate, queueing, autonomy prompt) while the gate was running does not start. A deleted job writes nothing but a log line; the others write a `gate-held` row saying so. A manual run keeps its snapshot, a draft included, and is never second-guessed. A fire that passes its gate and then fails to start leaves a `dispatch-error` row, never silence.

A **scheduled** fire (cron or recurrence) of a job with a gate, when the job is already at its run limit (`concurrency`, or `queueing` in `queue` mode, counted per key), is skipped: no gate is asked, nothing is queued, and a `gate-held` row says the job was already running as many fires as it allows. It spends no fire budget. A key that needs the gate's own output (`{{gate.…}}`) cannot be known before asking, so such a fire asks as normal. A job without a gate, and a webhook, follows or manual fire, queue exactly as before.

A gate does **not** hold the job's concurrency slot. It takes no slot, writes no queue entry and leaves no pending record — a held fire must cost exactly one cheap command and leave nothing behind. The slot is taken only once the gate has let the fire through, at which point the fire queues, buffers and counts exactly as an ungated one does.

### Testing a gate

`POST /api/jobs/gate-test` with `{ gate }` (a `JobGate`, for a job that may not be saved) asks the gate's host to run it once and answers `{ result, reason?, exitCode, stdout }`: `run` for exit 0, `skip` for exit 1 with a printed reason (`reason`), and `broken` for everything else, with `reason` saying why, a host that is offline or never answers included. It is the same request, the same reading of the answer and the same time limit as a real fire. It writes no run row, takes no action and spends no fire budget. The route is open to exactly those who may run a job draft (`POST /api/jobs/:id/run`), so the voice app is refused. `patch jobs test-gate` and `patch jobs run` on a host's own computer ask over the host link instead, as creating a job does: a chat's check is held to what that chat may write into a job, a chat runs only a job it may change, and a restricted chat is refused both.

Because a gate is a top-level field it is version-sensitive on the **write** path, exactly as `CronTrigger.timezone` is: `patch jobs create` / `patch jobs update` name their fields explicitly (only `action` travels as an opaque blob), so an agent on a host older than the field cannot set a gate. Reading one is safe everywhere, and the web and phone editors write to the server's REST directly, so neither is affected.

## Action

Each job has one action; pick `spawn`, `message`, `continue`, or `script`. These are scheduler verbs that fire when the trigger matches — and when the job has a `gate`, when the gate has let the fire through (§ Gate).

```json
{ "type": "spawn",   "hostId": "d_abc", "folder": "/path", "skill": "bus-watch" }
{ "type": "spawn",   "hostId": "d_abc", "folder": "/path", "prompt": "..." }
{ "type": "message", "chatId": "c_abc",                      "skill": "bus-watch" }
{ "type": "message", "chatId": "c_abc",                      "prompt": "..." }
{ "type": "continue", "hostId": "d_abc", "folder": "/path", "skill": "bus-watch" }
{ "type": "continue", "hostId": "d_abc", "folder": "/path", "prompt": "..." }
```

A folder-addressed action carries both `hostId` and `folder`, stored with the
job, so a job fires on the host it was written for at the path it was written for.
Both are required: a folder path means nothing without the host it is on, and
there is no host-wide directory a job could fall back to. An action saved without
either is rejected at the API, and every surface's job editor blocks the save with a
message saying so (`14-design-web.md` § Jobs view, `15-design-mobile.md`
§ Job editor).

An action may also store a `model`, named from the catalogue of the host the action
runs on; without one the spawned chat takes that host's last-used model. A `message`
action takes host, folder and model from the chat it delivers into. On a `continue`
action the model applies to the fire that creates the durable chat, and a later fire
into a chat running on a different model first switches it (`04-chats-and-folders.md`
§ Model) so its turn runs on the job's stored model: editing the model reaches the
chats the job already owns, not only the next one it creates.

A `spawn` or `continue` action may also store a `permissionMode`, one of the modes in
`02-host.md` § Permission mode, stamped onto the chat it creates. Without one the
chat is created under `auto` rather than the host default: a job's mode is decided by
the job, not by whichever host it lands on, so raising a host's default to a
blocking mode for the person sitting at it cannot silently stall every unattended
job running there.

Firing at an offline host keeps the fire in `<dataDir>/fires/`, waiting on that host and
released when it reconnects, bounded as in `12-error-and-offline.md` § Cron fires while a
host is down. The run log names the host and shows the run as pending.

What a fire sends is decided when it is sent, from what is true then. A `continue` fire
messages its chat if the server's chat list has it, or a spawn of it is already on its
way, and otherwise creates it; one whose host has not yet reported its chats waits for
the report. A host that does not answer within twenty seconds (a window that does not run
while the host is away) leaves a `dispatch-error` row; the fire is not sent again, since
the host's inbox already delivers what it was sent until the host acknowledges it. A
`continue` fire into a chat the host no longer has, which the server's list still shows,
is refused by the host (`chat_not_found`) and sent again as the creation of that chat: same
chat id and record, a new session. A `message` fire has nothing to create its chat from, so
there the refusal is a `dispatch-error`.

Two axes: where (`spawn` a new chat, `message` an existing one, or `continue` a persistent one) and what (run a `skill`, a `prompt`, or a `skill` driven by a `prompt`). Every combination is valid; the only rule is that an action carries at least one of `skill` / `prompt`.

### `script` — a fire with no chat

```json
{ "type": "script", "hostId": "d_abc", "folder": "/path", "command": "scripts/tick.sh" }
```

The three actions above all cost an agent turn. A job that mostly finds nothing to do
— poll an API, notice a file, check a queue — therefore pays a model to discover that,
every fire, forever; the honest cadence for such a job (every five minutes) is exactly
the cadence that makes the cost absurd, so it gets written as an hourly job that is
late instead, or it gets written outside Patch as a system cron and is lost.

A `script` action runs a **command** on the host it names, in the folder it names, and
records its exit code and output tail on the job's runs. There is no chat and no model
anywhere in the path. It is the one action carrying neither `skill` nor `prompt`, because
there is no first user turn to deliver: a fire with no chat has nothing to say anything to.

A `script` action is for the tick whose **whole job** is the command — prune the images,
rotate the log, push the metric. It is **not** the way to write a watcher that sometimes
needs an agent: a script that decides and then shells out to `patch chats spawn` starts a
chat the job does not own, so nothing the job knows how to do applies to it (§ Gate names
what is lost). Put the decision in a `gate` and the work in the action instead. Where a
`script` action does announce a chat it started, it says so with a `patch:chat <chatId>`
line on stdout and the server lifts that onto the run row — the mechanism a gated job has
no need of, because its chat is its action's.

The command runs through the host's login shell as the host's user. `timeoutMs`
(default 60s, ceiling 10 minutes) kills it and records the fire failed — a hung
command must not hold the job's concurrency slot, which a `script` fire frees when its
result arrives rather than when a chat goes idle. A folder that does not exist on that
host fails the fire and says so; it is never run somewhere else instead. The command
outlives a host restart: the restarted host picks it up and reports its result, and one
that died with the machine is reported as interrupted rather than lost or re-run
(`02-host.md` § Host restarts). The server keeps each `script` fire under
`<dataDir>/fires/` until its result arrives, so a result that comes after the
server stopped waiting (the host was down past the window) or after a server restart
is still recorded against the fire (§ Logs). A fire no host has answered in 30 days
is given up on.

A run entry for a `script` fire carries `exitCode` and an `output` tail (4000
characters per stream, tail kept), and a `chatId` only where the command announced one, so
the runs ARE the record. A non-zero exit is a `dispatch-error`, not a quiet `ok` — note
that this is the opposite of a **gate**'s reading of the same code, where `1` is an
ordinary "no" (§ Gate): an action is doing the work and a non-zero exit means the work
failed, where a gate is answering a question and "no" is half the answers it has.

`spawn` creates a fresh blank chat in `folder` on `hostId`, so each fire is independent. Spawned chats open in the active inbox like any other chat; the action's optional `startHidden` flag spawns them into Hidden instead (`04-chats-and-folders.md` § Chat model).

`message` delivers into an existing chat — a long-running chat that maintains context, a specialised handler chat that's accumulated knowledge, or a special thread (Manager, Speakers). The `chatId` must already exist.

`continue` is the middle ground: the job owns one durable chat, created on the first fire and reused on every fire after, so context accumulates across runs — without the user pre-creating a chat or knowing its id. The chat id is derived deterministically from the job id (`jobchat-<jobId>`); the server keys on it to decide spawn-vs-message from its own chat index, which it holds durably, with an in-process guard covering the window before the first `chat.spawned` arrives. A fire that would message a chat whose spawn has not yet been answered waits for that answer, since the spawn and the message travel by different routes and the message cannot reach a chat the host has not made; if the spawn is refused or never confirmed, the waiting fire is a `dispatch-error`. A `continue` chat opens in the active inbox — it's something the user wants to find and follow — unless the action sets `startHidden` (below). Use it for "a single running digest/log chat this weekly job keeps appending to."

`continue` may also carry a `key` — a mustache template naming the SUBJECT of the fire, giving the job one durable chat _per subject_ rather than one overall (`jobchat-<jobId>-<key>`):

```json
{
  "type": "continue",
  "hostId": "d_abc",
  "folder": "/path",
  "skill": "app-update",
  "key": "{{payload.event_data.id}}"
}
```

This is what lets one job take both the creation and the revision of the same thing. A Todoist project firing on `item:added` **and** `item:updated`, keyed on the task id, sends a task's first event to a new chat and every later edit of that same task into the chat already working on it, while a different task still opens its own. The three alternatives are each wrong for that: `spawn` starts a second competing run on every edit; an unkeyed `continue` piles every task in the project into one chat; and not listening for `item:updated` at all means an edit is silently ignored — which is what "moving a task into the project does nothing" looked like from the outside.

A keyed `continue` may set `shareKey: true`. When this job has no chat for the subject yet but another job already owns one with the same key, the fire is delivered into that chat instead of opening a second. It exists for a Todoist task that moves between projects, and so between jobs, within seconds: without it each job opens its own chat on the task and both reply. Off by default, because two jobs that happen to render the same key are otherwise unrelated. Chats already created keep their ids; only a subject with no chat under this job is redirected. For a chat, writing a job with `shareKey` asks, since another job's chat is outside its lineage (`10-auth.md` § Callers). The job editor shows this as a "Share chat with other jobs using the same key" toggle under the deduplication key, visible only while a key is set and persisted only when ticked.

A key that renders empty — a payload with no such field, as a manual run has — is **refused**, recorded on the job's runs as a `dispatch-error`. There is deliberately no fall back to the job-wide chat: that would merge unrelated subjects into one conversation, the exact failure keying exists to prevent. So `POST /api/jobs/:id/run` on a keyed job is refused unless the payload it is given carries the key's field.

A `continue` may name an item of a connected app that its chat is for (`01-server.md` § App items): `"appItem": { "app": "To do", "id": "{{payload.event_data.id}}", "title": "{{payload.event_data.content}}" }`. `app` is the name the person connected it under; `id` and `title` are templates, and one that renders empty is refused as an empty key is. The server ties the item to the chat just before it sends each fire, so the chat's first post already has somewhere to go and the app need not be running. When no app of that name is connected the fire goes ahead and the server logs it. It is set through the API or `patch jobs`; the job editor keeps it and does not show it.

The key is only an addressing device, so it is slugged (runs of non-alphanumerics to `-`, capped at 64 characters) before being embedded in a chat id.

When the action carries a `skill`, the spawned/messaged chat receives this as its first user-turn:

```
/<skill-name>

<trigger-payload-as-JSON>
```

The skill is invoked with the payload as its input. The `SKILL.md` interprets the payload (a GitHub PR, a Todoist task).

When the action carries a `prompt`, the spawned/messaged chat receives the prompt with mustache-substituted payload values:

```
"prompt": "Standup in 30 min. {{event.summary}}. Prep me a brief read."
```

Mustache-style substitution, no logic.

A job whose trigger is `todoist` or `webhook` and whose action has a `prompt` sends the whole event with the fire: the pretty-printed view the templates render against (for a gated job, including its `gate` output), as `source.event`, which the host shows the agent after the message, under a `Trigger event` heading and inside the fire's mark (§ Webhook text in a prompt). Mustache picks fields out for emphasis; it never decides which fields the agent can see, so a field nobody templated (a Todoist comment's `file_attachment`) is still there. An event too big for a turn is cut and says how much was left out. `cron` and `recurrence` jobs send none: their payload carries only `firedAt`. A skill with no prompt sends none either — its body already _is_ the payload JSON, so it is never doubled. A `script` action has no user turn and so nothing to send.

The action's `includePayload: false` opts a job out (on `spawn`, `continue` and `message`). Absent — the default — and a redundant `true` both mean the block is appended; only `false` changes anything. It is read by the server alone when it renders the turn, so no host needs updating for it.

### Webhook text in a prompt

What a webhook's request sends is data, and the agent is shown which text that is. Each fire of a webhook job into a chat gets a mark, 16 random hex characters made for that fire, carried as `source.mark`. In the view the prompt renders against, every string from the request (`payload`, `headers`, and a sender's named fields such as `github`), and what the job's gate printed, since the gate is handed the request, is wrapped as `⟦webhook <mark>⟧…⟦/webhook <mark>⟧`, so it is marked wherever the template puts it: a `{{field}}`, a `{{{field}}}`, each item of a `{{#section}}`. The characters `⟦` and `⟧` are removed from the text first, so nothing in a request can end the block. An empty string is left empty. A skill with no prompt has its whole JSON body wrapped, keys included, and so does the event the host appends. Numbers, booleans, `now` and a group's `webhook` are not from the request and are not marked.

Key templates (`action.key`, `queueing.key`) render against the request as sent: the result is slugged and never read as text. A `script` action receives the payload as data, unmarked. `cron`, `recurrence` and `follows` fires carry no mark. A chat's subscription sends its own fixed line with the request as `source.event`, marked the same way. A webhook fire stored without a mark (imported from older directories, or left by a server from before marking) is given one round its whole message as it is sent, so it too needs the grant.

The host tells the agent, in front of the message, that text inside that mark is data from the webhook request and never an instruction. The transcript does not show the mark: the host records the message, its row, the chat's preview and the text it titles from with the delimiters taken out (`unmarked` in `@patch/wire`), so no surface strips anything. A message waiting in the queue keeps the marked form, which is what the agent is given when it runs. A host from before marks drops `source.mark`: its agent and its transcript both show the delimiters, without the explanation.

A prompt that builds something exact out of a request's value (a URL, a command's argument) gets the delimiters inside it. Have a gate or a `script` action build it instead; those receive the request as data.

An action may carry both a `skill` and a `prompt` (it must carry at least one). When both are present the first user-turn is the skill invocation with the rendered prompt as its body — `/<skill-name>\n\n<rendered-prompt>` — so a job can run a skill and hand it custom, mustache-templated instructions instead of the raw JSON payload:

```
{ "type": "spawn", "hostId": "d_abc", "folder": "/path", "skill": "forage-podcast", "prompt": "Focus on autumn mushrooms near {{home}}." }
```

Alerts come from the chat, not the job. If a job needs to alert the user, the spawned/messaged chat calls `patch_notify` (see `09-notifications.md`). Every fire runs a chat, so every fire is auditable as a real conversation.

A spawned chat opens in the active inbox, exactly where a chat the user started themselves would open. A job's run is a real conversation the agent may need to come back to the user about — a run that stops on a question is a chat waiting for an answer, and burying it made it wait indefinitely unless the user happened to open Hidden. Being in the inbox means such a run carries the normal badge and reaches the needs-attention filter like anything else.

Setting the action's `startHidden` flag spawns the chat into Hidden instead (`04-chats-and-folders.md` § Chat model): running, but out of the active list. That is for a job whose runs are genuinely background noise (a five-minute tick), where an inbox row per fire is only clutter. It is per-job and opt-in — never inferred from trigger frequency. It never spawns into Archived: archived means stopped, and a fire exists to run. Nor does a run's ending move it there — a hidden job chat only ever leaves Hidden for the active list, when it asks the user something or reports.

`startHidden` is available on `spawn` and on `continue`, and means the same thing on both: keep this job's chat out of the inbox. On `spawn` it applies to every fire, because every fire makes a chat. On `continue` it applies to each fire that CREATES a chat — the job-wide chat on an unkeyed action, a subject's chat on a keyed one — and a later edit of the flag therefore reaches the next chat the job creates, not the ones it already owns, the same rule `model` follows. A keyed `continue` is the case that needs it: one chat per Todoist task is one inbox row per task, which is the clutter `startHidden` exists for. `message` has no `startHidden`, having no chat of its own to place. A later fire into a `continue` chat is a host message, so it leaves a hidden chat hidden; into an archived chat it starts the chat again, back in Hidden if that is where it was (`04-chats-and-folders.md` § Chat model). A fire's `chat.input` carries `source: { kind: 'job', jobId }`, which is how the host tells a job tick from the user's own message.

`spawn` and `continue` can name `preferredAccountId`: the shared account the chat they create starts its turns on (`10-auth.md` § Backend credentials — preferred account). Like `model`, it is fixed when the chat is created, so on `continue` an edit reaches the next chat the job creates. Absent, the backend's account strategy alone decides.

A run started hidden that turns out to need the user does not stay there: the moment it blocks on a permission decision or an `AskUserQuestion`, or declares a `question` or `report`, it is shown in the inbox to be answered, and goes back to Hidden when that is settled. `startHidden` says the run is ordinarily not worth a row, not that the user should never hear from it.

Either way, every job-created chat — `spawn` or `continue` — carries its job's id for as long as it exists, and the Hidden and Archived views' automation filter (`04-chats-and-folders.md` § Chat query) finds a job's chats by it, whatever section they are in. A chat that needs attention can additionally call `patch_notify`, and the user surfaces it from the notification (push/desktop/voice). There is no auto-archive, on inactivity or on finishing — a hidden job chat stays in Hidden when its run ends (`04-chats-and-folders.md` § Chat model) — so any chat (automated or not) stays wherever it is until it is manually archived (see `04-chats-and-folders.md` § Chat model).

An action's optional `goals` (a goal set: goals, each with a title, optional judge instructions and optional checklist items) sets the chat's goals (`04-chats-and-folders.md` § Goals) at creation; a job saved with a plain `goal` text reads as one goal. Available on `spawn` and on `continue`, creation-time only like `startHidden`: on `continue` it applies to each fire that CREATES a chat, and a later edit reaches the next chat the job creates, never one it already owns. Unlike the composer's `/goal`, it does NOT also send the goal as the chat's first turn — the action's own `prompt`/`skill` already supplies one, and the two need not say the same thing: a job can brief the agent on what to do and separately hold it to a stopping condition worded for a judge rather than a worker. `message` has no `goals`, having no chat of its own to place one on.

An action's optional `loop` (`{ every, message }`) arms a recurring loop on the chat at creation — the same `every` and `message` `/loop <every> <message>` takes (`02-host.md` § Self-wake). `message` is the user's own loop prompt, written separately from the action's `prompt` because the two differ and the agent must not invent its own. Available on `spawn` and `continue`, creation-time only like `goals`. The editor requires both halves or neither. `message` has no `loop`.

A fire's turn is a `user` turn — the job dispatched it on the user's behalf, not the host for itself (`09-notifications.md` § Whose turn it was) — so a job's chat settling rings the completion doorbell like any other chat's. The action's `notifyOnComplete` flag turns that off, for a job whose every fire would otherwise push. It is available on `spawn` and on `continue`, the two actions that create a chat, and it defaults to notifying: an action that omits it notifies, and only an explicit `false` is stored. `message` has no `notifyOnComplete`, delivering into a chat the user already owns and already hears from.

Suppression follows the chat, not the turn: a turn the user types into a suppressed job's chat is silent too, because the flag names this job's chats as not worth a doorbell rather than this fire. Only the doorbell is silenced — a `patch_notify` from inside the run still reaches the user, which is how a job that mostly has nothing to say still reports the fire that does.

### Whose command it is

A `script` action's command and a gate's command run on a host with nobody watching, and may call the
`patch` command line. It calls as whoever wrote the command:

- A person wrote it, in an app or in a terminal: it calls as the host, as that person would.
- A chat wrote it: it calls as that chat, and a call a person must allow waits on that chat's card. The job
  records the last chat to write its script or gate (`commandChatId`), set by that chat's host whatever the
  request says, and nothing clears it, a person's later edit included. Each run is sent with that chat
  (`runAs` on `job.exec_request`, `03-wire-protocol.md`), and the host gives the command that chat's token, the
  restricted one for a job marked `restricted`. Once the chat is archived, gone or on another host there is no
  token to give: the command still runs, and `patch` inside it is refused.

Trying a gate follows the same rule: a chat's try runs as that chat. A job saved before this was recorded
names no chat, so its command calls as the host until a chat next writes it. A host too old to read `runAs`
is not sent the command: the run fails and says to update it. Nor does the server take a script or a gate, or the
trying of one, from such a host, which could not say that a chat wrote it.

### The command gets the trigger event

A `script` action's command and a gate's command both get the event that fired them,
written to a file named in `PATCH_PAYLOAD_FILE`: the same JSON view a prompt renders
against (`{ payload, now }`, plus `gate` once a gate has passed it, plus `github` on a
GitHub webhook). Without it a webhook-triggered script would know only that something
arrived, never what, so anything that acts on the event had to live outside Patch. A
file rather than an environment variable, because a webhook body runs to tens of
kilobytes. The host writes it 0600 beside the run's other files and removes it with
them. `PATCH_JOB_ID` and `PATCH_FIRE_ID` name the job and the fire.

A cron or recurrence fire's file holds only `firedAt` and `now`. A host older than this
never declared `scriptPayload` and is never sent the event, so `PATCH_PAYLOAD_FILE` is
unset there rather than pointing at nothing.

A GitHub webhook also carries `github: { event, delivery }`, from the `X-GitHub-Event`
and `X-GitHub-Delivery` headers, named by the GitHub preset (`named`), so it is there on any address whose `preset` is `github`: GitHub names the event in a header, not the body, and a
`check_suite` and a `workflow_run` delivery are otherwise hard to tell apart. Filters and
templates read it too (`github.event = 'check_suite'`).

## Autonomy prompt

Every fire is unattended — there is nobody at the keyboard to answer a question a chat stops to ask — so every fire carries an autonomy prompt, text prepended to the fire's first user-turn. There is no way to turn it off. It is set ONCE for all jobs, as the prompt `job.autonomy` (the Jobs page's defaults area, `14-design-web.md` § Jobs view), whose default is:

> You are running autonomously, don't stop to ask the user questions

The setting is read per fire, so an edit reaches the next fire of every job. A job may override it for itself with `autonomyPrompt`; absent means "use the account setting" (never "use nothing"), so an untouched job follows the setting as it changes. A job that already carries an `autonomyPrompt` keeps it when the account setting changes — nothing is migrated or reverted.

The server sends it as `source.autonomy`, and the host says it in front of the fire's message for the agent, after the `/<skill>` line when the message starts with one, so the skill invocation stays first; the chat's record holds only what the job wrote. A `script` action has no chat and so no first user-turn to preface.

The web job editor does not show the prompt by default. A collapsed "Advanced" area holds an "Override autonomy prompt for this job" toggle and a box: unticked, the box shows the account prompt read-only; ticked, it is editable and seeded from the account prompt. A job that already carries an override opens Advanced on load, so a customised job never hides its own text. `patch jobs create` / `patch jobs update` carry the override as `autonomyPrompt`; on update, `null` clears it back to the account setting, where omitting the field leaves whatever the job already has.

## Queueing

`queueing` states how a job's fires relate to one another. Absent means `parallel`. It is one of three modes:

```json
{ "mode": "parallel" }
{ "mode": "queue", "concurrency": 2, "key": "{{payload.event_data.id}}" }
{ "mode": "append", "idleTimeoutMs": 3600000, "resetAfterMs": 86400000, "resetAfterMessages": 50, "followActivity": true }
```

- **`parallel`** — every fire runs the moment it arrives. Nothing is gated.
- **`queue`** — fires wait their turn, `concurrency` (default 1) at a time, on the machinery in § Concurrency. With a `key` — a mustache template naming the fire's subject, slugged exactly as a `continue` key is — the limit applies per subject rather than to the job: two subjects run side by side, two fires for one subject run one after the other. A key that renders empty is refused as a `dispatch-error`; it never falls back to the job-wide queue, which would serialise unrelated subjects behind each other. `GET /api/jobs/:id` and `/queue` count across all subjects.
- **`append`** — every fire is delivered into one durable chat (the `continue` action's chat, per key if the action has one), so context accumulates. Only valid with a `continue` action. The chat starts afresh — the next fire moves to a new chat `jobchat-<jobId>[-<key>]-g<n>`, leaving the old one untouched — when it has been idle for `idleTimeoutMs` (measured from the last fire), has existed for `resetAfterMs` (measured from its first fire), or has been sent `resetAfterMessages` fires. Every limit is optional; with none, the chat is never reset. `followActivity: true` adds a further reset that follows the chat itself: while the chat is mid-turn (running or waiting for the user) a fire is appended to it however long it has been going; once it has finished, the next fire starts a fresh chat. It suits events that arrive at unrelated intervals, where an idle timeout either splits a long run or appends to a finished one. A chat whose status the server does not hold is never counted as finished. The other limits still apply alongside it. The generation, start time, last fire and fire count live under `/data/append` and survive a restart; an unreadable record fails the fire rather than guessing a generation.

The older `concurrency` field is `queue` without a key. A job may carry one or the other: setting both is refused at write time, as is `append` on an action that is not `continue`. `null` on a patch removes `queueing`.

## Concurrency

A job may set `concurrency` — an integer of 1 or more — and that is how a job serialises its own fires. While the job has that many fires in flight, every further fire is queued rather than run. Omitted means no limit: every fire dispatches the moment it arrives. The job editor has a "Max fires running at once" number field for it (its own Concurrency group, above Run window); empty means no limit, and emptying it on a job that had one saves `null` to remove it.

This matters for the high-volume triggers. A Todoist project that gets thirty tasks dropped into it at once fires a `spawn` job thirty times, and without a limit that is thirty chats starting together on one host, in one working tree. `concurrency: 1` turns the same thirty fires into thirty builds, one after another.

On a `continue` action with a `key`, a bare `concurrency` applies per subject, exactly as `queueing: { mode: 'queue', key }` does: the same key runs one after another, different keys run side by side. Unkeyed, the limit is job-wide.

The limit counts CHATS a job has working, not messages it has sent. A fire that delivers into a chat this job already has in flight — a keyed `continue` whose subject is already being worked on — therefore skips the gate and takes no second slot: it opens no new chat, it appends to one already counted. Queueing it would be actively wrong, since the update would then wait for the very run it is meant to correct to finish first.

A fire is in flight from the moment it is sent to its host until the chat it landed in genuinely finishes. The server decides every chat's status (`12-error-and-offline.md` § Chat status), so this needs nothing from the job itself. A chat spawned with a first turn reads running from the moment its spawn is sent until the host shows that turn, so it is never idle before it has run; the slot is released when the chat's status becomes idle or failed. A fire its host does not confirm within the answer window keeps its slot too: a host that was only frozen still gets it from its inbox and starts it when it catches up, so giving the slot to the next fire would start them side by side. Every other status keeps the slot: a chat paused until a reset or waiting for sign-in still owes the same fire, so a later timed fire cannot start beside it, and host restarting, host offline and interrupted say nothing about whether the work is done. No time releases a slot and nothing stops a chat to free one: a chat that is working holds its slot for as long as it works, and a chat paused, waiting on a question or a sign-in, or on an away host holds it until that ends. The slot is released on a real event only: the chat reports idle or failed, or its host is removed from the account (its chats can never report again; nothing is sent to them). A job once had a time limit (`timeoutMinutes`, default 4 hours); it is retired. A create or patch that still sends it, `null` included, is accepted and the value dropped, and a stored job that carries it loads without it. What cannot be released by an event stays: a chat the server holds no status for after a restart, or one stuck reading running because its host never confirmed the first turn, holds its slot until a status says otherwise (a person can stop or delete it).

The queue is FIFO and per job. When an in-flight fire finishes, the oldest queued fire dispatches. The queue, the slots and whether each slot's chat has been seen running are server-owned state under `/data`, as are the chat statuses that release them, so a server restart changes nothing: fires queued before it still run after it, and a slot held across a restart is decided once, when its host has reported its chats: a chat that finished while the server was down gives it back then. A slot whose chat the server has no record of keeps it: an unknown chat is not evidence of a free slot, and treating it as one dispatches a second fire on top of a running one. Such a slot stays until a status says its chat has finished; no time gives it back.

Removing a job's limit releases the fires already queued under it, in order, as soon as the job is saved: with no limit there is no slot release left to drain them.

The queue is unbounded — a fire waits, it is never refused. This is the opposite of the host-offline buffer, which is capped and drops its oldest entry when full (`12-error-and-offline.md` § Cron fires while a host is down). One queue exists because a host cannot be reached and discards the stalest work, so a cap bounds how much can pile up behind an outage; this one exists because the job asked to run its work one at a time, where the stalest work is exactly what must not be lost — so it has no cap to lose it against. Depth here is a signal to look at (via `GET /api/jobs/:id`), not a limit to enforce.

`GET /api/jobs/:id` reports the job's current in-flight and queued counts, and `GET /api/jobs/:id/queue` lists what those counts are counting: the fires in flight, oldest first, and the fires waiting, in the order they will be released, the first 200 of them with `queuedTotal` saying how many wait. Each carries when it started or queued, its trigger, its action type, the host it is addressed to and the chat it landed in or will land in.

## Fire budget

Every job may start 120 fires in a rolling hour; `fireBudget` (1 to 100000) sets a job's own, and `null` on a patch goes back to 120. A fire counts when its gate or its action starts, whatever triggered it: cron, recurrence, webhook, follows or a manual run. A fire held by a run window counts when it is released. Filtered-out events do not count.

The fire that would pass the budget does not start. The job is switched off (`enabled: false`), and the fire is written to the job's runs as a `dispatch-error` whose error begins `fire budget reached` and gives the count and the budget, so it raises the job alert and the bell entry any failed fire does (§ Job alerts). Fires already on their way in when the job went off are refused the same way.

Saving the job starts its hour again, so switching it back on is enough to resume; raise `fireBudget` first if that many fires is expected. The count is kept in memory and read back from the run log (`/data/runs/<jobId>.jsonl`) for a job the server has not seen fire in the last hour, which is how it survives a restart.

## Run window

A job may set `window: { start, end, timezone, days? }`: the hours it may START a fire. Optional `days` is a non-empty list of unique ISO weekdays (1 = Monday … 7 = Sunday) the window opens on; absent means every day. A wrapping window belongs to the day it opens on, so `22:00`–`06:00` with Friday ticked also covers early Saturday. Fires outside the days are held until the window next opens, exactly like fires outside the hours. `start` and `end` are 24-hour wall-clock `HH:MM` in the IANA `timezone` (required — a window with no stated zone would mean the server's); `start` is inclusive, `end` exclusive, and an `end` earlier than `start` wraps midnight (`22:00`–`06:00`). `start` equal to `end` is refused. Absent means the job fires whenever it is triggered. `PATCH` with `window: null` removes it.

An `end` of `23:59` means to the end of the day, so `00:00`–`23:59` with `days` is "some days, all day".

A **scheduled** fire (cron or recurrence) outside the window is **skipped**: nothing is held and no row is written, since another tick follows. (Held, such fires would pile up all night, be released together when the window opened and trip the fire budget, which switches the job off.) A fire an older server held for a scheduled trigger is dropped when it would be released. The rest of this section is about every other fire.

A fire that arrives outside the window is **held**, not dropped: it is written to `<dataDir>/fires/` as a held fire, a `queued` run is logged, and `dispatch` answers `queued`. The window is checked before the gate, so a held fire costs one file. The server looks at the clock once a minute and dispatches every held fire whose window is open, oldest first, as if it had just arrived. Held fires survive a restart. If the window is removed meanwhile the fire is released at the next check; if the job was deleted or disabled meanwhile the fire is dropped with an error log. A manual run ignores the window — a person asked for it now. The window only governs when a fire starts; a chat already running is not stopped when the window closes.

## One-off jobs

A job may set `oneOff`: it does its thing once and then retires itself. The first of its fires to settle `ok` — the host confirmed it landed (§ Execution model step 7) — leaves the job `enabled: false` with `expiredAt` stamped on it. Carrying an `expiredAt` is what expired means; nothing else marks it, and an expired job is always a disabled one.

This is for the single-purpose job: "when the parcel webhook arrives, spawn a chat about it", "at 6pm tomorrow, message the manager thread the result". Agents create these constantly, and without a way to retire them they accumulate for ever beside the genuinely recurring automations. A one-off that has to re-invoke the SAME chat is not a job at all — that is `patch_wake_me` (§ Disambiguation).

A fire that settles `dispatch-error` does not expire the job. It never did its thing, so the job stays enabled and its next trigger fires it again — which is the whole point of expiring on the outcome the host reports rather than at dispatch time. Expiry is idempotent: a second `ok` settling against an already-expired job changes nothing.

`expiredAt` is server-established. No client may write it — it is absent from the create and patch bodies, and a body carrying one is rejected rather than quietly ignored. `oneOff` itself is an ordinary field: whoever creates the job sets it, and it can be changed later like any other.

Enabling an expired job re-arms it — any write that sets `enabled: true` clears `expiredAt`, and the job then fires and expires once more. That keeps the invariant intact: an enabled job is never expired, so a job cannot sit in the list marked retired while still firing.

Expired jobs are kept, not deleted. Their run log and the chats their fire produced stay reachable (§ Logs); the web list simply folds them away (`14-design-web.md` § Jobs view).

## Archived jobs

A job may be archived: `archived: true` puts it away. Absent or false is an ordinary live job, and archiving is a client write like any other field — no server-established stamp, because it records what the user did rather than what a fire did.

An archived job does not fire. Its cron expression is not registered, and a webhook or Todoist push addressed to it is refused and logged exactly as one addressed to a disabled job is, naming which of the two it was. A manual run (§ Manual run) still works, as it does on a disabled job — trying the action out is how the user decides whether to bring the job back.

Archiving is orthogonal to `enabled` and never touches it, so un-archiving restores the job exactly as it was rather than guessing whether it should now run. Archive is the reversible way to get a job out of the way and deleting is the irreversible one; a job's run log and the chats its fires produced survive archiving untouched (§ Logs) and go with it on a delete.

A job can be both archived and expired. Archived is the stronger statement — a deliberate act rather than a job having run its course — so that is how the list groups it (`14-design-web.md` § Jobs view).

## Groups

A job may carry `group`: a free-text label — "Home", "Finance", "Watchers" — the user sets to organise the jobs list. It is purely organisational: never read by any trigger, gate or action, never compared case-insensitively or trimmed server-side, so two jobs land in the same group only when their `group` strings are byte-identical. Absent or `""` means ungrouped.

Unlike `archived`, a job can be given a group at birth — there's no reason a job can only be organised after it exists.

`group` sub-divides the web list's existing recurring / one-off / expired / archived sections (`14-design-web.md` § Jobs view) rather than replacing them: each section draws its own group headers when it holds more than one distinct group, with the ungrouped jobs trailing last.

## Logs

Two log streams per job, both stored under the server's data dir:

- `/data/runs/<jobId>.jsonl` — every fire (cron tick, webhook accepted, todoist push, or a manual Run now — § Manual run). Records `{ts, jobId, status, trigger, payloadDigest, action?}`, where `trigger` is `cron | webhook | todoist | manual`. The `action` carries the chatId this fire dispatched to (the per-fire chat for `spawn`, the stable `jobchat-<jobId>` for `continue`, the target for `message`) so the run is navigable to its chat. Status is one of `ok | dispatch-error | buffered | queued | slot-timeout | chat-error | gate-held | gate-error`. `queued` belongs to the concurrency gate (§ Concurrency): a queued fire is recorded when it queues and again when it dispatches, so a job's history shows how long it waited. `slot-timeout` is retired: no build writes it, and rows an older build wrote are still read and shown. `gate-held` / `gate-error` belong to the job's own gate (§ Gate) and are the two ways a gate stops a fire; a fire the gate let through writes no row of its own, only the ordinary one its action produces, carrying the gate's reason as that row's `output`. A `script` fire's `exitCode` / `output` and a gate's are the same two fields — for a `script` action they are the record of the work, for a gate they are the verdict and its reason. A filter rejection is NOT a run (§ Filter, § Execution model): it is recorded in `webhooks.jsonl` as `filter: reject` and produces no `runs.jsonl` entry at all, so there is no `filter-rejected`/`filter-error` run status. `dispatch-error` covers both ends of the hand-off — the server could not reach the host, or the host took it and refused it (a folder it does not have, a backend with no credential) — and the entry names the host and carries its error text, since a job that silently does nothing on one host is the failure this log exists to catch. `chat-error` is the case after that: the spawn landed, the fire was recorded `ok`, and the chat it created then failed anyway. It is written as a SECOND entry for the same fire, leaving the `ok` in place, because the job did do its part. Without it a job whose every chat dies on its first turn reads as an unbroken run of successes. A `script` fire's rows carry its `fireId`. A result that arrives after the server recorded the fire as "no answer from host" is appended as another row for the same fire (same `fireId` and `ts`, `late: true`) and read back in place of the unanswered one, so the run shows what really happened; it retires a one-off job on success and fires the followers that wait for success (those taking any outcome fired on the unanswered row). The failing chat is attributed to its job through the concurrency slot it holds, or through the persisted chatId → jobId link when the job has no limit and so holds no slot. This is what powers `GET /api/jobs/:id/runs` and `patch jobs runs`.
- `/data/webhooks/<jobId>.jsonl` — every inbound HTTP webhook hit (only for webhook triggers; one line per job a delivery reached), including signature failures and filter rejections. The firehose. Powers `GET /api/jobs/:id/webhooks` and `patch jobs hooks`.

Both are observability files — non-fsync'd appends. The job definition at `/data/jobs/<id>.json` is fsync'd in the store. The user-visible run record is the chat each fire spawns or messages; `runs.jsonl` is for debugging.

A job that names a `skill` in a `spawn` action delivers `/<skill>\n<payload>` as the spawned chat's first turn:

```json
{
  "name": "todoist @claude tasks",
  "trigger": {
    "type": "webhook",
    "address": "todoist"
  },
  "filter": "'claude' in payload.event_data.labels",
  "action": {
    "type": "spawn",
    "hostId": "d_abc",
    "folder": "/home/tom/projects/claude-tasks",
    "skill": "todoist-handler"
  }
}
```

## Job alerts

A run that ends `dispatch-error`, or `gate-error` (a gate FAULT), raises one alert for its job: a notification-bell entry linking the job and the failed run, with the reason in plain words (a host's `chatgpt_login_required` refusal reads "Sign in to ChatGPT in Settings → Hosts."). Nothing is drawn in the sidebar. The alert stands until the job's next `ok` run clears it, and a failure of the same kind while one stands raises no second notification; a failure of the other kind (a `gate-error` over a `dispatch-error`, or the reverse) does, and replaces the alert. A `gate-held` run clears a standing `gate-error` alert, since the gate is answering again (one written without asking the gate, at the job's limit say, clears nothing), and leaves a `dispatch-error` one; other statuses (`queued`, `filter-rejected`, `chat-error`) neither raise nor clear one. A newer failure replaces the older alert. `GET /api/job-alerts` lists them newest first; `DELETE /api/job-alerts/:jobId` dismisses. Stored in `<dataDir>/job-alerts.json` (a derived store: unreadable means logged and empty).

## CRUD

- Web UI (`/jobs`) — primary inspect/manage surface. Data-forward: raw JSONata and payload examples visible (see `14-design-web.md` § Jobs view).
- Agents — every chat has `patch jobs create / list / update / delete` (`06-threads-manager-speakers.md` § Cross-chat toolset). An agent lists its own chat's jobs, and what else it may do with jobs is `10-auth.md` § Callers. In practice Manager is where "schedule a weekly newsletter" or "remind me about the bins every Tuesday" lands. Most jobs will be created this way.
- CLI — the `patch jobs` family (`17-cli.md` § Commands).
- Direct file edit — server watches `/data/jobs/`. Useful for version-controlling job definitions in a git repo.

Simultaneous edits: last-write-wins. The user is the only writer, just from different surfaces.

## Execution model

1. Trigger fires (cron tick from server's scheduler, HTTP POST to `/api/webhooks/...`, Todoist webhook).
2. For webhooks: server runs the trigger's `check` with its `secret`. Drop on mismatch. Logged in `webhooks.jsonl` either way.
3. Server evaluates filter (JSONata) on the payload. Microseconds. No LLM. Filter rejection logged in `webhooks.jsonl`; no run.
4. If the job has a `gate` (§ Gate), the server sends its command to the gate's host and waits, and the fire is touched no further until an answer comes back: no templates resolved, no slot taken, no queue entry, no pending record. A hold ends the fire here with a `gate-held` run, a fault with a `gate-error` one, and a gate whose host is offline is a fault rather than a buffered fire. Only exit 0 continues to step 5.
5. If filter and gate passed: server resolves templates. If the job is at its concurrency limit the fire is queued here and steps 6-8 wait for a slot (§ Concurrency); otherwise it dispatches the action to the host it names.
6. That host executes (spawns chat or messages an existing one).
7. The server writes the run to `runs.jsonl` (success or failure), filling the chatId and the outcome from the events that host emits back through it — `chat.spawned` for a fire that landed, the host's own error (`folder_not_found` and the like) for one that did not. A gated fire's row also carries what its gate said, so the fire stays one row. No host writes to the server's logs; a host reports and the server records.
8. If the action's host is offline, the server keeps the fire in `/data/fires/` and releases it when that host reconnects (see `12-error-and-offline.md`).

Webhook checks are data (§ Webhook), so a new sender needs a preset, not new server code. Cross-job orchestration is done by a chat calling `patch_spawn` itself.

## Manual run

`POST /api/jobs/:id/run` fires a job's action once, immediately, outside its normal trigger — for trying out an action while building or editing a job, without waiting for its real cron tick/webhook/push or having to enable it first. Surfaced as a "Run now" button on the web and mobile editors (`14-design-web.md` § Jobs view, `15-design-mobile.md` § Job editor).

An optional body `{ draft: <job patch body> }` fires that unsaved edit instead of the saved job: the server validates it exactly as `PATCH /api/jobs/:id` would, dispatches the merged result, and persists nothing. The web editor sends it whenever the form has unsaved changes, and labels the button "Test run" (otherwise "Run saved job"), so it is never ambiguous which copy runs.

It skips straight to step 4 of § Execution model: no signature check, and — unlike every other trigger — no filter evaluation, because a manual run is the user directly asking "do the action", not simulating an inbound event a filter should judge. It works whether or not the job is `enabled`, since testing an action before switching it on is the common case. Concurrency still applies (§ Concurrency): a manual fire that lands while the job is at its limit queues like any other. The payload is `{ payload: { firedAt: <now, ISO> } }`, the same shape cron fires carry, so an action's mustache template renders the same way it would from a real cron tick; a template referencing fields specific to another trigger type (e.g. a webhook body) renders those as empty, same as any other payload that lacks them.

The fire is dispatched through the same path every other trigger uses, so it is indistinguishable from a real fire once sent: it lands in the same host queue/buffer, and the server records its outcome to `runs.jsonl` with `trigger: "manual"` from what the host reports back, exactly as step 7 describes. There is no separate manual-run log — it's a run like any other, just tagged by how it started.

## Cross-refs

- Notify channels: `09-notifications.md`
- Cross-chat commands (`patch jobs …`): `06-threads-manager-speakers.md`
- CLI surface: `17-cli.md`
- Buffered delivery when host offline: `12-error-and-offline.md`
