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

A provider is signed in once in Patch and is then available on every host, including hosts added or reconnected later. A backend authenticates against the user's own subscription or account rather than a Patch-held key. Each provider holds an ordered list of named accounts. Accounts, their order and each provider's account strategy are shared settings, held on the server (`01-server.md` § Settings); credentials are stored there encrypted at rest, and a host asks for one as it uses it (§ Credentials on a host). No account names a host and no host has accounts of its own, with one exception: a Claude on Amazon Bedrock account runs on one host's AWS profile and names that host.

- The server alone renews credentials. It serialises renewal and persists each rotated refresh token before handing out the new access credential. Hosts receive access credentials only, never a refresh token: a rotating refresh token held on two machines is spent by whichever renews first and breaks the other. A renewal that fails puts the account in broken with the provider's message.
- Claude Code runs on a sign-in account's OAuth token, passed to the Agent SDK as `CLAUDE_CODE_OAUTH_TOKEN`, or on an Anthropic API key account (`sk-ant-api…`; a sign-in token is `sk-ant-oat…`), passed as `ANTHROPIC_API_KEY`, never both. Whatever `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` the host's own environment holds is stripped first, so the account chosen is always the one that runs.
- An Anthropic API key is validated against `/v1/models` with `x-api-key`, is labelled "Claude API (paid)", takes part in the account order like any other account, and is never probed for usage (it has no subscription windows and a probe would be a paid call). Its row shows "API key" and offers Replace key in place of Sign in again.
- A Claude on Amazon Bedrock account runs Claude Code against Amazon Bedrock with an AWS profile on one host. Patch holds no AWS secret: the account stores its label, the host it runs on, the profile's name, the AWS region, where requests run (the cross-region inference prefix: `auto`, derived from the region by Claude Code, or one of `us`, `eu`, `apac`, `jp`, `au`, `global`) and a monthly spending cap in US dollars. The host passes the SDK `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_PROFILE`, `AWS_REGION`, `ANTHROPIC_BEDROCK_REGION_PREFIX` (omitted for `auto`) and `CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK=1`, and strips `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and any `AWS_BEARER_TOKEN_BEDROCK`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` from its own environment, so the profile named is the one that runs. A run that is not on Bedrock strips Claude Code's cloud switches (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_SKIP_BEDROCK_AUTH`), `AWS_BEARER_TOKEN_BEDROCK` and every `ANTHROPIC_BEDROCK_*` variable, so it cannot quietly run on the host's AWS, and keeps the host's own AWS profile, region and credentials for the agent's shell. Claude Code settings files (`~/.claude/settings.json`, a project's settings) can set environment variables of their own, so the host restates these switches, with an explicit off for those not in use, in the SDK's flag settings, which outrank every settings file; a settings file that sets a variable a Bedrock run needs absent (static AWS keys, a Bedrock bearer token or base URL, a region prefix under `auto`) refuses the run, naming the file and the variable. Model ids are unchanged: Claude Code maps them to Bedrock's. Signing in to the profile is AWS's own (`aws sso login` or however the profile gets its credentials) and Patch never runs it; Claude Code's `awsAuthRefresh` is not set. Claude Code's web search is not available on Bedrock, so those chats have none. A chat runs on a Bedrock account only on its host: the account is offered and accepted as a lock only for chats on that host, and is never in another host's order.
- Codex runs with authentication managed by Patch: its app-server is started with no stored login (no `auth.json`, no keyring entry). The host signs it in with a ChatGPT access token or an OpenAI key asked of the server as the process starts, and when Codex says the token was refused the host asks again with `renew`; the server renews at most once a minute per account on that say-so, and one renewal at a time. Codex never renews on its own.
- An ACP agent (`02-host.md` § ACP agents) signs in with an API key: an ACP account is the agent it is for, a label and the key, held in the shared secrets like every other credential, ordered per agent; the agent's process is given the key of the account it runs on. Each turn picks among the agent's accounts like any other provider's (§ Choosing an account), with one strategy for all ACP agents (`accountStrategy.acp`, priority when unset); with no usage readings, soonest-reset and least-used keep the stored order. An account the agent refuses with a limit or as signed out is skipped: a limit refused before any of the agent's tools ran runs the turn again on the next account at once (§ Limits), and one refused after a tool ran fails visibly rather than repeat the tool. ACP limits state no reset, so an account the agent refuses with a limit is held for one fixed hour and then tried again (the same lapse event as any stated reset), or sooner when it is given a new key. An ACP chat can be locked to one of its agent's accounts like any other chat (§ Choosing an account; the chat's account menu on every surface lists that agent's accounts only). An ACP account is never probed for usage (ACP carries none). Its state comes from what its agent says on each host, reported as that host's `host.account` for the `acp` backend: a limit is a refusal (limited, with no reset), a missing sign-in or a key the provider rejects is signed out, and a turn the agent completed on the account is a reading taken then, which lifts a limit that stated no reset. A new key clears what was said about the old one. The chat status reads this state like any other account's (`12-error-and-offline.md` § Limits and sign-in): a turn that failed on a limited account is Failed with `limit_no_reset` (or `limited` with a reset), never out of credit.
- OpenAI API keys are separately billed sources. API models have ids `openai/api/<model>`, are labelled "OpenAI API (paid)" and are selected explicitly; ChatGPT subscription limits never move a chat onto an API account. No billed generation runs during credential validation.
- A login already on a host (Claude Code's own `claudeAiOauth` login in env `CLAUDE_CODE_OAUTH_TOKEN`, `~/.claude/.credentials.json` or the macOS Keychain; an existing Codex login) is never used silently. Patch signs in itself (§ Signing in) and stores the shared account on the server.

Each host reports, per provider, whether it can run it (the backend is provisioned and its credential check passes) and which models it offers (`02-host.md` § Provider adapters). Whether a chat can run is answered from the account's state on the server and its host's report, never from a host's view of the account: an offline host, or one that has not applied the latest settings, does not make an account look signed out; it receives the account on reconnect and a message sent meanwhile is held for it (`01-server.md`). Until the shared state has loaded nothing is blocked.

### Account states

Each account has exactly one state, derived from the provider's own signals as the adapter reports them (refusals, structured limit fields, usage readings):

- Ready.
- Near limit — usable, with a pool past its provider's warning level or estimated to run out soon.
- Limited until a reset time — a temporary limit with the reset the provider stated. Only the provider's refusal (`rejected`) makes an account limited; a pool nearly used up is still used until the provider says no. A limit is lifted by a usage reading taken after the refusal that shows credit, whether or not the refusal stated a reset; a limit that states no reset otherwise lasts until such a reading.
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

A chat has exactly two modes. Automatic (no account named) walks the account order by itself: whenever the account it is on runs out it moves to the next that has credit, it stays Automatic, and it is back on the first account the moment that one has credit again. Pinned to an account, the chat stays on that account for good: when the account runs out the chat waits for it and carries on by itself when it has credit again, and nothing moves it. A pin is set only by a person choosing an account for that chat, in the chat's account menu or when it or a job that creates it is set up; nothing else sets one — not a surface's default for a new chat, not a spent account, not duplicating a chat, not a limit card, not another chat, not an agent a pinned chat starts (those are Automatic unless the call names an account). A new chat on every surface starts Automatic. A host clears the pins that predate this once: the first time it takes the shared settings after an update, every chat's pin is removed except a pin to an account with `auto` off, which only a person could have chosen (`02-host.md` § Migrations). The menu changes or removes the pin; the chat's state names both the pin and the account of its latest turn, and surfaces show the pin (Automatic when there is none) as the menu's choice. A pinned chat does not move a round-robin on. An account the provider does not have is refused when named; one later removed is ignored and the chat follows the order.

Folder accounts. The shared setting `folderAccounts` lets the user give a folder on a host a Claude account (one entry per host and folder, the deepest folder containing a chat's folder winning). Every chat in that folder, or inside it, is locked to that account the way a person's pin is, and the folder's account outranks any account a spawn names: chats from a surface, runs of a job, chats and agents another chat starts. Work that must stay on one account (a campaign's) therefore runs only there, `auto` off or not: a limit on any other account never moves it, it never fails over, and when its account is limited it waits. It applies only to a chat whose provider holds the account. When an entry is set, chats already in the folder are locked at once; a later spawn takes the lock as it is made. An entry naming an account the server does not hold is refused, and removing an account removes its entries. Only the user sets it.

Each turn records the account it ran on; a failure and a usage reading are attributed to that account, never to the chat. The chat's state names the account of its latest turn and surfaces show it beside the model. When a turn runs on a different account from the previous turn because that one became limited, the chat gets a visible line naming both accounts and when the limited one returns, in the reader's own time. A move that is the strategy working is not news and writes no line.

Two accounts in the same Claude organisation are one pool of credit: they become limited together, and the chat says so.

Chat titles and status summaries run on the account the shared setting `backgroundAccount` names, or, when it is `auto` (the default), the way a turn chooses. Naming an account is the only way one of these calls runs on an account with `auto` off. One-shot calls that are not turns (a title, a status summary) choose accounts the same way and, having no next turn, walk the remaining accounts within the call. The model catalogue, which costs nothing, may read with any connected account, `auto` off included. A one-shot no account can answer resolves to nothing and its caller leaves what it would have set unchanged; one that fails for any other reason fails with the provider's words, so "the model had nothing to say" and "this call did not happen" stay distinct.

### Limits

Running out of credit is a wait, never a failure. A turn waits when no account it may use has credit: every account in the order for an Automatic chat, its own account for a pinned one. It is not started on any of them and no model is asked; it is owed, and the chat shows paused ("waiting for credit"), naming the account it waits on and the earliest reset any of them states; where none states one, it simply has none. No error row is written, no message is sent, and the chat does not read as failed or running. Where nothing it may use is limited but every one is signed out or out of the order, it is refused with that reason instead.

The ledger holds what stops an account per pool: its 5-hour window, its weekly window, the credit one model needs on top of them (extra usage, "this model requires usage credits"), billing that needs a person, a spending cap, a refused credential, and a refusal that names no pool. A refusal records the pool it ran into, and the model for the credit pool; an account out of credit for one model still runs the others. A usage reading names the pools it measured and lifts only those, and only what it is later than. The usage probe measures the two windows, so it can never lift a model's credit refusal: that clears at its stated reset, when a turn completes on the account and model, when the user resumes the chat (which drops what is held against the accounts it may use, so one real attempt is made and a refusal marks it again), or when the account's credentials are replaced. A ledger file that lists entries with no pool is logged and discarded.

The wait ends by itself, on an event and never on a timer standing in for one (`12-error-and-offline.md` § Credit, a wait class): the stated reset passing, or credit being seen — a usage reading taken after the refusal, a sign-in, a cap lifted — on an account the chat may use. Every provider keeps one record of spent accounts, and one choice of account answers every caller; a lapsing reset is an event at the earliest reset, not a sweep. A reading that shows credit on one account releases the Automatic chats (any account in their order) and the chats pinned to that account, and no other. When many chats are released at once their turns start staggered, in the order they were parked: the next starts once the one in front has got past the provider's limit check (its first model output, its end, or 30 seconds with no refusal), so every released chat is running within seconds. If the one in front is refused again, the rest stay parked and the next credit event carries on from the front. A message the provider took is continued on its session with one visible Continue when the wait ends; a message it never took is delivered once, never twice. Choosing another account for a waiting chat releases it at once when that account has credit.

A host restart keeps the wait: a reset that has passed releases the turn once the accounts are known, a reset still ahead is re-armed, and one with no stated reset waits for the first reading that shows credit.

When every account of a provider is limited, every chat on that provider shows a warning banner naming the accounts and the first to return, counting down. It is a warning, not an error, and clears on its own. It shows only when certain: not while any account has no reading, not while any account is usable, and not when there is no account (the sign-in banner covers that).

A chat that is snoozed and gets stuck (a failed turn, a wait for credit) leaves its snooze and returns to the active list, with a line in the chat saying why (`04-chats-and-folders.md` § Snooze).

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

Usage shows how close each account is to its provider's limits and when they reset. A Bedrock account is never probed (a probe would be a paid call); its one window is `monthly`, spend against the cap (§ Spending caps), resetting at the first of the next month. The reading is taken, not overheard: an in-turn reading rides on a query, so an account with no credit could never produce one. For Claude the server asks Anthropic, per account, from the `anthropic-ratelimit-unified-*` response headers, which arrive on a 429 as well as a 200 (the probe is one `max_tokens: 1` Haiku call; a 429 costs nothing). In-turn `rate_limit_event`s are folded in when they arrive. Probing is every 10 minutes far from a limit, every 3 minutes at 75% of a window, every minute at 90%, on demand (`host.backend_usage_refresh`, which the host passes on as `credential.usage_probe`), and immediately after a turn meets a limit. The server holds the latest reading per account, derives the account's state from it and sends it to hosts (`credential.usage_reading`), which only read it; while no connected host is on protocol 21 the server does not probe. A host below protocol 21 probes for itself and reports up. A Codex account's usage is read by a host only while one of its chats' processes runs on it, so an idle account's figures keep the time they were taken.

Claude reports three windows: `five_hour` (the session), `seven_day` (the week) and `overage`, the extra-usage pool the other two spill into. Its refusal is what Claude Code shows as `You've hit your monthly spend limit`. A `disabled-reason` of `org_level_disabled_until` means extra usage is off on that account; `org_level_disabled` means organisation policy prevents it. Extra usage is a paid add-on, so an account that never turned it on reports a rejected overage permanently: that is a ready account, not a limit. The per-model weekly variants are not shown.

Each window carries `status` (`allowed`/`allowed_warning`/`rejected`), `utilization` (0–1), `resetsAt` (epoch ms), an optional `disabledReason`, an optional `runsOutAt`, and the account carries `at`, when the reading was taken, which a surface always shows so a stale figure is never mistaken for a live one. From successive readings the host estimates when each pool reaches 98% — the session over the last 45 minutes of the current window, the week over the last 6 hours — making no estimate from one reading, a flat one, or when the reset comes first. The estimate feeds probing, near limit and the display, never account choice.

Each account row shows a line per window it has data for, omitted for a window not yet read, never a zero placeholder. Each line is the percentage, a bar and, with `resetsAt`, a local time (same-day `14:32`, otherwise `Wed 14:32`) with UTC on hover, and `runs out ~HH:MM` beside it when estimated. Every instant is formatted from an epoch in the reader's own zone, never the raw epoch, enum or the provider's prose. A rejected session or week reads as limited. A rejected overage reads as off, in neutral styling, saying nothing has been overspent, with the reason where a reset time would go: `Turn on`, linked to that account's Claude usage settings, or `disabled by organisation`. The row's ⋯ menu has Refresh usage (not on API-key rows): it asks every online host to read the usage from the provider now, past the per-account floor, so a reset shows at once; with no online host it says so.

Usage also appears where the work happens: the composer's context ring opens a popover naming the pool closest to its limit, or the refusal, with every window beside it (`14-design-web.md` § Chat bar), and the New chat screen carries the same one-line summary beside the model (`14-design-web.md` § Model selector).

Settings → Providers shows one card per provider (Claude, ChatGPT and each ACP agent that takes a key), each with its accounts, its own strategy and an Add account button; below them sits "Your own models".

## Surface linking (QR flow)

Any already-linked app can link a new one. The account's first app is linked from the server's own machine (`patch-server pair`, § Local credentials). Once there has been one, signed out since or not, that is refused (`needs_app`), and a new device signs in by approval (§ Sign-in by approval) or from a linked app. A terminal and a local credential link none.

1. On a linked surface, the user opens Link a device, which has a `Phone | Computer` switch. That surface requests a single-use pairing nonce from the server — authenticated with its own credential — and renders it: Phone as a QR to scan; Computer as a six-character code (§ Short pairing code) to type, shown large with `Waiting · expires in m:ss` counting down, and replaced by a new one when it runs out.
2. The new surface generates its device keypair, takes the nonce from the QR or the short code, and submits the nonce and its device public key to the server.
3. The server validates the nonce, mints a credential for the new surface bound to the nonce and the device public key, and returns it.
4. The new surface stores its credential and connects.

A pairing nonce is single-use and expires after five minutes. The credential is bound to the nonce and the device public key, so it cannot be replayed or retargeted to another device.

An opener that knows what it is linking names it: `POST /api/auth/pair/start` `{ clientType }`. The nonce, and any short code for it, then pairs only that kind of surface. Any other kind is refused with 400 `This pairing code is for another kind of device`, and the code stays good for the device it was made for. Without `clientType` the code pairs any kind, full surfaces included: Link a device does not know what will scan its code, and an app older than the field sends none.

**Short pairing code.** A computer cannot scan a QR, and the person is often on a different network from the device that shows the code, so the code resolves through the relay's slot directory. It is eight characters from a 31-letter alphabet without look-alikes (no 0, O, 1, I, L), shown `XXX–XXXXX`, typed in any case, and lives as long as its nonce (five minutes) and is single-use. The first three characters are the public slot, which is all the relay is told; the code itself is never sent to anyone, not even the server that shows it:

- The server asks for a code with `POST /api/auth/pair/start` `{ short: true }` and gets `code` beside the nonce. It then claims the slot at its relay with `PUT /v1/pair-slot`, signed with the server's own relay key (the claim names the slot and an expiry of at most ten minutes); the relay checks the signature, stores the slot against the server's channel and public key, and forgets it at expiry. The slot names how the server is reached: its relay channel (the claim above), or, for a server with a public address (`PATCH_PUBLIC_URL`) and no relay channel, that address — the claim then also signs the `https://host` it names (loopback `http` is allowed for a local stack, nothing else unencrypted). The server holds its slots at the relay named by `PATCH_RELAY_URL`, else the default relay (`DEFAULT_RELAY_URL` in `@patch/wire`), using only the directory: it does not hold a channel. A server with neither an address nor a relay cannot make a short code and says what to set.
- The new device asks the relay `GET /v1/pair-slot/<slot>` and is told which servers hold it, rate-limited per address at the relay, and holding up to eight servers per slot. The answer is `{ servers: [{ channel, serverKey }], direct: [{ server, serverKey }] }`: relayed servers in `servers` (the original shape, so a device from before public-address slots still reads it and simply never sees a direct one) and public-address servers in `direct`. For a relayed server the device opens the end-to-end encrypted session to the channel, pinning the server's key from the answer, so the relay cannot stand in the middle. For a direct one it posts straight to the server's address. Anyone can claim a slot, so it tries relayed servers first, which sends nothing from the device to an address someone else listed, then direct ones, eight at most; it follows no redirect from a direct one, and a listed address that is the device's own (loopback) is dropped unless the relay it asked is on loopback too, as in a local stack.
- The device and the server prove to each other that both hold the code with OPAQUE (RFC 9807), a password-authenticated key exchange, using `@serenity-kit/opaque` (the `opaque-ke` implementation as WebAssembly, pinned to an exact version). The server registers the code with itself when it shows it. The device sends `POST /api/auth/pair/code/start` `{ slot, request }` and gets `{ attempt, response }`; only a server holding the same code gives a response the device can finish. To a server that does not, the device sends nothing more, and that server has had no more than one guess. The device binds into the exchange the server it actually connected to (the relay key it pinned, or the public address), so a server that merely claims the slot cannot pass the exchange on to the one showing the code.
- The device then sends `POST /api/auth/pair/code/finish` `{ attempt, proof, sealed }`, its device key and name sealed with the exchange's session key (AES-256-GCM). The server checks the proof, completes pairing exactly as `pair/complete` does with the nonce behind the code, and answers `{ sealed }`, the credential sealed with the same key. So a party on the path, even over plain `http` on loopback, can neither swap the key nor take the credential.
- A device learns from the first answer whether its guess was right, so every `start` counts, finished or not. A code answers five from one caller (a relayed device, or an address) and a thousand in all, and then no more: the person makes another. So one caller's wrong guesses cannot spend another's code. Both routes are also limited per minute, per caller. A thousand guesses at five characters of 31 is about a one-in-28,000 chance. What is left is denial only: some two hundred addresses (connections, through a relay that does not tell devices apart) inside the code's five minutes can still spend it. The relay holds only public facts (slot, address or channel, public key, expiry).
- An app from before this exchange knows only six-character codes and refuses an eight-character one itself: it is updated, or given the full `patch-pair://` code. A current app given a six-character code, or meeting a server without these routes, says to update Patch on the other device.
- Why a slot may name an address instead of requiring a relay channel: a public server is already reachable and a second, tunnelled path to it would add a connection to keep for one request, while the directory is the part that has to be shared. The relay still holds only public facts (slot, address or channel, public key, expiry), the exchange and its guess limits are the same, and an older relay that does not know public-address claims refuses them, so the server says the relay would not hold the code.
- Codes work only between devices that use the same relay directory; a server on its own relay is joined with the full `patch-pair://` code instead.

**A voice-only app.** Patch Voice pairs by this flow and declares `surface-voice-app`, and Set up on this phone makes a code that pairs nothing else; its credential has the kind `voice-app`, expires and renews like a phone's, and the server limits it to calls (`07-voice-app.md` § Voice-only app).

**A device has a fixed identity.** Pairing, signing in, creating the account and every WebSocket `hello` carry the device's own `deviceId` and its device name, and the server keeps them on the surface: the app-scoped Android id (stable across app updates and pairing again), the desktop app's operating-system machine id (hashed with an app-specific prefix), a terminal's identity key, and a browser's stored id. The name is the device's own ("Fairphone 4", the Mac's computer name, "Chrome on Mac"). Pairing again on a device that is already listed, with the device key its entry has proved, updates that entry (its name and credential) instead of adding another. The `hello` is the one path for a device paired before it had an identity as well as a new one: the server updates the surface's record in place. A `deviceId` alone is only the device's word, though, so no pairing, sign-in or `hello` takes one another live surface holds, and claiming one signs nobody out: both stay, the newcomer as an entry with no `deviceId`, and the server logs a warning when it connects. Signing out removes a device's entry, which frees its id. A device that lost its key without signing out (its app's data was cleared) is listed twice until the old entry is removed; the new one then takes the id at its next `hello`. Two surfaces that already hold the same `deviceId` (servers before this rule could leave them so) both stay listed until one is removed. A local credential (§ Local credentials) is not a device — it runs wherever its tool does, which may be inside the desktop app on a computer that has its own sign-in — so it takes no device id, and a sign-in for that device never reuses its row. A surface that is not a host or hardware (voice device, screen, TV) and sends a `hello` without both fields is refused. Apps released before devices had an identity (desktop and Android up to 1.1.2049) are still served: pairing and creating the account accept a body with no `deviceId` and give the device a fresh entry, and a desktop app that cannot state the computer's id says who it is the way a browser does (a stored id) until its own updater moves it to the server's release. Once, when the server first starts with this model, the rows made before it are merged: the newest of each name and kind is kept and the others are revoked. The server also keeps when a device last connected (to the hour); a device not used for 30 days is offered for removal in Settings → Dictation (`Remove N not used for 30 days`).

