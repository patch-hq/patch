# Auth and Trust

## Identity layers

Patch has three overlapping identity concerns:

1. User identity — who owns this account.
2. Agent-backend auth — the credential each provisioned backend does LLM work with, against your own plan or account.
3. Surface / host trust — which clients can connect to the server and what they're allowed to do.

## User identity

The account is identified by an Ed25519 public key. The first surface to enrol generates the account keypair and registers its public key with the server, creating the account.

The server is the credential authority. It holds a signing key and issues every surface a per-surface bearer credential — an EdDSA-JWT (RFC 8037) bound to the account, the surface id, and the surface kind. A surface presents its credential to connect; the server verifies it with its signing key. The `jose` library handles JWTs across Node and browser (WebCrypto).

Every surface is equal: each holds its own revocable credential, and any linked surface can link another.

## Naming

Everywhere a person reads, providers are the companies (Anthropic, OpenAI); sign-in and accounts are the products (Claude, ChatGPT); Claude Code and Codex are the agent tools that run the work. The buttons read `Sign in with Claude` and `Sign in with ChatGPT`, a provider's card is titled `Anthropic` or `OpenAI`, and the keys are `Anthropic API key` and `OpenAI API key`. "Connect an AI" is `Connect a provider`. An API-key account the server stored under its old default label (`Claude API (paid)`, `OpenAI API (paid)`) is shown on every surface as `Anthropic API key` or `OpenAI API key`; the stored label is untouched, and a label the person chose is shown as chosen.

## Backend credentials

A provider is signed in once in Patch and is then available on every host, including hosts added or reconnected later. A backend authenticates against the user's own subscription or account rather than a Patch-held key. Each provider holds an ordered list of named accounts. Accounts, their order and each provider's account strategy are shared settings, held on the server (`01-server.md` § Settings); credentials are stored there encrypted at rest and handed to hosts over their host link. No account names a host and no host has accounts of its own, with one exception: a Claude on Amazon Bedrock account runs on one host's AWS profile and names that host.