## Sign-in by approval

A new browser signs in by asking a device that is already signed in, as on an Apple device.

1. The new surface asks the server to sign in (unauthenticated, rate-limited), naming itself ("Chrome on Mac"). It keeps the private `secret` the server returns with the request id.
2. The server tells every signed-in surface (`signin.requested`) and wakes the phone with a push. Each shows Allow / Deny. A surface that connects later reads what is waiting from `GET /api/auth/signin/pending`.
3. Allow (`POST /api/auth/signin/:id/approve`, from an app a person drives (§ Callers), ten a minute from one caller) returns a six-digit code, shown only on the approving surface. Deny turns the request away. Either answer sends `signin.resolved`, which clears the prompt everywhere. The new surface learns that Allow was pressed from its own poll of the request's state (`GET /api/auth/signin/:id/state`, with the `secret` in the `x-signin-secret` header, so it is in no address a log keeps; `approved`) and only then asks for the code.
4. The person types the code on the new surface, which redeems it with its `secret` for a credential. The server mints a web credential, records the surface and sends `signin.resolved` again, so the approving surface closes the code saying the device signed in.

A CLI below protocol 21 polls with `?secret=` instead. The server accepts that form while `MIN_HOST_PROTOCOL` is below 21, and it goes when the minimum reaches 21. A CLI that sends the header cannot finish signing in against a server that reads only the query.

`signin.resolved` carries how the request ended (`outcome`): `approved`, `signed-in`, `denied` (turned away, withdrawn by cancelling the code on either device, or locked by wrong codes) or `superseded` (the device asked again). A surface showing the code closes it on any outcome after `approved`, and on `signed-in` shows `<device> is signed in` for two seconds first. A server older than the field sends none, and the code stays up until it is closed or the request runs out.

A request lasts five minutes. One caller may have five waiting (a caller is a network address, an IPv6 one cut to its /64, or a relayed device), so nobody's requests stand in the way of another's. The relay hides its devices' addresses, so a relayed device is a caller by what stands for its address (§ Relay). The server keeps 200 in all; past that, whoever has the most waiting loses their oldest. With several waiting, a surface shows the newest first, so one left behind by a closed tab never stands in front of the device asking now. Requests are kept in an owner-only file in the data folder, so a server restart (every release) does not lose one a person is part-way through approving; an unreadable file is logged and starts empty. A surface whose answer finds the request gone (404: expired, or superseded by the device's newer one) closes that sheet quietly and shows the current pending one. The code works once; three wrong codes burn the request. The code is revealed only to an authenticated approve, so naming a request is not enough to sign in. The first sign-in of an account has no device to ask and still uses a credential token (`patch auth bootstrap`).

## Local credentials