- The server alone renews credentials. It serialises renewal and persists each rotated refresh token before handing out the new access credential. Hosts receive access credentials only, never a refresh token: a rotating refresh token held on two machines is spent by whichever renews first and breaks the other. A renewal that fails puts the account in broken with the provider's message.
- Claude Code runs on a sign-in account's OAuth token, passed to the Agent SDK as `CLAUDE_CODE_OAUTH_TOKEN`, or on an Anthropic API key account (`sk-ant-api…`; a sign-in token is `sk-ant-oat…`), passed as `ANTHROPIC_API_KEY`, never both. Whatever `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` the host's own environment holds is stripped first, so the account chosen is always the one that runs.
- An Anthropic API key is validated against `/v1/models` with `x-api-key`, is labelled "Claude API (paid)", takes part in the account order like any other account, and is never probed for usage (it has no subscription windows and a probe would be a paid call). Its row shows "API key" and offers Replace key in place of Sign in again.
- A Claude on Amazon Bedrock account runs Claude Code against Amazon Bedrock with an AWS profile on one host. Patch holds no AWS secret: the account stores its label, the host it runs on, the profile's name, the AWS region, where requests run (the cross-region inference prefix: `auto`, derived from the region by Claude Code, or one of `us`, `eu`, `apac`, `jp`, `au`, `global`) and a monthly spending cap in US dollars. The host passes the SDK `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_PROFILE`, `AWS_REGION`, `ANTHROPIC_BEDROCK_REGION_PREFIX` (omitted for `auto`) and `CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK=1`, and strips `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and any `AWS_BEARER_TOKEN_BEDROCK`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` from its own environment, so the profile named is the one that runs. A run that is not on Bedrock strips Claude Code's cloud switches (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_SKIP_BEDROCK_AUTH`), `AWS_BEARER_TOKEN_BEDROCK` and every `ANTHROPIC_BEDROCK_*` variable, so it cannot quietly run on the host's AWS, and keeps the host's own AWS profile, region and credentials for the agent's shell. Claude Code settings files (`~/.claude/settings.json`, a project's settings) can set environment variables of their own, so the host restates these switches, with an explicit off for those not in use, in the SDK's flag settings, which outrank every settings file; a settings file that sets a variable a Bedrock run needs absent (static AWS keys, a Bedrock bearer token or base URL, a region prefix under `auto`) refuses the run, naming the file and the variable. Model ids are unchanged: Claude Code maps them to Bedrock's. Signing in to the profile is AWS's own (`aws sso login` or however the profile gets its credentials) and Patch never runs it; Claude Code's `awsAuthRefresh` is not set. Claude Code's web search is not available on Bedrock, so those chats have none. A chat runs on a Bedrock account only on its host: the account is offered and accepted as a lock only for chats on that host, and is never in another host's order.
- Codex runs with authentication managed by Patch: the host gives each account's isolated Codex runtime profile the access token from the server, and when Codex asks for a fresh one the host gets it from the server. Codex never renews on its own.
- An ACP agent (`02-host.md` § ACP agents) signs in with an API key: an ACP account is the agent it is for, a label and the key, held in the shared secrets like every other credential, ordered per agent, and handed to every host. Each turn picks among the agent's accounts like any other provider's (§ Choosing an account), with one strategy for all ACP agents (`accountStrategy.acp`, priority when unset); with no usage readings, soonest-reset and least-used keep the stored order. An account the agent refuses with a limit or as signed out is skipped: a limit refused before any of the agent's tools ran runs the turn again on the next account at once (§ Limits), and one refused after a tool ran fails visibly rather than repeat the tool. ACP limits state no reset, so a skipped account stays skipped until it is given a new key, or until no other is left, when the first is tried again so the turn fails with its own refusal. An ACP chat can be locked to one of its agent's accounts like any other chat (§ Choosing an account; the chat's account menu on every surface lists that agent's accounts only). An ACP account is never probed for usage (ACP carries none). Its state comes from what its agent says on each host, reported as that host's `host.account` for the `acp` backend: a limit is a refusal (limited, with no reset), a missing sign-in or a key the provider rejects is signed out, and a turn the agent completed on the account is a reading taken then, which lifts a limit that stated no reset. A new key clears what was said about the old one. The chat status reads this state like any other account's (`12-error-and-offline.md` § Limits and sign-in): a turn that failed on a limited account is Failed with `limit_no_reset` (or `limited` with a reset), never out of credit.
- OpenAI API keys are separately billed sources. API models have ids `openai/api/<model>`, are labelled "OpenAI API (paid)" and are selected explicitly; ChatGPT subscription limits never move a chat onto an API account. No billed generation runs during credential validation.
- A login already on a host (Claude Code's own `claudeAiOauth` login in env `CLAUDE_CODE_OAUTH_TOKEN`, `~/.claude/.credentials.json` or the macOS Keychain; an existing Codex login) is never used silently. Patch signs in itself (§ Signing in) and stores the shared account on the server.

Each host reports, per provider, whether it can run it (the backend is provisioned and its credential check passes) and which models it offers (`02-host.md` § Provider adapters). Whether a chat can run is answered from the account's state on the server and its host's report, never from a host's view of the account: an offline host, or one that has not applied the latest settings, does not make an account look signed out; it receives the account on reconnect and a message sent meanwhile is held for it (`01-server.md`). Until the shared state has loaded nothing is blocked.

### Account states

Each account has exactly one state, derived from the provider's own signals as the adapter reports them (refusals, structured limit fields, usage readings):

- Ready.
- Near limit — usable, with a pool past its provider's warning level or estimated to run out soon.
- Limited until a reset time — a temporary limit with the reset the provider stated. A pool at 98% or more of a still-future reset counts as limited (readings round; Claude has refused at 99%). A limit is lifted by a usage reading taken after the refusal that shows credit, whether or not the refusal stated a reset; a limit that states no reset otherwise lasts until such a reading.
- Out — billing or credit that needs the user (no plan, a balance at zero, a spend cap the user must raise).
- Signed out — the credential is absent, expired or refused, including a token revoked while its stored expiry says otherwise.
- Broken — anything else the provider reports wrong with the account, shown in the provider's words.

The server holds each account's state, so a restart of the server or a host never makes a known-limited account eligible. Unknown usage is not ready credit and not a limit: an account with no reading yet is used. Out and signed out stop every turn that would run on that account and ask the user; they are never retried. A chat waiting on either shows waiting for sign-in or failed with the reason (`12-error-and-offline.md` § Limits and sign-in), with Sign in, Add account or the provider's billing page as its action. Signing in again, adding an account or a reading showing credit makes the waiting work runnable at once.

A chat's model selects its provider; changing an account never changes a chat's provider or model.

### Choosing an account

Every turn orders the provider's accounts by the provider's account strategy and runs on the first that is ready or near limit. A limited account is skipped, not retried; it is first in the order again when it returns. An account is known to be limited from a refusal on it or from its latest usage reading, and either is enough: a turn never starts on an account known to be limited, out or at its cap, even when no other is left, since the provider would only refuse it (§ Limits).

- `priority` — the stored order, first to last.
- `round-robin` — each turn starts on the account after the one the last turn started on. Asking where a turn would start does not move it on; only a turn starting does.
- `soonest-reset` — the account whose weekly window resets first, so allowance about to expire is used. An account with no reading goes after every account that has one.
- `least-used` — the account using the least of its limits, read as the higher of its session and weekly use. An account with no reading goes last.

Every account carries `auto`, whether it is in the order at all. An account with `auto` off is never chosen by the strategy, by another account running out, by a lock being set aside or by a one-shot call; it runs only for a chat locked to it. Subscription sign-ins and Anthropic API keys are added with `auto` on and Bedrock accounts with it off; either can be changed on the row. Accounts with `auto` off sit after the others and have no position in the order. A host older than the `auto` flag ignores it and keeps an account with `auto` off in its order.

A chat, and the chat a job creates, can name an account, which locks it there: its turns run only on that account. A lock is changed or removed from the chat's account menu; Automatic (no account named) follows the strategy. A locked chat does not move a round-robin on. An account the provider does not have is refused when named; one later removed is ignored and the chat follows the strategy.

Each turn records the account it ran on; a failure and a usage reading are attributed to that account, never to the chat. The chat's state names the account of its latest turn and surfaces show it beside the model. When a turn runs on a different account from the previous turn because that one became limited, the chat gets a visible line naming both accounts and when the limited one returns, in the reader's own time. A move that is the strategy working is not news and writes no line.

Two accounts in the same Claude organisation are one pool of credit: they become limited together, and the chat says so.

Chat titles and status summaries run on the account the shared setting `backgroundAccount` names, or, when it is `auto` (the default), the way a turn chooses. Naming an account is the only way one of these calls runs on an account with `auto` off. One-shot calls that are not turns (a title, a status summary) choose accounts the same way and, having no next turn, walk the remaining accounts within the call. The model catalogue, which costs nothing, may read with any connected account, `auto` off included. A one-shot no account can answer resolves to nothing and its caller leaves what it would have set unchanged; one that fails for any other reason fails with the provider's words, so "the model had nothing to say" and "this call did not happen" stay distinct.

### Limits

A turn pauses only when no account it may use has credit: every account of the provider for an Automatic chat, its own account for a locked one. It pauses without being started on any of them and without asking a model, naming the account it waits on and the earliest reset any of them states; where none states one it is out (below). Where nothing it may use is limited but every one is signed out or out of the order, it is refused with that reason instead. The pause is visible, with the reset time, as the chat status paused until a reset (`12-error-and-offline.md`). The user's chosen behaviour then applies, a shared setting (Settings → Agent behaviour) that each pause also offers as actions for that chat:

- Resume at reset — the owed turn runs when an account it may use has credit again, whichever account and however it returned: a stated reset passing, an account added or signed in again, or a reading finding credit. When many chats are released at once their turns start staggered, in the order they were parked: the next starts once the one in front has got past the provider's limit check (its first model output, its end, or 30 seconds with no refusal), never once its whole turn has finished, so every released chat is running within seconds. If the one in front is refused again, the rest stay parked and the next credit event carries on from the front.
- Another account of the same provider — an Automatic chat runs on another ready account. A locked chat is never moved by this setting: a lock is absolute, so it waits on its own account and shows the limit. Only the user choosing "another account" on that chat's pause runs that one turn on another ready account, returning to its own when that resets; the lock is not rewritten. Offered only where another account is ready, and only for providers whose adapter can resume the session on another account.
- Switch provider — a new chat on another provider, linked to this one (`04-chats-and-folders.md` § Provider switches). Offered only where that provider has a ready account and the chat's host can run it.

The setting is `limitBehaviour` (`resume_at_reset`, `other_account`, `switch_provider`), one shared value on every surface. It replaced account failover that was always on and a separate on/off for resuming at the reset (`autoResumeRateLimit`); a settings file from before it reads on as `other_account` (exactly what on did) and off as `switch_provider` (nothing runs until the user chooses). The server keeps the old key in step for hosts and surfaces older than the setting. What a paused chat will do next is sent with its state (the status's `limit.next`), so every surface says it in the card or bar.

Out of credit and signed out are not limits and are never retried, whatever the setting. A refusal that states no reset is treated as out: the turn stays owed with no timer and the chat says nothing runs until the user continues. When credit is later seen on an account it may use (a key added or signed in again, a reading finding credit, a reset passing), the chat is told so (`creditReturned`) and its card or bar offers Continue; the host does not send the turn itself.

A pause is never retried on a timer before its reset. Only transient errors retry automatically, each attempt shown (`12-error-and-offline.md`). A turn owed for longer than the resume cutoff stays shown as owed for the user to send again rather than running into a changed world.

When every account of a provider is limited, every chat on that provider shows a warning banner naming the accounts and the first to return, counting down. It is a warning, not an error, and clears on its own. It shows only when certain: not while any account has no reading, not while any account is usable, and not when there is no account (the sign-in banner covers that).

### Spending caps

A Bedrock account has a monthly cap. Its spend is the sum of the cost Claude Code reports for each turn and one-shot call that ran on it (`total_cost_usd`) in the current calendar month, UTC, an estimate from Anthropic's list prices and not AWS's bill; every surface that shows it says estimated. When the spend reaches the cap the account is limited until the first of the next month (§ Limits): a turn that would start on it does not. Every run on a Bedrock account is also given a budget, half of what is left of the cap once the budgets of the runs already going are set aside, and Claude Code stops the run when it is spent (`maxBudgetUsd`), so turns running together cannot pass the cap. A run stopped that way says so and is not retried. Raising the cap above the spend makes it ready at once. The server keeps the spend, adding each turn's cost as the host reports it, so a restart never forgets it.

### Signing in

Every surface signs in to every provider, with no terminal and nothing installed; the CLI does the same through `patch accounts` (`17-cli.md` § Commands). The sign-in runs on the server, which keeps every secret it involves (PKCE verifiers, device codes, tokens); no secret reaches a surface. Each sign-in reports progress, cancellation and failure, and is complete only when the server has verified the account. A sign-in always creates a new account, except Sign in again on an existing row, which replaces its credential and keeps its id, label and position. An account already connected cannot be added twice.

- Claude. The server answers with a claude.ai address; the person opens it in any browser, signs in, and pastes back the code the page shows. When the browser is on the server's own machine (the request came over loopback, not relayed by a proxy or tunnel) the sign-in is a loopback redirect instead, the way Claude Code's own login works: the server listens on `http://localhost:<free port>/callback`, claude.ai sends the code straight there, and the surface waits and is told when the account is added, with nothing pasted. The server exchanges it for the year-long, inference-only token `claude setup-token` produces (same client, scope, redirect and lifetime). A started sign-in waits 15 minutes and finishes once; an expired or finished one is refused and started again. A code carrying another sign-in's state is refused without calling Claude; a code Claude refuses is reported in Claude's words; Claude unreachable is reported as that and the code can be tried again. Pasting a `claude setup-token` token is offered beside it.
- ChatGPT. A browser sign-in, or a device code: the server shows a code and an address that any other device opens to approve, which is how a headless host's owner signs in. An OpenAI API key is pasted.
- An ACP agent. An API key is pasted (Settings → Providers on web and mobile, `patch accounts acp sign-in` in the CLI, `POST /api/accounts/acp/<agent>`; Replace key on a row gives that account a new key and keeps its id, label and position). Where the agent names a key check (`apiKeyCheck`; Gemini CLI uses the Gemini key check, one free read-only request) the server runs it first: a refused key is `credential_rejected` and an unreachable provider `credential_unreachable`, and neither stores anything. A key for an agent with no check is stored and the agent's own answer on its next probe or turn says whether it works. The same key twice for one agent is refused, naming the row. An API key, where the agent takes one, is the default: it signs the agent in on every host at once.
- Amazon Bedrock. There is no sign-in: Add account → Amazon Bedrock asks for a name, the host, an AWS profile from those the host lists in its `~/.aws/config` and `~/.aws/credentials` (names only; a host reports them with its other details), the region (filled from the profile's own `region` when it has one), where requests run and the monthly cap, and whether the account is in the order (`auto`, off by default). The server asks that host to check the profile before storing it: the profile must exist there, and where the AWS CLI is installed the host asks it for the profile's current credentials (`aws configure export-credentials --profile <name>`), which costs nothing and reaches no model. A missing profile is refused naming it; expired or absent credentials store the account as signed out. A host that is offline cannot check, and nothing is stored. The same host and profile twice is refused, naming the row.

Every credential is validated by the server before anything is stored. One Claude account is one row: each Claude credential records the Anthropic organisation it authenticates as, read from the `anthropic-organization-id` header on the validating call. A credential whose organisation matches a stored account is refused, naming that row; Sign in again on the same row with the same organisation is a rotation. An organisation that could not be established is "not known", never "different", so the credential is still stored.

#### Validating a pasted token

A pasted Claude token is checked against Anthropic's API (GET /v1/models) with the OAuth bearer and `anthropic-beta: oauth-2025-04-20` headers the host uses for model-catalogue reads.

- `200 OK` → the token is valid; the store write proceeds.
- `401`/`403` → Anthropic refused the token; nothing is written. The reply is `credential_rejected` naming why, shown inline on the row.
- Any other outcome (network error, unexpected status) → inconclusive; nothing is written, and the reply is `credential_unreachable`. "We could not check" and "the token is bad" are distinguishable, but neither stores a token nobody has confirmed.

Anthropic's profile endpoint refuses `claude setup-token` tokens, so an account added by paste shows no email until a host's next credential check resolves one from the OAuth claims and sends it to the server.

### Settings

Settings lists every provider the same way, from one list of providers in which each declares its name, its strategy setting, which limit windows it reports and in what order, where its extra-usage add-on is managed, whether a token can be pasted, and how an account is added. A new provider is a new entry, never a change to the page. Under each provider: its strategy control, its accounts in order, and its sign-in actions. Every surface with a Settings screen — web, desktop and mobile (`15-design-mobile.md` § Settings tab) — shows the same state and offers the same controls, read from `GET /api/accounts/:backendId` and kept live by `settings.changed` (`03-wire-protocol.md` § Settings).

- Above the rows a header names the two columns, Auto and Account. Every row starts with its `auto` checkbox; ticking it puts the account last in the order, unticking takes it out. Rows in the order show the drag handle and their position; rows out of it show neither.
- Each account row shows its label, its email, its state and, behind a ⋯ that opens a small panel floating beside the row, its actions, each with one line saying what it does: `Sign in again` replaces the stored login with a fresh one; `Sign out` keeps the row and forgets the login; `Remove` forgets the account everywhere. Sign out and Remove are confirmed, since each takes the account away from every chat on every host. No row names a host, except a Bedrock row.
- A Bedrock row shows its label with a `Bedrock` tag, then labelled lines: Host, AWS profile, Region, the Monthly bar (spend against the cap, with when it resets) and Spent (`$18.42 of $100 cap · estimated`). A signed-out profile reads `Status: AWS sign-in expired` in the danger colour, in place of the spend lines; Patch shows no sign-in action for it. Its ⋯ offers Edit (the add form, filled in) and Remove.
- Under the rows, the provider's sign-in actions (§ Signing in), each creating a new row. There is no "active" or "default" account; the order is the only ranking.
- Connect, add, sign out, remove, relabel and reorder are REST calls to the server (`01-server.md` § Endpoints). A change is settled when the server has committed it; the reply carries the new list. Whether each host has applied it shows on its Settings → Hosts row; an offline host does not block a change.

Each provider's own settings are exposed under that provider for the user to choose — session retention and auto-delete among them (`04-chats-and-folders.md`) — a shared setting each host writes into the provider's own configuration. Each provider declares which of its settings are exposed in its entry in the provider list, with their kind (days, on/off, or a size in megabytes), their range, the default the provider applies when its configuration holds none ("no limit" where it has none), how the value is written in the provider's own form, and whether the provider's file is JSON or TOML; an ACP agent declares its own in its agent entry (`ownSettings`: the file under the home directory, or under the variable the agent reads instead, and the settings), shown under the agent as `acp:<agent>`. A provider or agent that declares none shows no group unless it carries a note saying why, which Settings shows in the group. Settings, the server and the hosts all read the one list, so no surface names a provider.

- Claude Code declares `cleanupPeriodDays`, how many idle days it keeps a session's files (a whole number from 1 to 3650, default 30), in `settings.json`.
- Codex has no session retention or auto-delete setting: it keeps every session until it is deleted with Codex itself, and its group says so. What its own configuration does offer is its prompt history, `[history]` in the `config.toml` of every `CODEX_HOME` the host runs it with (each account's, and the endpoints'): `history.persistence`, on or off (written `save-all` or `none`, default on), and `history.max_bytes`, a size in megabytes past which Codex drops its oldest prompts (written in bytes, default no limit). The host edits only the `[history]` table's own lines; a `[history]` defined any other way (inline, or as dotted keys) is refused rather than guessed at.
- Gemini CLI declares its session cleanup, `general.sessionRetention` in its own `settings.json` (under `$GEMINI_CLI_HOME`, else the home directory): `enabled`, on or off (default on), and `maxAge`, the days after which it deletes a saved session (written `<n>d`, 1 to 3650, default 30).

This is the one place session retention is set: Settings → Chats has no cleanup setting of its own. Only a chosen value is stored on the server, which refuses an undeclared setting or a value the setting does not take. A host writes a chosen value into the provider's configuration (every other key kept) only when the file does not already hold it, and writes nothing for a setting nobody chose, so the provider's own default stands until the user changes it. A configuration that cannot be edited is left as it is, the others are still written, and the host reports which file and why in its `settings.applied`, which shows on its Settings → Hosts row. Settings shows the chosen value, else the value a host's own configuration holds where hosts report it (Claude Code's), named by host, else the provider's default, and says which of the three it is; a configuration that cannot be read is said so rather than shown as the default. Patch shows what the provider has set and does not override it. The CLI lists them with `patch settings provider [<provider>]` and sets one with `patch settings provider-set <provider> <key> <value>`.

### Usage

Usage shows how close each account is to its provider's limits and when they reset. A Bedrock account is never probed (a probe would be a paid call); its one window is `monthly`, spend against the cap (§ Spending caps), resetting at the first of the next month. The reading is taken, not overheard: an in-turn reading rides on a query, so an account with no credit could never produce one. For Claude the host asks Anthropic directly, per account, from the `anthropic-ratelimit-unified-*` response headers, which arrive on a 429 as well as a 200 (the probe is one `max_tokens: 1` Haiku call; a 429 costs nothing). In-turn `rate_limit_event`s are folded in when they arrive. Probing is every 10 minutes far from a limit, every 3 minutes at 75% of the session or a run-out within 90 minutes, every minute at 90% or a run-out within 30 minutes, on demand (`host.backend_usage_refresh`), and immediately after a turn meets a limit. Readings go to the server, which holds the latest per account and derives the account's state from it; a host is only a reader of an account's usage.

Claude reports three windows: `five_hour` (the session), `seven_day` (the week) and `overage`, the extra-usage pool the other two spill into. Its refusal is what Claude Code shows as `You've hit your monthly spend limit`. A `disabled-reason` of `org_level_disabled_until` means extra usage is off on that account; `org_level_disabled` means organisation policy prevents it. Extra usage is a paid add-on, so an account that never turned it on reports a rejected overage permanently: that is a ready account, not a limit. The per-model weekly variants are not shown.

Each window carries `status` (`allowed`/`allowed_warning`/`rejected`), `utilization` (0–1), `resetsAt` (epoch ms), an optional `disabledReason`, an optional `runsOutAt`, and the account carries `at`, when the reading was taken, which a surface always shows so a stale figure is never mistaken for a live one. From successive readings the host estimates when each pool reaches 98% — the session over the last 45 minutes of the current window, the week over the last 6 hours — making no estimate from one reading, a flat one, or when the reset comes first. The estimate feeds probing, near limit and the display, never account choice.

Each account row shows a line per window it has data for, omitted for a window not yet read, never a zero placeholder. Each line is the percentage, a bar and, with `resetsAt`, a local time (same-day `14:32`, otherwise `Wed 14:32`) with UTC on hover, and `runs out ~HH:MM` beside it when estimated. Every instant is formatted from an epoch in the reader's own zone, never the raw epoch, enum or the provider's prose. A rejected session or week reads as limited. A rejected overage reads as off, in neutral styling, saying nothing has been overspent, with the reason where a reset time would go: `Turn on`, linked to that account's Claude usage settings, or `disabled by organisation`. The row's ⋯ menu has Refresh usage (not on API-key rows): it asks every online host to read the usage from the provider now, past the per-account floor, so a reset shows at once; with no online host it says so.

Usage also appears where the work happens: the composer's context ring opens a popover naming the pool closest to its limit, or the refusal, with every window beside it (`14-design-web.md` § Chat bar), and the New chat screen carries the same one-line summary beside the model (`14-design-web.md` § Model selector).

Settings → Providers shows one card per provider (Claude, ChatGPT and each ACP agent that takes a key), each with its accounts, its own strategy and an Add account button; below them sits "Your own models".

## Surface linking (QR flow)

Any already-linked surface can link a new one.

1. On a linked surface, the user opens Link a device, which has a `Phone | Computer` switch. That surface requests a single-use pairing nonce from the server — authenticated with its own credential — and renders it: Phone as a QR to scan; Computer as a six-character code (§ Short pairing code) to type, shown large with `Waiting · expires in m:ss` counting down, and replaced by a new one when it runs out.
2. The new surface generates its device keypair, takes the nonce from the QR or the short code, and submits the nonce and its device public key to the server.
3. The server validates the nonce, mints a credential for the new surface bound to the nonce and the device public key, and returns it.
4. The new surface stores its credential and connects.

A pairing nonce is single-use and expires after five minutes. The credential is bound to the nonce and the device public key, so it cannot be replayed or retargeted to another device.

**Short pairing code.** A computer cannot scan a QR, and the person is often on a different network from the device that shows the code, so the code resolves through the relay's slot directory. It is six characters from a 31-letter alphabet without look-alikes (no 0, O, 1, I, L), shown `XXX–XXX`, typed in any case, and lives as long as its nonce (five minutes) and is single-use. The first three characters are the public slot, the last three the secret, and the two take different routes so the relay never sees what proves possession:

- The server asks for a code with `POST /api/auth/pair/start` `{ short: true }` and gets `code` beside the nonce. It then claims the slot at its relay with `PUT /v1/pair-slot`, signed with the server's own relay key (the claim names the slot and an expiry of at most ten minutes); the relay checks the signature, stores the slot against the server's channel and public key, and forgets it at expiry. The slot names how the server is reached: its relay channel (the claim above), or, for a server with a public address (`PATCH_PUBLIC_URL`) and no relay channel, that address — the claim then also signs the `https://host` it names (loopback `http` is allowed for a local stack, nothing else unencrypted). The server holds its slots at the relay named by `PATCH_RELAY_URL`, else the default relay (`DEFAULT_RELAY_URL` in `@patch/wire`), using only the directory: it does not hold a channel. A server with neither an address nor a relay cannot make a short code and says what to set.
- The new device asks the relay `GET /v1/pair-slot/<slot>` and is told which servers hold it, rate-limited per address at the relay, and holding up to eight servers per slot. The answer is `{ servers: [{ channel, serverKey }], direct: [{ server, serverKey }] }`: relayed servers in `servers` (the original shape, so a device from before public-address slots still reads it and simply never sees a direct one) and public-address servers in `direct`. For a relayed server the device opens the end-to-end encrypted session to the channel, pinning the server's key from the answer, so the relay cannot stand in the middle. For a direct one it posts straight to the server's address, which TLS authenticates. Either way it sends the whole typed code with its device key to `POST /api/auth/pair/code`, so the secret half and the nonce only ever travel inside the encrypted session or the HTTPS connection to the server, never to the relay. It tries direct servers first, then relayed ones.
- The server finds the code by slot, compares the secret in constant time and, if it matches, completes pairing exactly as `pair/complete` does with the nonce behind it. A wrong secret says so in words and counts: five wrong tries (across everyone) burn that code, after which it answers that the code has expired and the person makes another; the route is also limited per minute, and since every relayed device arrives from the server's own loopback address that limit is the server's as a whole. Five tries against three characters of 31 is about a one-in-six-thousand chance, and a guess costs the guesser the code, not the account. The relay holds only public facts (slot, channel, public key, expiry); a relay that read the slot still cannot pair without the secret.
- Why a slot may name an address instead of requiring a relay channel: a public server is already reachable and a second, tunnelled path to it would add a connection to keep for one request, while the directory is the part that has to be shared. The relay still holds only public facts (slot, address or channel, public key, expiry), the secret half is checked by the server in constant time with the same five-tries burn and per-minute limit (over HTTPS the limit is per client address), and an older relay that does not know public-address claims refuses them, so the server says the relay would not hold the code.
- Codes work only between devices that use the same relay directory; a server on its own relay is joined with the full `patch-pair://` code instead.

**A device has a fixed identity.** Pairing, signing in, creating the account and every WebSocket `hello` carry the device's own `deviceId` and its device name, and the server keeps them on the surface: the app-scoped Android id (stable across app updates and pairing again), the desktop app's operating-system machine id (hashed with an app-specific prefix), a terminal's identity key, and a browser's stored id. The name is the device's own ("Fairphone 4", the Mac's computer name, "Chrome on Mac"). Pairing or signing in again on a device that is already listed updates its entry (its name and credential) instead of adding another. The `hello` is the one path for a device paired before it had an identity as well as a new one: the server updates the surface's record in place, and if another live surface already holds that `deviceId` the one connecting is kept and the other is revoked (and disconnected). A surface that is not a host or hardware (voice device, screen, TV) and sends a `hello` without both fields is refused. Apps released before devices had an identity (desktop and Android up to 1.1.2049) are still served: pairing and creating the account accept a body with no `deviceId` and give the device a fresh entry, and a desktop app that cannot state the computer's id says who it is the way a browser does (a stored id) until its own updater moves it to the server's release. Once, when the server first starts with this model, the rows made before it are merged: the newest of each name and kind is kept and the others are revoked. The server also keeps when a device last connected (to the hour); a device not used for 30 days is offered for removal in Settings → Dictation (`Remove N not used for 30 days`).