Something running on the server's own machine (a scheduled check, an agent driving the web app headlessly) gets a surface credential without another device approving it: `patch-server credential --label <name> [--out <file>]`. The server keeps a random secret in its sealed store (spec/01 § Starting with no settings), and `POST /api/auth/local/credential` issues a web credential to whoever presents it. It reads as an app, and may do what a terminal may (§ Callers). `POST /api/auth/account` (§ Host registration) and `POST /api/auth/local/pair`, which links the account's first app and no other, ask for the same secret. Opening that store takes the data folder and the server user's key store, which is what signing for the account takes, so the secret asks for no more trust than the server itself holds. One device per label: issuing again renews it, and a label removed from Linked devices is refused rather than restored.

`patch-server pair --recover` asks for the same secret, for a person who can use none of their apps. It takes everything off the account and then pairs one app: every app, Patch Voice, terminal, local credential, screen, TV, voice device and host, and every pairing code, join code and sign-in request not yet used, so nothing anyone held before it opens the account. Each is added again as if new; a host added again is the same host, with its chats. Chats, jobs, hooks and settings stay, and so does the secret itself. A local credential is then issued under another label, as for any that was removed.

Every route that takes the secret also refuses a request that did not come straight from the server's own machine: one through the relay, through a proxy that adds a forwarding header, or from another address. That is not proof of where the caller is. A proxy on the same machine that adds no forwarding header looks like a local caller, and there only the secret protects the route, so neither check stands without the other. No agent may ask for one of these routes.

## Relay

A server with no address of its own — one running on a laptop, or behind a home router — is reached through a relay: a rendezvous both sides dial out to. The relay forwards bytes it cannot read.

- The server holds an Ed25519 relay identity (in its sealed store, made on first use). Its channel is the first 22 characters of the base64url SHA-256 of the public key, so only the holder of the key can hold the channel: the relay makes a joining server sign a one-time challenge with it. A newer connection from the same server replaces the older.
- A device learns the relay's address, the channel and the server's public key from a pairing code (`05-surfaces.md` § Canonical QR payload). It connects to the channel; the relay tells the server a device has arrived and forwards binary frames each way, labelled so devices cannot see one another's.
- Everything between a device and the server is end-to-end encrypted. The device sends an ephemeral X25519 key sealed to the server's static key; the server answers with its own ephemeral key; each side derives one key per direction from both Diffie-Hellman results, and every message is a XChaCha20-Poly1305 frame whose nonce is an implicit counter. Only the holder of the server's key can read the first frame or answer it, so the device knows it is talking to its server and not to the relay; a frame the relay drops, repeats, reorders or alters fails to open and ends the session. The relay sees which channel, how many devices and how many bytes — never a path, header, body or message.
- Inside the session the device makes HTTP requests and opens WebSockets as though the server were next door, multiplexed as numbered streams. The server ends each one on its own loopback address: a request is made again, as an ordinary request, against the listening server, and a socket opened the same way. The tunnel therefore adds no access: every route needs the same credential it needs anywhere, and a device with only a pairing code can do only what the code allows. The server's limits before sign-in (requests a minute, open sockets, sign-in requests waiting) count each relayed device by what stands for its address: a keyed hash the relay sends when the device arrives, so one that keeps reconnecting uses up only its own. The relay makes the key when the server joins, keeps it while the server stays connected and never sends it, so a server learns that two of its devices share an address and never which address, and two servers cannot compare. A relay that does not send it (an older one, or one not told its proxy's header) leaves only the tunnel's id for the device, which is new each time it connects, so those devices together are held to five times one caller's requests a minute. The tunnel bounds the devices, the sockets each may open and what each may leave waiting in the server's memory: 4 MiB until it signs in, then 80 MiB. An answer is read from the server no faster than the relay takes it, and a device with more than its bound of answers unsent may open no more streams. The typed-code routes have their own total (§ Surface linking).
- A host dials the server's address directly (`02-host.md`) when the server has one. A host of a server with none is joined through the relay with a `PATCH_JOIN_CODE` that names it: it runs a loopback listener on its own machine that carries the host's requests and its socket through the same encrypted session, so the host's own code dials a local address and the tunnel adds no access (§ Host registration). The listener answers only a caller holding its key (`02-host.md` § Local listeners), as does the desktop app's.
- A device that has not signed in cannot hold a place against one that wants it. A channel has sixteen places and a relay refuses a seventeenth, so the server's own end of the tunnel keeps one free: when the channel fills, it closes the longest-waiting device that has not shown a valid credential, with the reason. A device also has ten seconds to complete the handshake and then sixty to sign in; a machine installing with a join code counts as signed in from its first progress report, and the installer dials again if its session ends. A signed-in device is never closed to make room. The server's end stamps each request and socket it forwards with an id for the device, and the server says which id signed in; a device cannot set or see it. This does not stop a caller that connects fifteen new devices faster than a real one can sign in.
- A relay keeps no state about a channel. It limits frame size and devices per channel. The hosted relay also limits how often one address may connect (120 times a minute as a server, and as many as a device), refused with 429 before a channel is touched; a relay run as a Node process leaves that limit to its proxy, and knows a caller's address only from the header `PATCH_TRUSTED_PROXY` names (`x-forwarded-for` or `cf-connecting-ip`), which that proxy writes. Both ends ping to keep a quiet connection from being dropped as idle and to find a dead one: the server pings the relay, and a device pings its server inside the session; two unanswered pings end the connection and it is dialled again. Running one is `11-deployment.md` § Relay.

A host also joins through the relay when the server tells it to rather than when it was installed with a join code: `server.endpoint` carries the relay `{url, channel, serverKey}` and the host starts the same loopback bridge, remembers it in `server-endpoint.json` and dials the server through it from then on (`11-deployment.md` § Moving the server). The host's key is unchanged and the new server holds the same registry, so no re-registration happens. A host that already reaches the server this way ignores the frame. The target host calls the old server with its own daemon key on `/api/server-move/*` routes that accept a host and refuse a surface, as the surface routes refuse a host.

A server is relayed when `PATCH_RELAY_URL` names a relay; Settings → Account shows whether it is reachable that way and by how many devices.

Beside `/v1/connect` the relay serves the pairing-slot directory for short pairing codes (§ Surface linking → Short pairing code): `PUT /v1/pair-slot` (a server's signed claim, naming its channel or its public address) and `GET /v1/pair-slot/<slot>`. Both relays implement it, the Worker with one Durable Object per slot. A claim anyone can sign never pushes out one already held: a slot with eight servers refuses a ninth (the server then makes a code in another slot), and one address may make thirty claims a minute, an IPv6 one counted by its /48, which is a whole site. Keys cost nothing, so that limit is what makes filling the directory's slots take hundreds of networks. Lookups are counted per address too, whichever slots they ask for. The Worker keeps each address's count in a Durable Object of its own, so it is exact and the same at every Cloudflare location.

## Host registration (adding a host)

Every host registers its own host, opened from a linked surface. Hosts
are peers and any number may be registered; a second host follows the same
flow as the first.

1. On a linked surface, the user opens Add host (or the first-run Add a computer or server); the surface asks the server for a join code (`POST /api/auth/daemon/join/start`). Only a person's app may ask, or an agent a person has approved (§ Callers). The server mints a single-use nonce, good for 15 minutes, and answers with the one command that carries it. A server with a public address names it in the command (`curl -fsSL <server>/api/daemon/install.sh | PATCH_JOIN_CODE='<code>' sh`); a server without one, such as a laptop's, names its relay and the release to install instead, and the script it fetches is the release's own `install-host.sh` (`11-deployment.md` § Host installation). The release is the one the server itself serves host builds from (`dev-<version>` or `v<version>`, as its signed `release.json` says), and the command runs the script only if it has the sha256 that file gives it. When the server has no host build, it says why: `release_check_failed` when its last check for releases failed (GitHub's rate limit, no network), naming the failure and retried every few minutes by the server, and `nothing_published` only when the check worked and found nothing; `release_unknown` when it holds a build but no signed release naming its install script. The command is the whole authorisation: nothing is typed or approved on the new machine. The code is in the command's environment, never in a process argument or a URL: other users of the machine can read arguments, and request logs keep URLs. The script and the installer refuse `--join` and `--code`, saying to copy a fresh command.
2. The new host submits the nonce and its public key, signed with the private key, as the installer's final step. The installer reads the code from `PATCH_JOIN_CODE`, so the person runs one command and the host appears in Settings → Hosts. When the code names a relay, the installer registers through the relay and the host keeps dialling its server through it (§ Relay).
3. The server registers the host, issues its `daemonKey`, and records the host's self-description (`hostId`, host name, platform, versions). The `daemonKey`'s `sub` is the account's public key, which is all the host needs to verify voice session tokens: they are EdDSA JWTs with `typ` `voice-session`, signed by the server with the account key and checked by the host against the public key in its daemon credential. No secret is shared with a host, so the pairing code is the only thing a person gives the installer. The installer pairs before it registers the service, so a failed pairing leaves nothing registered.
4. The host stores `~/.patch/daemon.key` and authenticates to the server with it thereafter.