## Sign-in by approval

A new browser signs in by asking a device that is already signed in, as on an Apple device.

1. The new surface asks the server to sign in (unauthenticated, rate-limited), naming itself ("Chrome on Mac"). It keeps the private `secret` the server returns with the request id.
2. The server tells every signed-in surface (`signin.requested`) and wakes the phone with a push. Each shows Allow / Deny. A surface that connects later reads what is waiting from `GET /api/auth/signin/pending`.
3. Allow (`POST /api/auth/signin/:id/approve`, authenticated) returns a six-digit code, shown only on the approving surface. Deny turns the request away. Either answer sends `signin.resolved`, which clears the prompt everywhere.
4. The person types the code on the new surface, which redeems it with its `secret` for a credential. The server mints a web credential and records the surface.

A request lasts five minutes and at most five wait at once. The code works once; three wrong codes burn the request. The code is revealed only to an authenticated approve, so naming a request is not enough to sign in. The first sign-in of an account has no device to ask and still uses a credential token (`patch auth bootstrap`).

## Local credentials

Something running on the server's own machine (a scheduled check, an agent driving the web app headlessly) gets a surface credential without another device approving it: `patch-server credential --label <name> [--out <file>]`. The server writes a random secret, owner-only, to `local-admin.token` in its data folder on first start, and `POST /api/auth/local/credential` issues a web credential to whoever presents it. Reading that folder already gives the account's signing key, so the secret asks for no more trust than the machine already holds. One device per label: issuing again renews it, and a label removed from Linked devices is refused rather than restored.