The installer reports where it has got to as it goes (`POST /api/auth/daemon/join/progress`, answered only for a code the server issued; the code names the command it belongs to): connected, download (with its size), start, done, or failed with its reason. The surface that showed the command reads them (`POST /api/auth/daemon/join/status`, the code in the body) and shows the stages. A report never moves the stages backwards, and a code past its 15 minutes reads as expired. The progress is held in memory only: after a server restart the code is unknown (`404`), and the join code itself is gone with it, so the surface says the command is no longer valid and offers a new one rather than retrying. Any other failed poll is retried with backoff and said only once it has gone on for a while.

The code travels in one direction: the server mints it at a linked surface's
request and the installer redeems it. Adding a host therefore starts on a
surface that is already linked, and the very first surface of an account gets
its credential from the server's administrator: `patch-server pair` on the
server prints a pairing code that makes the account the first time it is run
(`11-deployment.md` § Server installation), and `patch auth bootstrap`
(`17-cli.md` § Commands) makes it from a terminal and signs that terminal in;
`patch-server pair` then links the first app, which is what adds a host. Making the account takes the server's local-admin secret (§ Local
credentials), so only someone on the server's own machine can do it: reaching a
fresh server over the network is not enough to own it. `patch-server pair`
reads the secret itself; the desktop app's own server and `patch auth
bootstrap` are given it by `patch-server local-secret`, which prints it. A
request without it is refused and no account is made.

Registration is per host and idempotent: re-running the installer on a host
that is already registered re-uses its stored `daemonKey` rather than creating a
duplicate host. A host that has been revoked pairs again from scratch.

Adding a host includes provisioning its agent backends (`02-host.md` § Provider
adapters). It signs in to nothing: the shared accounts reach it with its first
settings snapshot (§ Backend credentials).

## Credentials on a host

A host holds no credential at rest. Its `settings.snapshot` names what the account has (`held`: each account, provider key, endpoint key and MCP sign-in, with a `rev` that changes with the value) and carries no value. When a turn, a voice session or a small job is about to use one, the host sends `credential.request` naming that one; the server answers `credential.response` with the value or the reason it will not. The server checks that the request names the host whose socket it came on, that a chat it names is not another host's, and that it holds the credential, and it logs every grant and refusal without the value. A turn that fails over to the next account asks again for that account.

The host keeps a value in memory, only as long as what asked for it needs:

- a Claude or Codex token or an ACP key lives in the agent process started with it, so an idle process holds it until the process is closed;
- a provider key is kept for 2 minutes after its last use;
- an MCP token lives in the connection, and the agent configuration, made with it.

While the server is unreachable, running processes carry on with what they hold, and a new ask waits and is sent on reconnect: a turn that starts in an outage runs late, never on a stored credential. A host has at most 8 asks out to the server at once and the rest queue behind them, so turns that wake together do not arrive together; the 30 seconds in the next paragraph run from the ask, queue included.

A connected server that has not answered in 30 seconds has not answered: that is its own failure, `CredentialUnanswered`, and says nothing about the credential. It is never read as a refusal, a missing sign-in or a spent account. A turn that meets it waits for the server like one that cannot reach its provider (`12-error-and-offline.md` § No connection), the Patch server being one more origin that reachability watches; no account is marked, `host.unauthenticated` is not sent, no other account is tried and no other credential is used. A credential the server answers for and refuses, and an account that is signed out, behave as they always did. The same holds for a background call (a title, a summary, a model list): it fails as unanswered, on the account it chose, and moves to no other. A read the host makes once and keeps (each voice engine's voices, a voice provider's catalog, ElevenLabs' credits) never keeps an unanswered ask as its result: it holds what it last read and is made again when the server is next heard from, by any answer, even one too late for its ask, or by a reconnect. A Codex process asks as it starts and meets the same failure; a Codex token the server cannot refresh for a process that is already running is not covered, and that turn fails with Codex's own error.

The first snapshot a protocol 21 host applies removes what earlier versions stored: access tokens in `claude-oauth.json`, and Codex's `auth.json` and keyring entries. A login the person made themselves (`existing`) is not touched. The server records each host that has spoken protocol 21 and never sends it values again, whatever it later claims.

**MCP servers.** One of the account's server definitions can carry a secret in its command, arguments, environment or address, so a protocol 21 host is sent a stand-in for each (name and switches, with a mark that changes when the definition or its credential does) and asks for the definition by name (`mcpServer`) as it starts or reaches the server. Credentials for an address are named by the address's SHA-256, never the address. The host's shared pool (`shared-mcp.json`) writes down stand-ins only, and drops what earlier versions wrote.

**The shared Claude Code settings' `env`.** A protocol 21 host is sent `claudeSettingsJson` without its `env` block and never writes one to `~/.claude/settings.json`; the first snapshot removes the `env` Patch wrote there before, by the record of the keys the account manages, and never one a person set. Patch asks for the block (`claudeEnv`) as it starts a Claude run that loads the user's settings, and puts it in that run's environment, so a settings file on the host that sets the same name wins over it. Claude Code run by hand on a host does not get it.

**Open: `apiKeyHelper` and hooks.** The rest of the shared settings text is still sent whole to every host and written to its `settings.json`, so a secret put in `apiKeyHelper`, a hook's command or any other key but `env` is stored on every host. Claude Code reads those from the file.

**What this does not stop.** An agent runs with the host user's authority (§ The authority of a turn). It can read the credential its own turn runs on, and a process that takes the host key can ask the server for any connected account, one at a time. The server does not restrict which accounts a host may run. What is closed is that no host stores the accounts or is sent them unasked.

**Older hosts.** A host below protocol 21 has no way to ask, so it is still sent every credential in `secrets` (never a refresh token) and stores them as before. This ends when `MIN_HOST_PROTOCOL` is raised to 21.

A host or its agent reading the shared settings over the API (`GET /api/settings/shared`) is shown what its snapshot would tell it: MCP definitions and addresses as stand-ins, and the Claude Code settings without `env`.

## Renewal

A surface credential lasts 90 days. When one has run out the server closes its `hello` with 4401 `credential expired`, after an `auth.expired` frame that states the server's protocol, and the surface (phone, web or desktop) keeps its pairing. A socket already open when its credential runs out is closed the same way, within one keepalive ping (15 seconds). The surface renews the credential with `POST /api/auth/renew` and connects with the new one. The request carries the credential, the time in unix seconds and the device key's signature over both (`renewalProofMessage` in `@patch/wire`); no bearer is needed, since the credential has run out. The server checks its own signature on the credential (its expiry aside), that the device signature is by the key the credential is bound to (`surface_pubkey`), that the time is within five minutes of its own, and that the surface is still on the account and not revoked. It answers a fresh credential for the same surface, bound to the same key. The request is one try with its own ceiling of 30 seconds and never waits for the link: the socket's redial waits on it, so a renewal that gets no answer fails at once and the redial's backoff tries it again. A copied credential alone renews nothing. A REST call that meets an expired credential is answered 401 `credential expired`, which does not sign the surface out either.

**Binding the device key.** QR pairing binds the credential to the new device's key. Every other way in does not: an account's first device (`patch-server pair`, `patch auth bootstrap`), sign-in by approval, a local credential, and a desktop join, whose key the app does not keep. So on every greeting from a server that renews, a surface whose credential is not bound to its own key binds it: `POST /api/auth/device-key`, authenticated with the live credential, carrying the device's public key, the time and the key's signature over the credential, key and time (`deviceKeyProofMessage`). The server checks the proof and the time window as for renewal and answers the same credential, with the same expiry, bound to that key.

**Which key may be bound** (§ The record behind a credential). The key on the surface's record always may. A surface with none takes one only from a credential issued in the last 24 hours, so an old copy of a credential cannot make itself renewable with a key of its holder's. For 30 days from the upgrade to this rule, sign-ins from before it may bind whatever their age (the grace's end is kept in `key-binding-grace` in the data folder; when a surface's sign-ins count from, and the key it proved, are kept beside it in `surface-credentials.json`). A phone or browser that was paired before this binds its key on its next connection and renews from then on, with no new pairing. Each surface keeps its key with its credential (the phone in its app storage, encrypted; § On the phone; the desktop app under the system's key store, § On the desktop; web as below); only the public half leaves the device.

**On the web.** The credential is in `localStorage`. In a browser the device key is a WebCrypto key in IndexedDB that signs and cannot be read out, so script that reads the page's storage takes a credential it cannot renew. A browser that kept its key there as a seed moves the same key across on its next connection, with no new pairing; the seed is removed once the moved key has been read back. The seed stays on plain http, which has no WebCrypto; in a browser without Ed25519; and in a desktop app older than § On the desktop, whose shell has to be able to read it.

**On the phone.** The credential, the device key and a screen's token are in the app's MMKV store, encrypted under a key made on that phone and sealed by Android Keystore (the Keychain on iOS), so a copy of the app's files opens nothing. An unencrypted store is copied into the encrypted one, pairing included, and deleted at the next launch. If the key is lost the app stops and says so. The device key signs in the app's own memory: it is not itself a Keystore key.

**On the desktop.** The app's main process keeps the credential and the device key, each in a file in the app's data folder sealed with a key the operating system's key store holds (Electron `safeStorage`). A page asks it for the credential and for signatures; it is never given the key, and its own storage, a readable folder in the same place, holds neither. Where there is no key store the app says so and does not start. Nothing is written in the clear instead.

- On a Mac the sealing key is a login keychain item that opens unasked only for an app with Patch's signature. Another program that asks for it makes macOS prompt the person.
- On Linux it is in GNOME Keyring or KWallet. Electron's `basic_text` store, a password fixed in its source, counts as no key store. A desktop Electron does not recognise needs `--password-store=gnome-libsecret` (or `kwallet6`) to use a keyring it has.
- The Windows app is not built. There the key would be under DPAPI.

What this does not stop: on Linux an unlocked keyring answers any program of the same person, and DPAPI is the same, so there it keeps the sign-in out of files, backups and copies of the disk but not from a program that asks for it. The app refuses to start with a debugging port, and checks every file of its screens as it loads it (`11-deployment.md` § Desktop app hardening, § Desktop web bundle), so neither is a way to act as its page. A program of the same person can still:

- start the app with switches that send its traffic elsewhere (a proxy, a name mapped to another address, a certificate check turned off) or log it, and read the credential off a request; the device key does not travel, so the credential cannot be renewed
- drive the app's window as the person does, where macOS has given that program Accessibility, or on Linux under X11
- on Linux, change the app itself or read its memory: no signature holds an AppImage to what was shipped

An app signed in before this moves over at its first launch and stays signed in, with the same key. Its plain files are replaced by sealed ones. A value removed from page storage stays readable in that storage's files, so the app seals the rest of what the page keeps, clears page storage whole, which rewrites its files, and puts the rest back; a launch cut short in that is finished by the next.

**What a surface does** (`verdictOfFrame` / `verdictOfClose` in `@patch/wire`, shared by every surface). Of the 4401 closes, two reasons do not mean the credential is dead (`AUTH_CLOSE_REASONS`): `credential expired`, renewed as above, and `auth error`, the server failing while it checked the hello, which the surface dials again like any dropped link. Every other reason is a refusal and signs the surface out. A refusal of the renewal (403: no device key in the credential, a bad proof, a revoked or removed surface) is final and the surface is signed out (the phone says `Its sign-in ran out and could not be renewed.`). Any other failure, a 404 included, keeps the pairing and is tried again on the reconnect backoff.

**Signed out, in words.** The sign-in or pairing screen a surface lands on says why in a short title, never a sentence, from `signedOutTitle` in `@patch/wire` (phone and web alike): `This device was removed` (`This phone was removed`), `Replaced by a newer sign-in`, `Sign-in expired`, `Patch was reset`, `Sign-in not recognised`, and `Signed out` for anything else. A device that was never signed in shows none of them.

**A host.** The credential a host registers with does not run out. On every dial the host also signs it with the key it registered (`hostProof`: the time and the signature over `renewalProofMessage`, within five minutes of the server's clock). To a host whose proof holds, the greeting carries a fresh credential (`hostCredential`) once the one it showed is a day old, good for 90 days; the host saves it and uses it from then on. The first proved `hello` with a fresh one ends every credential issued before it, so a copy taken from a host is dead once the host has dialled with its replacement, and a copy alone renews nothing. A proved host is let in on a credential of its own that has run out or been replaced (it was off for months, or restored from a backup), and given a fresh one; a removed host is not. A host that sends no proof, because it is an older build or registered before hosts had a key, is let in on its credential alone as before, and one whose proof does not hold is too, with a warning in the server's log. A host rolled back to such a build keeps the credential it last saved, which then runs out after its 90 days. What this does not stop: a copy of the host's whole folder, which holds the key as well.

**Screens, TVs and voice devices.** The token one is set up with does not expire (`16-voice-device.md`). A screen binds its device key as web does, whenever it was set up, since its token never ran out to begin with: the first key shown is the one it keeps. The token it gets back lasts 90 days and is renewed as above, and from then on it has to prove that key (§ Proof of the device key). The TV app does the same with a key of its own, sealed by Android Keystore, as it starts and every six hours, and renews its token once half its 90 days are gone. A voice device has no key, so its token works until the device is removed. Removing any of them ends it at once. The account socket `/ws` takes a screen's token and refuses a TV's or a voice device's by its kind, whether or not it carries an expiry. The control socket follows the same rule otherwise: `/device/control` closes 4401 `auth error` when the server failed while checking the token, and the device dials again, and `credential expired` for a token to renew; any other 4401 is a refusal and the device drops its token. The display page reads it with `verdictOfClose`. Its account socket is web's, so it already follows the rule above.

## The record behind a credential

A signature is not enough. A surface credential stands only if the server has a record of that surface which is not revoked, and has not been paired again since the credential was issued; pairing again on a device therefore ends its earlier credentials and closes sockets opened with them. A surface's record holds the device key it has proved (from pairing for the phone apps, else from renewing or binding), and when it was last issued. A host's key stands only against that host's own record. Hosts and surfaces have separate records and are revoked separately: an id that names one never stands in for the other.

**Where it is kept.** The row is in `registry.json`. When its sign-ins count from and its device key are in `surface-credentials.json`, so that an older server, which reads the registry strictly, still starts after a rollback. Once `key-binding-grace` exists, a server that finds the credentials file missing or unreadable does not start: restore it from a backup of the data folder.

## Proof of the device key

A credential is a file, and a copy of it works from anywhere until it is ended. So a person's app (§ Callers) also shows that it holds the device key the credential is bound to.

**On its socket.** After the `hello` and before `auth.ok` the server sends `auth.challenge`, random and used once, to every person's app of protocol 31 or later whose key it has. The app answers `auth.proof` with the key's signature over the credential and the challenge (`connectionProofMessage` in `@patch/wire`). An app that cannot sign answers without a signature. One that does not answer is closed `auth error` and dials again.

**On a REST call.** To a server of protocol 31 or later the app sends `x-patch-device-proof`: a time in unix seconds and the key's signature over the credential and that time (`requestProofMessage`). It stands for five minutes either side of the server's clock, as a renewal's does, and the app signs a new one each minute.

**An app that has proved its key is held to it.** From its first good answer on, a connection or a call with that credential and no good proof has a terminal's rights, whatever protocol it states: it answers no sensitive card, opens no terminal, browser or screen, and a call that needs a person's app is refused `403 needs_device_proof`. Signing in again on the device starts afresh. Which apps are held is kept in `proving-surfaces.json` in the data folder, a file of its own so that an older server still starts after a rollback. An app put back to a build from before proof signs in again to get a person's rights back.

**A screen or a TV** proves its key the same way, and without it has no rights at all: a call is refused `403 needs_device_proof`, and a socket is closed without the token being called dead (`auth error`, or `4426` for a page of an older server, which reloads), so the device itself comes back once its clock or its page is right. Its control socket has no challenge: it is opened with the proof a REST call carries, in the same header or, from a browser, as the subprotocol after the token. Because that proof holds the time, it is what holds a screen or TV to its key; a screen whose clock is wrong can give none and goes on as before.

What this does not stop:

- A TV whose app, or a screen whose page, has never proved a key is let in on its token alone, and so is a copy of it. For a screen that ends the first time it loads the page of a server that has this rule, for a TV once it has installed an app that has a key. A voice device has nothing to prove with, so a copy of its token works until the device is removed.
- An app that has never proved its key, because its build is older than protocol 31, keeps a person's rights on its credential alone, and so does a copy of that credential. This ends when `MIN_SURFACE_PROTOCOL` becomes 31, once every supported build sends proof. A new sign-in proves its key from the first connection after the key is bound.
- A copy of the key as well as the credential. How well each app keeps its key is in § Renewal.
- A proof read off a call in flight, which vouches for calls with that credential until it is five minutes old.

## Revocation

Any linked surface can be revoked from the app (Settings → Devices). Server invalidates the JWT and terminates the WebSocket. `POST /api/auth/revoke` takes `kind` (`surface` or `host`) to say which an id names; without it, a surface of that id is meant, else a host.

Revoking a host decommissions that host's install: its `daemonKey` is invalidated, its WebSocket dropped, and its chats stay readable from the server's record but can no longer run (`04-chats-and-folders.md` § History). Removing a host is confirmed, and the confirmation names how many chats live on it. Other hosts continue as they were. The Manager's home host is refused (409 `manager_home`) while another host is registered: the user moves the home first (`06-threads-manager-speakers.md` § Where special threads run).

## What's trusted vs untrusted

| Component                 | Trust                                                                                                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A host                    | Trusted with the work of every host on the account, not with the account's settings (§ Callers). Holds the credentials of the work it is running, in memory (§ Credentials on a host), the provider sessions of its chats, and runs with the host user's full authority — see below. |
| Patch server              | Trusted — you run it. Plaintext content; no end-to-end encryption. Stores every shared credential, encrypted at rest (`01-server.md` § Settings).                                                                                                                                    |
| Webhook callers (Todoist) | Untrusted. Rate-limit, JSONata-filter, no code exec.                                                                                                                                                                                                                                 |
| Phone/web clients         | Trusted via server-issued credential.                                                                                                                                                                                                                                                |

### Callers

Every request carries a caller: a surface, a host, an agent, a device or the public. The caller, its scopes and its expiry come from the connection the request arrived on (the credential it presented, or the socket a host authenticated), never from a field the request states about itself. One route table lists, for every route, the scopes that may call it and what an agent may do there, or that it is the local administrator's (§ Local credentials); a route that is not in the table stops the server from starting. A second table says the same for every frame a surface may send on its socket (`caller/frames.ts`), a frame inside a `change` included. It is read for each frame, comes before the frame's own rules and replaces none of them. A credential minted from another carries the same scopes or fewer.

The hosts of one account are one network. A person at any host's command line may do to any chat, job, folder, file or log on any host of the account whatever they may do on that one: the server finds the host that has it, so a caller never needs to know where a thing is. Without a surface credential of its own (`17-cli.md` § Auth) that command line may read the account's hosts, chats, jobs, accounts and settings, and may not change account settings, accounts, provider keys, hooks or memories, or mint join codes and device tokens: it is refused `403 needs_person`, naming the action. A host's memory files still sync both ways. The event tail a host relays (`patch logs`) carries every chat of the account and which hosts are online.

An app a person drives is the web, desktop or phone app. Some things need one, because the credential of a terminal, or one made on the server's own machine (§ Local credentials), is a file an agent may read, and a screen is a tablet anyone in the house may touch: answering a sensitive action, changing Sensitive actions or a chat's Always allowed areas, seeing, letting in or turning away another app (`needs_app`, § Surface linking), opening a terminal, a browser or the screen of a host over the socket, adding a host, a device or a screen, starting or confirming a server move, which hands the account's signing key to the new host, writing a message hook, since a hook runs on every host, giving outside content full access, seeing a stored webhook secret (`08-triggers-and-jobs.md`), telling a chat what the person pressed, marked, answered or said, and reporting a bug or switching automatic reports on, since an agent acts on what a report says. A crash that anything but a person's app reports is kept on the server and becomes no issue. A terminal and a local credential are refused `403 needs_person`, naming the action. An app that has proved its device key, and on this connection or call does not, has a terminal's rights (§ Proof of the device key). The CLI keeps the rest of the account's API, removing a device or a host among it.

A screen has only what its page does: the chat list, a chat's thread and pages, calls, dictation and timers. It answers no permission card of any kind, and what it sends to a chat is taken only where the owner trusts everyone who speaks to it (`16-voice-device.md` § Who is speaking). A TV has the timers and its control socket, a voice device its control socket alone.

A host vouches for which of its chats is asking. A request it relays for a chat's agent names that chat, and the server counts it only for a chat its record puts on that host. The rules for the agent are the same whichever host it is on and whichever host the target is on. A host below protocol 22 may send such a request without naming the chat, which reads as the host itself, so it is told `agentsControlChats` is off whatever the setting: its agents then reach only their own chats until it updates.

#### What an agent may do

An agent acts freely on its own chat and that chat's lineage: a chat it started and the chat that started it, a subagent and its parent included, one step each way. The server keeps the step on the started chat's row, so the check reads the rows named and no others. It also starts work in its own chat's folder, on its own host and in its own chat's mode or a stricter one (over the API a start that names no mode is judged by the mode new chats get), creates jobs held to the same limits that last as long as the chat, reads the lists of hosts, models, accounts and webhooks, and follows a sign-in it started. What it starts keeps the chat's switched-off tools off, whether made with a tool or over the API (`02-host.md` § Tools switched off).

Anything beyond that is a sensitive action. `packages/wire/src/sensitive/` holds the one list; each has an area, a fixed title, and the values from the request that a person is shown.

| Area          | What it covers                                                                                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting work | Work outside the chat's folder, on another host, in a wider mode than the chat's or hidden; anything a subagent starts; trusting a folder                                                                                                          |
| Other chats   | Seeing, messaging, stopping, snoozing or changing a chat outside the lineage, the Manager's included, using or moving its call, and replacing or deleting a saved template                                                                         |
| Jobs          | Seeing, changing or running a job that is not the chat's; a job that outlives the chat, starts hidden chats or joins another job's chats; running unsaved changes; a job's full access to outside content; a script or gate from a restricted chat |
| Webhooks      | Reading what a webhook received, subscribing, changing webhooks and groups, showing a secret                                                                                                                                                       |
| Computers     | A host's folders, files, components, Claude Code MCP servers, screen rules, browser sign-ins beyond the chat's own open sites, the signed-in browser and the screen from a restricted turn, diagnostics, name, update, stop and removal            |
| Account       | Accounts, provider keys, settings, hooks, memories, the server, the event tail, signing a device out, pairing a device, join codes and device tokens, and any part of the API made for a person                                                    |

Reaching a chat in the lineage is enough for its area, except for what gives the chat more than it has (a wider permission mode, trusting its folder, a public link to its artifact) or changes a template it saved, and except in a turn outside content started (§ Sensitive actions).

#### Sensitive actions

One account setting, `sensitiveActions` (Settings → Agent), decides about all of them:

- Off refuses.
- Ask, the default, puts a card in the chat.
- Always allow runs it.

A person can also always allow an area in one chat, from its card. The server keeps these with the account and lists them in Settings, where each can be removed; they go with the chat.

A list of the whole account is a sensitive action of its own: every chat, a search of every chat, what the person wrote across chats, the folders chats used, and every job. It answers with everything or with a refusal, never with less than was asked for. Finding one chat or job by its name or id looks first in the chat's own lineage and jobs, and asks only when it is not there.

Some things still ask under Always allow and in a chat always allowed the area. Each action in the list says whether a use of it is one (`everyTime`), and a request with any such part asks as a whole:

- Minting a credential: pairing or approving a device, a join code, a device token. Only an app that may mint one approves it.
- Giving a job or subscription full access to outside content.
- Opening a webhook to whoever posts first, who sets its secret (`08-triggers-and-jobs.md` § Handshake window): arming it, or making one that way, on its own or in a job's body.
- Making every computer run a command: creating, editing or turning on a message hook, or a settings write that adds one to the Claude Code settings text. That is a hook there, hooks turned back on, a plugin or where plugins come from, or a key that holds a command. The text is compared as parsed, piece by piece, so a write that only takes one away, or changes something else, is an ordinary settings change. `env` in that text is not counted.

Taking access away, and turning off or deleting a hook, follow the setting as any other action does.

A turn started by outside content is asked about every time too, whatever it asks for (`08-triggers-and-jobs.md` § Outside content), its own chat and its lineage included. Such a turn does three things in its lineage unasked: it reads; it sends a message that goes marked as outside content's (`patch_send_to`, without a goal or the waking of an archived chat); and it stops a chat such a turn started, until anything else is sent to that chat. The server names those three and asks about the rest, so an action added later is asked about too. After a server restart it no longer knows which chats those are, and asks. No card for any of these offers Always allow, and the server refuses one sent for it.

No setting or approval lets an agent change Sensitive actions or the Always allowed list, inside a larger write included, answer an approval, or act as a chat it is not (`403 never_for_agents`). The routes a host takes over the server with (`/api/server-move/*`, one of which hands over the account's signing key) are closed to agents too, and so is writing a job's command or gate over the API: a chat writes one through its own host, which holds it to the chat's shell tool, folder and keys. An agent's new job never names its own id, over the API or through its host: an id already used is answered with the job that has it, which is the agent's to ask to see. Trying a gate over the API is closed for the same reason. A subagent may not message a chat or place a call by any route: that is its parent's, and no approval lifts it. A turn outside content started is refused every such request that would tell a chat something (a message, a goal, a job, a hook, a memory, a setting, a new template): only its host's own tools mark what it sends as that content's (`08-triggers-and-jobs.md` § Outside content). A change an agent makes to a webhook or a job is never the person's own, though they allowed it, so it takes the job's full access away. The files that hold a host's keys are refused too, on any host and whatever is approved (§ The authority of a turn).

These rules are apart from the chat's permission mode, which governs its own tools: a chat in bypass still asks for a sensitive action.

#### Asking a person

The server decides, for its own routes and for a host's (`03-wire-protocol.md` § Sensitive actions). A host with no link to the server, or on a server too old to ask, refuses and says so.

- The card is an ordinary approval in the chat (`02-host.md` § Questions are not approvals), so it expires, is stopped and brings a hidden chat into view as any other does. A subagent's shows on the first chat above it that is not a subagent, and names the subagent; Always allow counts for that chat.
- One request is one card, however many actions it needs. The first gives the title and the others are named under it. An approval covers all of them or none. Always allow is offered only when they share an area.
- It shows everything that would run, the text an agent wrote set apart as plain text with hidden characters marked, in a name such as a setting's as in a value. A request too long to show whole (a name over 40 characters, a value over 1,000, a command or message over 20,000, more than 12 settings at once) is refused and nobody is asked. What a request holds that its action has no words for is shown as sent, in the body or the query; in the query of a read it only picks a part of what the card names, so it does not change whether it asks. The webhook tools' calls follow the same rule. A secret is never shown: a card says there is one, and a webhook's own secret is masked in the filter a chat gives.
- Ten cards may wait on one chat and 100 on the account. Past that a request is refused.
- An answer counts only when the server receives it on the connection of an app a person drives, and that app could do the thing itself. A host's word counts for nothing, so neither a spoken yes nor a notification's button approves one.
- An approval is for the exact request that was shown, by the agent's chat, and works once within the hour from asking. The request is resolved before it is asked about (a folder to its real directory, a file on any host to its real path, `02-host.md` § Files), and one that has changed by the time it runs is refused. Identical requests waiting at once share a card, and one of them runs.
- Some actions' approvals last: a list of the whole account, whose card covers every page and every search, and using the signed-in browser on a site, which only a restricted turn asks about. One is good until that turn or its hour ends, for the chat its card is on and that chat's subagents, and it ends when the chat is archived or deleted. The server still checks every use, so the setting, and signing out the device that approved it, count at once. The card says how long it lasts.
- An approved request to the server runs with the authority of the person who approved it, except that stored secrets stay masked.
- An agent refused or not answered is told which, that nothing ran, and how to carry on. Expiry is not a refusal: it says nobody saw the request. If the call ended before the answer came (a shell command that timed out), the chat is sent a message, and the approval stays good for the same request until its hour ends.
- An approved update or stop of a host carries through the restart it causes: it runs once, and the chat that asked is told how it went.

A host too old to ask has its agents refused with a message to update it (`host_too_old`).

#### What approvals do not protect against

Approvals hold an agent that works through Patch. They are not a wall between an agent and the computer account it runs under.

- Same-user access. An agent runs as the same user as the host, so it can read any file that user can, including the host's local key. With that key it can call the host as a person would. Patch refuses tool calls and commands that name its key files, but it reads a command as written, and a shell can build a path that the check does not see.
- Detached processes. The command line refuses the local key when it can see that a chat's process started it. A process that has detached from its chat, or been handed to another parent, is not recognised.
- Windows. The command line cannot trace which process started it, so that check does not apply. The other checks do.
- Opening a site. A chat that opens a tab on a site in the signed-in browser has that site's sign-in from then on, so naming other sites on a card limits what a call takes in passing, not what a chat may visit.
- The screen. A person allows a restricted turn one call as it is written, and a click is only a place in the last picture: what is there can have changed. The host holds back any turn's input while a card it raised waits (`02-host.md` § Screen control); it does not know of a card another host raised, so one shown in an app on this screen could be pressed.
- Folder swap. A folder is fixed to the real directory when the person is asked and checked again just before the work starts. A directory swapped between that last check and the start is not caught.

Closing the first three needs agents to run as a separate user or in a sandbox.

### The authority of a turn

A turn carries the host user's authority, including `sudo` and `docker` where
that user has them (`02-host.md` § Runtime and installation). Two requirements
follow:

- Every trigger ingress — Todoist, inbound webhooks, cron
  (`08-triggers-and-jobs.md`) — is an entry point to that authority, and each is
  authenticated or secret-gated.
- The installer states what the host will be able to do on the host, once,
  before it registers.

Within the host, a turn calls Patch as its own chat and no other. Each chat's
agent holds a token for that chat alone, and the control socket reads the caller
from it (`02-host.md` § Control IPC), so a Patch tool cannot act as a different
chat. The host's local key and the secret the tokens derive from are `0600`
files of the same user the agent runs as, and whoever reads them can call as
anyone. Two things stand in the way: the provider's sandbox, where one is on and
denies the read, and the refusal below.

**The host's keys are refused to a chat.** Before a tool runs, in every
permission mode, bypass included, the call is read and refused when it names one
of these files in the Patch home, or would read a folder that holds them
(`packages/host/src/keyGuard.ts`):

- `local.key`, `chat-token.secret`, `host.key` (`daemon.key` before it) and
  `daemon-identity.json`: calling as the host, as any chat, or to the server;
- `identity.key` and `credential.jwt`: a person's own sign-in for the CLI, which
  gives more than a host has. They are refused in `~/.patch` and
  `PATCH_CONFIG_DIR` too, where the CLI keeps them apart from the host;
- `claude-oauth.json`, `daemon-secrets.env`, `machine.json`, `shared-mcp.json`,
  `openai/**/auth.json` and `turns/*/mcp-servers.json`: files that hold, or held
  before a host was upgraded, provider and MCP credentials.

Writing one is refused as reading it is, since a secret the agent chose is as
good as one it read. A path is followed through `~`, `$HOME`, `$PATCH_HOME`,
symlinks, `..`, wildcards and an earlier `cd`. A command that names the Patch
home and one of these files is refused even when it only mentions them.

A restricted run (`08-triggers-and-jobs.md` § Outside content) may name nothing
in the Patch home but its attachments, its own agent's folder, and its chat's
folder where that is in there. This is asked at each call, so it ends when the
restriction does.

Where it is asked:

- Claude Code: a `PreToolUse` hook on every tool, MCP servers' included.
- Codex: a `PreToolUse` hook given on its command line, with the user's own hooks
  left as they are. A chat does not start unless Codex says it trusts the hook.
  The hook is not told of a restriction, so a restricted turn on Codex is held to
  the key files only. Nor is it told when a command runs in a folder other than
  the chat's: a key file's bare name is refused unless the chat's folder has a
  file of that name.
- ACP agents: when the agent asks permission. One that runs a tool without
  asking is not seen.
- `patch_watch`, and the command of a job or gate a chat writes: by the host, as
  it is started or saved, whichever agent asks.
- A file a chat shows or publishes: by the host, of the real path, as it opens it.

**What this does not stop.** It reads the call, not what the call does. A shell
that sets out to reach a key still can: a path assembled at run time (from
variables, encoded text or a program's own string handling), a script written to
disk and then run, a program that walks the home folder, an MCP server that opens
files by some other name, or the memory and environment of the user's other
processes. A turn also holds the credential it runs on and its chat's own token.
So this stops the plain read an agent is talked into, and is not a boundary
against one that is trying. Closing it takes keys the agent's user cannot read:

- the host's keys, and the processes that use them, under an operating system
  user of their own, with agents run as another; or
- the keys in the platform's key store, released only to the signed host program.
  Linux's usual key stores answer any process of the same user, so this serves
  macOS only; or
- every agent in a sandbox that denies the Patch home, which not every provider
  has.

## Provider keys

Provider keys — the API keys for hosted voice, Groq, Anthropic and the other
paid services — are the account's: set and revoked from one Settings →
Connected services page (`02-host.md` § Provider keys). Who may change them is § Callers. They are stored like every other
secret (`01-server.md` § Settings): on the server, encrypted, handed to a
host as it uses one (§ Credentials on a host), and never sent back to a surface, which sees whether each is set and its
last four characters.

## Tokens on the wire

- EdDSA-JWT for surface/daemon-to-server WebSocket auth.
- A secret's value — a backend credential or a provider key — inbound on the
  REST call that sets it, outbound only to a host (a `credential.response`; in a
  `settings.snapshot` only to a host below protocol 21). A refresh token never leaves the server. Never in a response to a
  surface, a report or a log.
- Webhook ingress is gated by the unguessable server-issued jobId in the URL, plus the trigger's own check where the source supports one (see `08-triggers-and-jobs.md`).

## Cross-refs

- QR flow mechanics: `05-surfaces.md`
- Host init sequence: `02-host.md`
- Server endpoints involved: `01-server.md`