## Relay

A server with no address of its own — one running on a laptop, or behind a home router — is reached through a relay: a rendezvous both sides dial out to. The relay forwards bytes it cannot read.

- The server holds an Ed25519 relay identity (`relay.key` in its data directory, made on first use). Its channel is the first 22 characters of the base64url SHA-256 of the public key, so only the holder of the key can hold the channel: the relay makes a joining server sign a one-time challenge with it. A newer connection from the same server replaces the older.
- A device learns the relay's address, the channel and the server's public key from a pairing code (`05-surfaces.md` § Canonical QR payload). It connects to the channel; the relay tells the server a device has arrived and forwards binary frames each way, labelled so devices cannot see one another's.
- Everything between a device and the server is end-to-end encrypted. The device sends an ephemeral X25519 key sealed to the server's static key; the server answers with its own ephemeral key; each side derives one key per direction from both Diffie-Hellman results, and every message is a XChaCha20-Poly1305 frame whose nonce is an implicit counter. Only the holder of the server's key can read the first frame or answer it, so the device knows it is talking to its server and not to the relay; a frame the relay drops, repeats, reorders or alters fails to open and ends the session. The relay sees which channel, how many devices and how many bytes — never a path, header, body or message.
- Inside the session the device makes HTTP requests and opens WebSockets as though the server were next door, multiplexed as numbered streams. The server ends each one on its own loopback address: a request is made again, as an ordinary request, against the listening server, and a socket opened the same way. The tunnel therefore adds no access: every route needs the same credential it needs anywhere, and a device with only a pairing code can do only what the code allows.
- A host dials the server's address directly (`02-host.md`) when the server has one. A host of a server with none is joined through the relay with `--join`: it runs a loopback listener on its own machine that carries the host's requests and its socket through the same encrypted session, so the host's own code dials a local address and the tunnel adds no access (§ Host registration).
- A relay keeps no state. It limits frame size and devices per channel. Both ends ping to keep a quiet connection from being dropped as idle and to find a dead one: the server pings the relay, and a device pings its server inside the session; two unanswered pings end the connection and it is dialled again. Running one is `11-deployment.md` § Relay.

A host also joins through the relay when the server tells it to rather than when it was installed with `--join`: `server.endpoint` carries the relay `{url, channel, serverKey}` and the host starts the same loopback bridge, remembers it in `server-endpoint.json` and dials the server through it from then on (`11-deployment.md` § Moving the server). The host's key is unchanged and the new server holds the same registry, so no re-registration happens. A host that already reaches the server this way ignores the frame. The target host calls the old server with its own daemon key on `/api/server-move/*` routes that accept a host and refuse a surface, as the surface routes refuse a host.

A server is relayed when `PATCH_RELAY_URL` names a relay; Settings → Account shows whether it is reachable that way and by how many devices.

Beside `/v1/connect` the relay serves the pairing-slot directory for short pairing codes (§ Surface linking → Short pairing code): `PUT /v1/pair-slot` (a server's signed claim, naming its channel or its public address) and `GET /v1/pair-slot/<slot>`. Both relays implement it, the Worker with one Durable Object per slot.

## Host registration (adding a host)

Every host registers its own host, opened from a linked surface. Hosts
are peers and any number may be registered; a second host follows the same
flow as the first.

1. On a linked surface, the user opens Add host (or the first-run Add a computer or server); the surface asks the server for a join code (`POST /api/auth/daemon/join/start`). The server mints a single-use nonce, good for 15 minutes, and answers with the one command that carries it. A server with a public address names it in the command (`curl -fsSL <server>/api/daemon/install.sh | sh -s -- --join <code>`); a server without one, such as a laptop's, names its relay and the release to install instead, and the script it fetches is the release's own `install-host.sh` (`11-deployment.md` § Host installation). The release is the one the server itself serves host builds from (the tag its release mirror recorded, `dev-<version>` or `v<version>` alike); nothing special-cases the dev channel. When the server has no host build, it says why: `release_check_failed` when its last check for releases failed (GitHub's rate limit, no network), naming the failure and retried every few minutes by the server, and `nothing_published` only when the check worked and found nothing; `release_unknown` when it holds a build but not the release it came from. The command is the whole authorisation: nothing is typed or approved on the new machine.
2. The new host submits the nonce and its public key, as the installer's final step. The installer is given the code with `--join`, so the person runs one command and the host appears in Settings → Hosts. When the code names a relay, the installer registers through the relay and the host keeps dialling its server through it (§ Relay).
3. The server registers the host, issues its `daemonKey`, and records the host's self-description (`hostId`, host name, platform, versions). With the `daemonKey` it hands over the voice-session secret every host verifies voice session tokens with (`PATCH_INTERNAL_TOKEN`), so the pairing code is the only thing a person gives the installer. An installer that is not already holding the secret pairs before it registers the service, since the service cannot start without it. A secret is the server's it came from: an installer given a pairing code always takes the secret that pairing hands over, and one pointed at a different server from the one it stored never reuses the stored secret — it asks for a code. Keeping another server's secret leaves every voice session on the host failing its token check.
4. The host stores `~/.patch/daemon.key` and authenticates to the server with it thereafter.

The installer reports where it has got to as it goes (`POST /api/auth/daemon/join/progress`, answered only for a code the server issued; the code names the command it belongs to): connected, download (with its size), start, done, or failed with its reason. The surface that showed the command reads them (`GET /api/auth/daemon/join/status`) and shows the stages. A report never moves the stages backwards, and a code past its 15 minutes reads as expired. The progress is held in memory only: after a server restart the code is unknown (`404`), and the join code itself is gone with it, so the surface says the command is no longer valid and offers a new one rather than retrying. Any other failed poll is retried with backoff and said only once it has gone on for a while.

The code travels in one direction: the server mints it at a linked surface's
request and the installer redeems it. Adding a host therefore starts on a
surface that is already linked, and the very first surface of an account gets
its credential from the server's administrator: `patch-server pair` on the
server prints a pairing code that makes the account the first time it is run
(`11-deployment.md` § Server installation), and `patch auth bootstrap`
(`17-cli.md` § Commands) does the same from a terminal, before any host can be
added.

Registration is per host and idempotent: re-running the installer on a host
that is already registered re-uses its stored `daemonKey` rather than creating a
duplicate host. A host that has been revoked pairs again from scratch.

Adding a host includes provisioning its agent backends (`02-host.md` § Provider
adapters). It signs in to nothing: the shared accounts reach it with its first
settings snapshot (§ Backend credentials).

## Renewal

A surface credential lasts 90 days. When one has run out the server closes its `hello` with 4401 `credential expired`, after an `auth.expired` frame that states the server's protocol, and the surface (phone, web or desktop) keeps its pairing: it renews the credential with `POST /api/auth/renew` and connects with the new one. The request carries the credential, the time in unix seconds and the device key's signature over both (`renewalProofMessage` in `@patch/wire`); no bearer is needed, since the credential has run out. The server checks its own signature on the credential (its expiry aside), that the device signature is by the key the credential is bound to (`surface_pubkey`), that the time is within five minutes of its own, and that the surface is still on the account and not revoked. It answers a fresh credential for the same surface, bound to the same key. A copied credential alone renews nothing. A REST call that meets an expired credential is answered 401 `credential expired`, which does not sign the surface out either.

**Binding the device key.** QR pairing binds the credential to the new device's key. Every other way in does not: an account's first device (`patch-server pair`, `patch auth bootstrap`), a credential link, sign-in by approval, a local credential, and a desktop join, whose key the app does not keep. So on every greeting from a server that renews, a surface whose credential is not bound to its own key binds it: `POST /api/auth/device-key`, authenticated with the live credential, carrying the device's public key, the time and the key's signature over the credential, key and time (`deviceKeyProofMessage`). The server checks the proof and the time window as for renewal and answers the same credential, with the same expiry, bound to that key. This gives the holder of a live credential nothing new: it could already pair a device of its own choosing. A phone or browser that was paired before this binds its key on its next connection and renews from then on, with no new pairing. Each surface keeps its key with its credential (the phone in its app storage, web and desktop in the page's storage); only the public half leaves the device.

**What a surface does** (`verdictOfFrame` / `verdictOfClose` in `@patch/wire`, shared by every surface). Of the 4401 closes, two reasons do not mean the credential is dead (`AUTH_CLOSE_REASONS`): `credential expired`, renewed as above, and `auth error`, the server failing while it checked the hello, which the surface dials again like any dropped link. Every other reason is a refusal and signs the surface out. A refusal of the renewal (403: no device key in the credential, a bad proof, a revoked or removed surface) is final and the surface is signed out (the phone says `Its sign-in ran out and could not be renewed.`). Any other failure, a 404 included, keeps the pairing and is tried again on the reconnect backoff.

**A server too old to renew.** Renewal and device keys arrived with protocol 12 (`RENEWAL_PROTOCOL`). An `auth.expired` from a server below it, or that states no protocol, means the server cannot renew: the surface keeps its pairing, says `Server out of date` (the server must be updated; the device stays linked) and dials again slowly, so it reconnects once the server is updated. It is never a sign-out. A surface binds its key only on a server at protocol 12 or above. Its authenticated calls fail 401 meanwhile; those failures belong to the `Server out of date` condition and raise no toasts of their own, and the toast says it in plain words (`cannotRenewDetail`), the protocol numbers going to the log. A REST 401 never signs a surface out: an old server answers an expired credential with the same bare `unauthenticated` as a revoked one, so only the socket's verdict decides.

**Signed out, in words.** The sign-in or pairing screen a surface lands on says why, per reason, from `signedOutReason` in `@patch/wire` (phone and web alike: removed from your linked devices, linked again, its sign-in ran out and could not be renewed, Patch was reset, no longer recognised).

**Screens and TVs.** A screen's or TV's token never expires (`16-voice-device.md`), so there is nothing to renew. Its control socket follows the same rule otherwise: `/device/control` closes 4401 `auth error` when the server failed while checking the token, and the device dials again; any other 4401 is a refusal and the device drops its token. The display page reads it with `verdictOfClose`. Its account socket is web's, so it already follows the rule above.

## Revocation

Any linked surface can be revoked from the app (Settings → Devices). Server invalidates the JWT and terminates the WebSocket.

Revoking a host decommissions that host's install: its `daemonKey` is invalidated, its WebSocket dropped, and its chats stay readable from the server's record but can no longer run (`04-chats-and-folders.md` § History). Removing a host is confirmed, and the confirmation names how many chats live on it. Other hosts continue as they were. The Manager's home host is refused (409 `manager_home`) while another host is registered: the user moves the home first (`06-threads-manager-speakers.md` § Changing home).

## What's trusted vs untrusted

| Component                 | Trust                                                                                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A host                    | Trusted. Holds the shared accounts' access credentials (never refresh tokens) and provider keys, the provider sessions of its chats, and runs with the host user's full authority — see below. |
| Patch server              | Trusted — you run it. Plaintext content; no end-to-end encryption. Stores every shared credential, encrypted at rest (`01-server.md` § Settings).                                              |
| Webhook callers (Todoist) | Untrusted. Rate-limit, JSONata-filter, no code exec.                                                                                                                                           |
| Phone/web clients         | Trusted via server-issued credential.                                                                                                                                                          |

### The authority of a turn

A turn carries the host user's authority, including `sudo` and `docker` where
that user has them (`02-host.md` § Runtime and installation). Two requirements
follow:

- Every trigger ingress — Todoist, inbound webhooks, cron
  (`08-triggers-and-jobs.md`) — is an entry point to that authority, and each is
  authenticated or secret-gated.
- The installer states what the host will be able to do on the host, once,
  before it registers.

## Provider keys

Provider keys — the API keys for hosted voice, Groq, Anthropic and the other
paid services — are the account's: set and revoked from one Settings →
Connected services page (`02-host.md` § Provider keys). The gate is every other
shared setting's: a live surface credential. They are stored like every other
secret (`01-server.md` § Settings): on the server, encrypted, sent to every
host, and never sent back to a surface, which sees whether each is set and its
last four characters.

## Tokens on the wire

- EdDSA-JWT for surface/daemon-to-server WebSocket auth.
- A secret's value — a backend credential or a provider key — inbound on the
  REST call that sets it, outbound only to a host (in a `settings.snapshot`, or
  a fresh access credential). A refresh token never leaves the server. Never in a response to a
  surface, a report or a log.
- Webhook ingress is gated by the unguessable server-issued jobId in the URL, plus the trigger's own check where the source supports one (see `08-triggers-and-jobs.md`).

## Cross-refs

- QR flow mechanics: `05-surfaces.md`
- Host init sequence: `02-host.md`
- Server endpoints involved: `01-server.md`
