# Chats and Folders

## Chat model

A chat is one agent session pinned to a host and a folder on that host. Analogous to running an agent CLI inside that folder on that host, except the session is persistent, routable, and observable from other surfaces.

- Identity: `chatId` (ULID, prefix-matchable like Happy's session IDs).
- Host: `hostId`, chosen at spawn alongside the folder and fixed for the chat's life. Moving to another host starts a new linked chat there (§ Moving to another host). A chat on an offline host stays visible and readable, and a message sent to it is held by the server, on disk so a server restart does not lose it, and delivered when the host reconnects (`12-error-and-offline.md` § Host-offline UX). A new chat for an offline host is accepted too (§ Spawn).
- Name: short human-readable label for the sidebar. 2 to 6 words in sentence case, written by a small job (`02-host.md` § Small jobs) from what was said in the chat (a Codex/ChatGPT chat is titled on its own model, like its goal check, since a Codex-only host has no Claude account) and stored in `meta.json.name`. The job is asked in the background when a user message is accepted, so a long-running turn never delays the title, and, while the chat still has no name, when the turn ends, with the agent's reply added. It may answer that the conversation does not say what the chat is about yet ("continue", a lone image); the chat then stays unnamed until the next message or turn end. There is no retry timer: a failed attempt is logged and waits for the same two moments. Only ordinary chats are named (special threads keep their fixed names). Until a title lands, `name` stays `null` and the surface shows "New chat" (never the folder basename: two chats in one folder would then carry the same title, and it reads as a real name rather than as "not named yet"); the title comes only from the summariser, so a raw `[Attachments]` path stays out of it. Renameable from any surface: a rename stores the name in `meta.json.name`, and clearing it to empty stores `null` so the surface goes back to "New chat". Because the summariser is only triggered over a chat whose `name` is still `null`, a rename is never overwritten — including one made before generation lands. A rename is not activity: the chat keeps its place in a list sorted by recency. Special threads are not renameable.
  **Ambiguous titles.** When a title is shared by chats on more than one host, a list row names its host (the host's name, as on the chat bar) beneath the title, on web and phone; a title unique to one host, or repeated only within one host, carries no host.
- Current status: what a chat IS to the user, carried on `chat.state` as `statusKind` + a one-line `statusSummary` (not shown in the sidebar; other surfaces such as notifications and the snooze sheet still use it). Three kinds put a chat in the list and one keeps it out — `question` (blocked on the user: an answer, a decision, or a thing only a person can do in the world), `report` (not blocked, but the agent has elected to say this is worth seeing) and `complete` (finished, nothing outstanding — a hidden job that ends `complete` does not come into the list; it stays in Hidden, § Chat model). A permission prompt is the fourth way into the list but is not a kind: it is a live request derived from `pendingPermissions`.
- Done: a declared `question` raised by `patch_ask_human` is cleared by **I've done it** (the action card and the Needs-you bar in the chat, the row's menu — `chat.ask_done_request`, REST `POST /api/chats/:id/ask-done`) or by the agent calling `patch_ask_human` with `done: true`. Either removes the mark and any goal hold. The user's button also sends the agent the turn `Done: <task>`; the agent's own does not. **Reject** beside it (`chat.ask_done_request` with `rejected`, REST `POST /api/chats/:id/ask-reject`) clears the ask the same way and sends `Rejected: <task>`, so the agent carries on without it. Done with nothing outstanding is refused.

  **Generated vs declared.** Most statuses are GENERATED: a cheap model summarises what the agent did in the settled turn — read from the agent's final reply only, generated once that reply is complete, never from the user's request — in at most 80 characters so the row shows it whole. A summary the model returns over that length is dropped (logged), never cut with an ellipsis. The pair is in-memory only, cleared the instant another user message is accepted (including one queuing behind a running turn) so no surface shows a status predating the message on screen. A `question` or `report` set by the agent's own tool call — `patch_ask_human`, `patch_report` — is DECLARED, and is a different kind of fact. It is persisted to `meta.json`, so it survives the host restart every deploy performs; it outranks the generator, which may not overwrite or demote it; and it is cleared by a USER turn (a `report` when the message is accepted; a `question` only when the turn that message started settles without the agent re-declaring it, so a new message never cancels "needs you" mid-turn), because a machine turn is the chat carrying on, not evidence anybody read it. A `report` also clears when a surface opens the chat (`chat.focus_change`): it stands only until it has been seen, so it never keeps a snoozed chat on screen after that. Opening is not activity; the chat's time does not move. Declaring takes the chat out of Archived, one-way, and shows it through Hidden while it stands (§ Chat model).

  **A notification does not unhide its chat.** `patch_notify` takes its source chat out of Archived, one-way, but leaves Hidden alone: the notification is how the user is reached, and a hidden chat stays hidden. It does not set a status — the row carries no `statusKind`. A chat that wants into the list declares a status (`patch_report`) or asks a question.

- Lifecycle: chats run forever in storage, and history is retained. The UI inbox treats them as unread / read / archived (see `14-design-web.md` § Chat lifecycle): new activity → unread (`·`); user visit → read (`✓`, subtly greyed). Read is user-driven only. There is no auto-archive — a chat stays in the active list until it is manually archived (the chat bar's archive icon or the sidebar row's archive button).

  **Archived means stopped.** Archiving is how the user says "this is finished", so an archived chat never runs anything: archiving stops the running turn (as Stop does, including any permission request it is parked on), drops every queued message, cancels its pending self-wake, stops every `patch_watch` task it owns, and abandons any turn paused until a reset or waiting on a transient retry — on EVERY branch the chat has, not only the active one (§ Parallel branches): a side branch mid-turn is stopped and its own queue dropped right alongside the active branch's. Nothing the chat set in motion fires afterwards, so nothing the chat did can bring it back. The server shows the archive the moment it accepts it, on every surface, and drops every message it holds for the chat then; the host's own reports of the chat's status are heard only once the host has applied the request (`01-server.md` § Host inbox), so an archive made while the host is away or busy stays archived, and the chat comes back only by the messages and declarations below. Archive always works: a chat with a wake, a loop, an open goal, running watches or sub-agents, or a running turn is archived like any other, and the answer to `POST /api/chats/:id/archive` is `{ok, cancelled}` naming what it stopped (`turn`, `wake`, `goal`, `watches`, `agents`), so the caller says it in plain words ("Archived. Cancelled its wake Monday 09:00.") — a surface as a confirmation toast, the CLI in its output, the Manager's voice in its reply. It is never refused for pending work and has no `force`; an older client that still sends `force: true` is answered the same way. A chat that is working in the background without bothering the user is not archived — it is hidden (below).

  Archive is sticky against being merely opened or resumed: an archived chat stays archived when it is opened, resumes after a restart, or sits idle. But a MESSAGE landing in it starts it again: the user's own composer or a job tick into a `continue` chat un-archives the chat before the turn runs. Another agent's `patch_send_to` does the same, but only when the sender says it means to: sent to an archived chat, on whichever host, it is refused by the server (`target_archived`, nothing delivered, no goal set) until the agent resends with `confirmArchived: true`, which needs no agreement from the user, and then its result says the target was archived (`targetWasArchived: true` with a note). It comes back to where it was before it was archived: a chat that was hidden (§ Chat model) returns to Hidden, unless the message is the user's own, which brings a hidden chat into the active list (another agent's `patch_send_to` does not). Un-archiving is one-way: nothing re-archives the chat afterwards except archiving it by hand again (the chat bar's or sidebar row's archive icon, or the chat-panel banner's Unarchive control for un-archiving without sending anything). Archiving the chat you are currently reading moves you on with it: the chat leaves the active list, any other tab showing it closes, and the tab you were reading opens the next chat in the sidebar's drawn order — the row that was below it, the nearest row above it if it was the last one, or the top of the list if it had no row of its own (a snoozed chat, say), and the new-chat screen when nothing active is left. This holds however that chat was archived (its header icon, its sidebar row, the keyboard shortcut, or a bulk/project archive that included it), and when the archive was made on ANOTHER surface: a surface showing the chat when its `chat.state` arrives as archived moves on the same way (the web opens the next chat; the phone goes back to the chat list), once, and a surface that archived the chat itself does not move twice; unarchiving never navigates. Deleting a chat is a recoverable soft-delete — it moves to a Deleted section and can be restored (nothing is hard-deleted from the surface). Delete and restore are person changes like archive: through the host inbox, shown at once, and an archive then a delete made while the host is away leaves the chat deleted when the host returns.

- Snooze: a chat can be snoozed until a moment in time (Gmail's snooze). Snooze is a separate axis from `status` — a snoozed chat is still `active`; it carries a `snoozedUntil` ms-epoch timestamp. While `snoozedUntil > now` the chat is out of the active list and appears in the sidebar's Snoozed section with its wake time, whatever state it is in. When the snooze ends the chat returns to the active list unchanged. See § Snooze below.
- Hidden: a chat can be hidden — running, but out of the active list. Like snooze it is a separate axis from `status`: a hidden chat is `active`, carries `hidden: true` on `chat.state` (persisted in `meta.json`), and is drawn only in the sidebar's Hidden section. It is how a job whose runs are background noise keeps them out of the way (the action's `startHidden`, `08-triggers-and-jobs.md` § Action), and it is the opposite of archived: a hidden chat is expected to be doing something, an archived one never is. The persisted `hidden` is the person's intent, changed only by Hide/Show, a job's `startHidden` at creation, and the user's own message, which un-hides it for good. What `chat.state` carries is derived from it: a hidden chat is shown while it has something that has come to need the user since it was hidden (`hiddenAt`). Hiding a chat that already needs them, or hiding again one that came back, keeps it in Hidden until something new does. What counts is the host's rule for a chat that needs the user: a declared `question` or `report` (§ Chat model), a pending permission decision or `AskUserQuestion` (`02-host.md` § Permission mode), or a turn that failed — and goes back to Hidden the moment that is cleared, answered or (a question) expires, without the agent being told. Nothing else touches it: another agent's `patch_send_to`, a self-wake, a job tick, a `patch_watch` finishing, a turn re-sent after a usage limit. The Hidden section's row (and the hidden chat's banner) carries Unhide, which un-hides without sending anything (`chat.hide_request { hidden: false }`). Archiving a hidden chat stops it like any other but leaves `hidden` set: it has no effect while the chat is archived, and it is where a host message starting the chat again returns it to (§ Chat model). A hidden chat that FINISHES stays in Hidden: nothing archives a chat automatically, so a job's chat is never in Archived unless a person put it there, and a `patch_ask_human` or `patch_report` from it reaches the user by showing it through Hidden, as above, rather than out of Archived. Its next message starts it again, hidden. Special threads cannot be hidden. The user hides a running chat from the chat bar's ⋯ menu (web) or the row's long-press sheet (phone) — `chat.hide_request { hidden: true }` — and the AGENT is told: the next turn carries a note (§ Notes to the agent) saying the chat is now in hidden mode (or, when it leaves Hidden, no longer in it), the way an edit to the goal is. Hiding then showing before that turn says nothing.

- Pinning: `folder` is set at spawn and holds for the chat's life.
- Many per folder: each `cd ~/projects/x && patch new` creates a fresh chat in that folder. Projects are just folders with ≥1 chat.
- Subagent: a chat created by another chat's `patch_agent` carries `meta.subagent: { parentChatId, label, outcome? }` for its whole life — never cleared, never on any other chat. Its record lives exactly where every other chat's does (`~/.patch/chats/<chatId>/`); the field is what makes it a subagent rather than a separate storage shape, and what every listing (this section, search, `patch_list_chats`, the sidebar) excludes it on. Full lifecycle/durability/permissions contract: `02-host.md` § Background work.

## Spawn

Caller provides:

- `hostId` — the host to run on. Required. A spawn naming an unregistered host
  is an error. One naming an offline host is accepted: the server holds the spawn
  in that host's inbox, the chat exists at once under the `chatId` the device chose
  (optional; the server allocates one without it), and the host starts it on return.
- `folder` — absolute path on that host. Paths are scoped to their host: the same
  string on two hosts means two different directories.
- `model` — optional, and from that host's catalogue (`02-host.md` § Model
  catalogue). The chat starts on the model named here, or on the host's last-used
  model when it is omitted, and can be changed later (§ Model). It selects the
  backend the chat runs on. A host records the model of each chat spawned on it,
  so the last-used value follows the host rather than the surface that asked,
  and a host carries one from its first successful catalogue read (`02-host.md`
  § Model catalogue) — so a spawn on a newly added host needs no model. Until a
  host has read a catalogue it has none, and a spawn there that names no model is
  an error saying so. When the account's default model belongs to a provider
  with no account on that host able to run it (signed out, or out of usage), the
  server starts the chat on the first catalogue model whose provider has one;
  if none does the default stands. Surfaces show the same choice.
- `account` — optional. Names one of the provider's accounts and locks the
  chat to it; without one the chat is Automatic and each turn's account follows
  the provider's account strategy (`10-auth.md` § Choosing an account).
- `prompt` — optional initial prompt.
- `parentChatId` — optional, for spawns from a special thread (tracked for observability).

Host:

1. Generates `chatId` (ULID) and validates the folder exists on this host.
2. Starts the first turn through the provider's adapter (`02-host.md`), in `folder`, with Patch's MCP server and the chat's permission mode (`02-host.md` § Permission mode).
3. Captures the provider's session id from the adapter as the chat's `sessionId`.
4. Writes `~/.patch/chats/<chatId>/meta.json` (chatId, provider, sessionId, folder, createdAt, name=null until first turn finishes).
5. Records the adapter's events as the chat's entries (§ History).
6. Emits `chat.spawned`.

A refused spawn creates no chat, but it does not lose the message. The refusal is
reported against the `chatId` the spawn was allocated, and a chat-scoped error
reaches every connected surface — but a surface builds a chat row out of any
`chatId` it has not seen before, so the refusal alone would draw a nameless,
folderless row for a chat that does not exist and never will (it is absent from the
chat list, so nothing later corrects it). The refusal therefore also names that
`chatId` back to the caller as one to retract, and the caller drops the row.
Retracting is idempotent and final: a duplicate or late-arriving error for a
retracted chat does not redraw it, since the error frame and the refusal travel
separately and can arrive in either order.

What stays is the surface's own new-chat draft (`14-design-web.md` § New chat
drafts), not a chat: the message the user sent, with the folder, host and model
chosen, is kept as a failed draft that lists in the sidebar with the reason it
failed, and opens on the new-chat screen with the error and a Resend. Resending
spawns afresh from the draft as if it had just been sent; success consumes the
draft, another refusal leaves it failed with the new reason. The user discards it
like any draft. A spawn refused after the chat was already shown (the host's
refusal arrives late) turns back into a failed draft the same way, and the user is
moved onto it. The failure marker belongs to the surface it happened on and is not
synced; the message is, as any draft is. A long message is therefore never lost to
a refused spawn. The user still hears of the failure once, by the toast
(`12-error-and-offline.md` § Principles), and the failed draft is where it stays.

## Model

A chat's model can be changed at any point in its life, from any surface
(`14-design-web.md` § Model selector). The host owns the value and persists it
with the rest of the chat's state, so a change outlives a host restart instead
of quietly reverting to whatever the host was last used on.

A change takes effect on the chat's NEXT turn. Each turn is its own call to the
backend resuming the same session, and the model in force is read as the turn
starts, so a change made while a turn is running leaves that turn alone. The
surface says which turn the change applies to rather than implying the running
one switched.

The model named must be one the host's catalogue currently offers (`02-host.md`
§ Model catalogue). One that isn't is refused naming it, and the chat stays on
the model it was already running — never rounded to a near match. A chat keeps
one provider for its life: the picker changes the model within it, and choosing
a model of another provider is a provider switch (§ Provider switches), which
starts a new chat.

Changing a chat's model does not change the host's last-used model. Last-used
records what new chats start on, and a mid-chat change is scoped to the one chat
it was made in — repointing every future spawn from it would be a change the user
did not ask for and cannot see.

The host reports the chat's current model in the chat's state, so every surface
holding that chat converges on it: two windows open on one chat always agree
about which model it is on.

Also reachable as a composer built-in: `/model <name>` typed in the composer
changes the chat's model the same way the picker does, without opening it —
matched case-insensitively against the host's catalogue by id or label,
uniquely-abbreviated names accepted (e.g. `/model opus` where only one
catalogue entry contains "opus"). A bare `/model` or a name matching nothing
or more than one entry is a usage error naming the problem, and no change is
sent. A name matching another provider's model opens the provider switch, as
the picker does.

### Provider switches

Switching to a model of another provider starts a new chat linked to the old one,
on the same host and in the same folder. The surface asks the server to draft it
(`POST /api/chats/:id/continue {model}`), which stores a new-chat draft (`14-design-web.md`
§ New chat drafts) naming the chat it continues, and the surface opens it on the
new-chat screen. Its first message is the draft the user reads, edits and sends:
that message is the only context that carries over. The starting text is drafted
from the server's record of the old chat, with no model call, so it works while
the old chat's host is offline: one line naming the old chat, its model, host and
folder, then the last request and how the last reply ended, and every request
still unanswered, each quoted. The user can keep it, change it or clear it, and
nothing reaches the new model except what the sent message says. A host refuses a
model of another provider on an ordinary chat (`provider_switch_needs_new_chat`),
so a surface too old to draft a linked chat cannot switch one in place.

Sending the draft spawns the chat with `continuedFrom` (`POST /api/chats`), and
once the host confirms it the server records `continuedFrom` on the new chat and
`continuedIn` on the old one, and stamps both on every `chat.state` it sends. A
chat is continued once: drafting or spawning a second continuation of the same
chat is refused, naming the newer chat. Surfaces show the two as one continuing
thread: one row in the chat list (the newest chat; an earlier one keeps its own
row only when its continuation is deleted), and a divider at the start of the
new chat naming the chat it continues and the models either side of the switch,
with a matching divider at the end of the old chat naming the chat that
continues it. Each divider opens the other chat; the earlier chat's messages are
read there rather than drawn above the new chat's. The old chat stays as it was,
readable and able to continue on its own provider.

The Manager and Speakers change provider in place instead (`06-threads-manager-speakers.md`).

When every account of a chat's provider is out of credit, and another provider
the chat's host can run has a ready account, the out-of-usage banner and the
limit card offer Change provider. It opens the provider switch onto the first
model of the other provider in that host's catalogue; the request that met the
limit is still unanswered, so the drafted first message carries it. With nothing
usable on the other provider, or no model for it in the catalogue, the choice is
disabled with the reason.

### Moving to another host

Moving a chat to another host is a deliberate user action and works exactly as
a provider switch does: it starts a new chat on the target host, linked to the
old one, whose first message is a visible draft the user reads, edits and sends,
with Patch's drafted summary as the starting text. No provider session is
copied or carried across; the new chat's session starts from that message. The
two chats show as one continuing thread, with a divider naming the hosts either
side of the move, and the old chat stays as it was on its own host.

Web (chat bar ⋯ → Move to…), mobile (chat ⋯ → Move to…) and the CLI
(`17-cli.md`) call `POST /api/chats/:id/move {hostId, folder}`, which creates
the linked new-chat draft and answers with it; web and mobile open it on the
new-chat screen, the CLI prints its first message, and sending it spawns the
chat as any draft does (§ Spawn). The draft keeps the chat's model. Nothing is
asked of either host, so a chat whose host is offline moves the same way. The
picker lists every host (offline ones disabled), the chat's own host included
for a move to another folder there, then the chosen host's folders,
pre-selecting the one named like the chat's current folder, else the first that
host offers; any absolute path can be typed. The Manager moves the same way (Manager ⋯ → Move to…, Settings → Manager → Home host) but keeps its id and its record: sending the draft does not spawn a new chat. The server switches the chat's row to the new host, so the old host's entries are refused from then on, reads the record's high-water mark, and queues `chat.moved` to both hosts and the draft to the new one. The old host stops the thread and keeps its folder; the new host continues the record from `nextSeq`, on the branch the chat was on (`chat.moved` carries the branch list and active branch, so an edited chat does not fall back to its main branch). The provider session stays behind, and so does every branch's, so the draft's summary is the new session's first message. An agent that moves it this way is asked for as moving the Manager, and its prompt reaches the Manager as a message from that agent's chat.

## Effort

A Claude-backend chat can carry a thinking-effort override (`low`, `medium`,
`high`, `xhigh`, `max` — the SDK's own `EffortLevel`), changeable at any point
in its life from any surface (`14-design-web.md` § Effort control), the same
way its model is. `null` (no override) is itself a valid choice, meaning the
model's own default governs — unlike the model, which always has some value,
a chat can have no effort override at all.

A change takes effect on the chat's NEXT turn, read as that turn starts, for
the same reason a model change does: a running turn is left alone. The host
persists the chosen value with the rest of the chat's state, so it survives a
restart, and reports it on the chat's state so every surface holding the chat
converges on it.

Codex has no equivalent option. A chat on that backend has no effort to set;
a request to set one is refused.

Also reachable as a composer built-in: `/effort <level>` typed in the
composer changes the chat's effort the same way the picker does. Unlike
`/model`, a bare `/effort` is not a usage error — it clears the override,
since "no override" is itself a value effort can hold. A level matching
nothing is a usage error naming the offending text, and no change is sent.

## History

- The record: the server holds Patch's record of every chat, one append-only log per chat in Patch's format, independent of any provider (`principles.md` § History ownership; storage in `01-server.md`). It has one entry per message, tool call, result, artifact, permission decision, note to the agent and turn boundary, and it is the source for display, search, paging and every surface. A tool result too large to keep inline, or one carrying an inline image, is moved out of line into a content-addressed blob store and replaced by a reference.
- One writer: a chat's entries are written only by its host. The host translates the adapter's events into entries, numbers them (`seq`) and sends them through its outbox (`02-host.md`); the server stores them in that order and never renumbers. A host taking over a chat (a replaced host, a move — § Moving to another host) continues from the server's highest stored `seq`.
- `nativeRef`: each entry carries the provider's own id for the message or turn it came from. Native edit, rewind and branching address the provider through it (§ Branching); nothing else reads the provider's session.
- The provider's session: stays on the host in the provider's own format, written only by the provider. Patch never reads it for display, never edits, strips or rebuilds it. A Claude chat keeps its session in its own Claude config dir (`~/.patch/chats/<id>/claude`), into which the user's skills, agents, commands, plugins, settings and `CLAUDE.md` are linked at spawn. Older hosts also kept a copy of it under `~/.patch/chats/<id>/native/claude`; nothing reads that, and the host removes it once at start, first moving a session that has no copy of its own into the chat's config dir so it can still resume.
- Access: surfaces read history only from the server, asking for what is new since a position and for older pages before a position (`03-wire-protocol.md`); a host never answers a history request. A request can name a `branchId` — absent means the chat's active branch — and this is how the Side threads panel (`14-design-web.md`, `15-design-mobile.md`) pulls a tab's content: a side branch's messages are not broadcast live (§ Parallel branches), so the panel reads them this way, while the branch is `running` and once more on open otherwise. A branch's track is its own entries plus its ancestors' up to (and, for a side thread, including) the message it forked from — an edit fork excludes the edited message itself, since the fork provides its own replacement.
- A failed turn is a quiet system note in history, never the harsher live `chat.error` — the record never carries `chat.error` itself (it isn't a lasting fact about the chat, unlike the turn's own outcome).
- Command turns: a slash command is recorded as the user sent it, `/name args`, with the arguments trimmed. Its expansion and output are the command's internals and are not recorded as user turns. The live message and its entry are one entry with one `seq`.
- Harness prompts: a prompt the harness sends on its own (Claude Code's "Continue from where you left off." on resuming an interrupted transcript, say) is recorded as the harness's, labelled so, never as a message from the user; its reply is recorded as the provider gave it.
- Retention: Patch's record is kept forever, never pruned. A provider's own session retention and auto-delete are that provider's settings, shown per provider in Settings (`10-auth.md`) and never overridden by Patch; a session the provider deletes is handled as § Resume describes.
- Encryption: the record is stored unencrypted; server and host disks are trusted. See `10-auth.md`.

### Notes to the agent

Patch tells a chat's agent about things that happened outside its turns — the chat being hidden, a goal set or a periodic reminder, hook advice, a document edited or commented on, a side thread sending back — only by an ordinary message in the chat's record, sent through the provider's interface. Each note is its own entry (`chat.note`, `03-wire-protocol.md`) with a label, shown in the transcript as a quiet collapsed row the user can open to read exactly what the model was sent. A note waits until the chat's next turn is accepted, goes ahead of that turn's own message, and is then cleared; a turn can carry several. Nothing reaches the model that the record does not show (`principles.md`).

The labels are `Hidden`, `Goal set`, `Goal cleared`, `Reminder`, `Hook advice`, `Hook failed`, `Document edited`, `From <branch>`, and, for the rest of what Patch tells the agent: `Broadcast digest` (a special thread), `Meeting context`, `Voice conversation` and `Voice hand-off` (`07-voice-app.md`), and the restart notices `Turn interrupted by restart` (and `… (pending decision)`), `Turn moved to another model` and `Turn restarted on a new session` (`12-error-and-offline.md`).

What the model receives is plain text: a header line `[Note: <label>]`, the body, then `[End note]`, at the front of the turn's message. It is not markup the provider treats specially, and a body that contains the end line has it escaped so it cannot close the note early. Only leading blocks are notes; the same words in the middle of a user's message are the user's own. The entry's seq is allocated ahead of the message's, so a replay from the provider's transcript, which holds the note and the message as one user turn, splits them into the same two entries at the same seqs. A restart re-send keeps the interrupted turn's own prompt inside its note, so the entry shows it in full while the user's message reads `Carry on`.

## Resume

Each turn resumes the chat's provider session through the adapter's own resume. Turns keep running through a host restart and the host reattaches to them (`02-host.md`); a turn genuinely cut off shows as interrupted with Continue (`12-error-and-offline.md`).

A provider session that is gone — deleted by the provider's own retention, refused as unresumable, failed twice in a row, made by another provider (a chat switched in place before linked chats), or never recorded — stays gone. Patch does not rebuild it. The chat stays readable from the record, `sessionId` is cleared, and a divider in the transcript (a `system` message flagged `sessionGone`) says the model's memory of the chat ended there and why. The next message starts a new provider session that knows nothing of what came before. To carry context over, the divider offers Start a linked chat: the provider-switch flow on the chat's own model (§ Provider switches), whose drafted first message the user reads, edits and sends; it is not offered once the chat has been continued. A turn re-sent on a fresh session after its session failed carries a note saying the new session has no memory of the chat. A job's `continue` action into such a chat still runs.

A turn on another account of the same provider resumes the same session; the provider's own resume carries it across accounts. Codex opens only threads kept in the account's own home, so the host links the thread's one file into the home of the account it moves to. Patch never carries a session into another provider, and never adds unseen text to a message: "Continue" after a stopped turn sends exactly "Continue".

A chat whose folder no longer exists is found when the chat is loaded (`02-host.md` § Chat loading) and flagged `folderMissing` in its own `meta.json`. An archived or deleted chat is flagged quietly: no per-start warning, no status change, nothing returns to the active list. Any other chat is reported failed with `folder_missing`, so the reason input fails is visible before the user types. The flag clears when the folder is back.

## chat_state (live)

Separate from history. Built by the server from its chat index, its status and its record, and returned by `patch_peek` (`06-threads-manager-speakers.md` § Cross-chat toolset):

```typescript
type ChatState = {
  chatId: string;
  name: string | null; // sidebar label
  folder: string;
  chatStatus: ChatStatusInfo | null; // the server's status, 12-error-and-offline.md
  status: 'active' | 'archived' | 'errored' | 'deleted'; // lifecycle
  statusSummary: string | null; // the one-line status the chat last wrote
  goalSet: GoalSetView | null; // the chat's goal, § Goals
  pinned: boolean;
  pinnedAt: number | null;
  snoozedUntil: number | null;
  model: string | null;
  lastUpdated: number;
  lastMessages: {
    role: 'user' | 'assistant';
    sender: MessageSender;
    content: string;
    seq: number;
    ts: number | null;
  }[]; // latest 20 messages of the track
  lastMessage?: string; // the latest assistant message
  eventCount: number; // entries in the chat's record
};
```

Not persisted, and no host is asked for it: a chat whose host is offline returns the same as any other, and its `chatStatus` says `host_offline`. It names no host: an agent reads a chat by its id alone. `patch_peek` and `patch_history` also return `pending`, what the chat is waiting on a person for: the requests the surfaces' history carries (every open question, and approvals while the chat is waiting for the user, on the chat's active branch), then its open decision cards (`type: 'decision'`, each as surfaces get it), then each `patch_post` that still asks the person for something (`type: 'post'`, `01-server.md` § App items). What is settled, withdrawn or answered is not in it. The `events` slice `patch_peek` returns alongside it is the latest page of the server's record.

A chat's status is decided by the server alone, from the facts its host reports, and surfaces display it as sent (`12-error-and-offline.md` owns the statuses and their transitions). A host going silent mid-turn makes the chat "host offline", never a stale running or a false failed; when the host reattaches it reports the turn it kept running, or the turn that was cut off, and the status follows.

## Stopping

`patch chats stop <id>` calls interrupts the turn through the adapter (in-flight tool calls and the model turn). Chat metadata is retained; a later message resumes the chat's provider session automatically. A stop ends the turn for the cause `stopped`, stating `stoppedBy` (`user` for the surface's Stop, `other` for everything else that stops a chat: a manager, an agent, the CLI, a guard, an archive); only a stop by the user holds the chat's goal until the next turn starts and draws a "Stopped" line (`02-host.md` § Turn control). The stopped turn raises no completion notification (`09-notifications.md` § A turn the user stopped). Stop reaches this chat's turn and the tool calls in flight in it, and nothing else: wakes, timers, watches, processes the chat left running, other chats and other agents are untouched, each with its own stop. There is no per-command cancel; Stop is the only way to end a running command.

## Message queueing

Parity with the agent's type-ahead: a user can keep sending messages to a chat that is already `running` a turn. The host queues input behind the in-flight turn and runs queued turns serially, in arrival order, once the current turn finishes.

- Server-run queue. Every chat runs on a session (`02-host.md` § Chat sessions), so a message sent behind a running turn is handed to the host at once; the host's session holds it, and cancel, edit and send now go to the host. The server holds a message only for a host that is away or short of memory, or while an earlier one is still waiting. It acknowledges it (`chat.input_ack`), announces it (`chat.queued`) and keeps it on disk, so the queue survives a host restart and a host being offline. The server decides when it goes in: when the host can take it, it sends everything waiting, in order, as plain `chat.input` frames and reports the chat as still running until the queue is empty, since an idle report between two queued turns would read as finished. Cancel, edit and send now (`chat.unqueue_request`, `chat.edit_queued_request`, `chat.promote_request`) act on the server's queue when the message is there and go to the host when it is not. Send now stops the running turn and sends that message and every message above it; the ones below stay queued, in order. The queue takes every message: side-branch and voice-device messages, a host that is offline (held until it returns, and failed with a notice after seven days), and the turns the host starts itself (a goal resubmit, a self-wake), which reach the server as `host.queue_input`. The host keeps no queue of its own. A message the server has handed over stays the queue's own, in flight, until the host acknowledges it (`chat.input_ack`), and the chat reads running from that fact meanwhile. If the host's next snapshot for the chat holds nothing (no turn running, none about to start, none owed or retrying) and it never acknowledged the message, the host dropped it: the queue takes it back as waiting and sends it again, and the host answers a repeat. An edit's fork or a side thread for an offline host waits in the queue the same way and goes out when the host is back. A message stalled behind a tool call that never returns stops the turn (`chat.promote_request`) so the queue drains, and a host whose memory is critical is handed nothing until it recovers. A chat that idles while its host is unreachable is reported idle as it is, not as running, and what waits goes the moment the host attaches again. Archiving a chat drops what the server holds for it.
- Delivery state. Each `chat.queued` carries `delivery` { `when`, `reason?`, `since` }, the server's own account of when that message goes in, re-sent with the same `localId` and `queueSeq` whenever it changes (and in the replay a surface asks for). `when: 'tool'`: handed to the running turn at its next tool boundary (the chat's provider takes input mid-turn and no message needing its own turn is ahead of it). `when: 'turn'`: runs as its own turn once the running one ends, or at once when none is running. `when: 'held'`: nothing goes in until `reason` clears — `approval` (an approval the person has not answered), `host_away`, or `memory` (the host is too short of memory to start work). A usage limit is not a hold: the message goes to the host, which owns the owed turn, so the chip's pause text still comes from the chat's status. `since` is when the message entered that state. Surfaces draw their chip from this and compute nothing themselves; a server that states none is an older server.
- Stuck. A message waiting with no turn running and nothing the server is waiting on (no approval, no host away, no memory hold) is handed over again by the server's sweep every pass; past a short threshold (20 seconds) its `delivery.when` is `stuck`. Surfaces draw nothing for `stuck` (no "Not sent"): the server keeps sending it itself, and a hand-over that fails leaves the message held with its one line (`12-error-and-offline.md` § Host-offline UX), never an error toast or a transcript notice. A message handed to the host that the host neither acknowledged nor holds is taken back and sent again. A message behind a tool call that never returns still stops the turn after three minutes, unless an approval is open (the person's own pause); a question or hand-off a message settles is not one, since the message goes to the host at once.
- Refusals. When the server cannot do a cancel, edit or send now it answers the surface that asked with `chat.queue_refused` { chatId, localId, action: `unqueue` | `promote` | `edit`, reason: `delivered` | `unknown` } and nothing else changes. `delivered`: the message is already with the host or was taken in at a tool boundary. `unknown`: the server holds no such message (it was never queued, was cancelled, or the server restarted since it was taken in). A surface drops the control's pending state and shows the reason.
- Open question. While an `AskUserQuestion` is on screen the server holds nothing: the blocked turn never reaches a tool boundary, so a message sent now goes straight to the host (which cancels the question with it). A browser hand-off is the same: the host states per request that a message settles it, and the server does not special-case the kind, and messages already waiting are released to the host when the question opens.
- Host model. Each chat has a FIFO turn queue drained by a single per-chat serial pump. The pump owns execution for both a fresh idle turn (`chat.input` when idle) and a spawn's initial prompt, so input arriving during the spawn turn queues correctly too. At most one query is in flight per chat.
- Activity across a drain. A chat reports `running` continuously from its first turn starting until its queue is empty. A turn that settles with turns still queued behind it does not report `idle` — the pump starts the next one immediately, and a chat that blinks `idle` mid-queue is read everywhere as having finished: the Manager can be told it finished (`06-threads-manager-speakers.md` § Finished chats), and surfaces flash a done badge, while it is still working. The chat's status summary and the review of its goal (§ Goals) belong to the same settle, so they happen once the queue is empty rather than after every turn of the drain. An end the queue cannot resolve is unaffected: a credential refusal or a rate-limit park still settles the chat, and a turn pausing on a permission request still makes the chat waiting for the user. A stop is read by what is behind it: a stop with turns still queued IS resolved by the queue — a promote stops the in-flight turn precisely so the queued turn starts now — so the chat holds `running` and the interrupted drain still reports one settle at its true end, whereas a bare stop with an empty queue settles the chat immediately (there is no turn to hand `running` on to, and the composer must reopen). Either way `chat.stopped` is emitted, so the interrupted turn is still labelled. However the drain ends — including on a turn that fails outright and abandons the turns behind it — the chat lands on `idle`.
- Wire. When input is queued behind a running turn the host emits `chat.queued` { chatId, localId, message, queueSeq }, where `message` is the text as the user typed it (never the prompt the host builds around it — reminders, voice prefix, attachment paths); when a queued turn leaves the queue it emits `chat.dequeued` { chatId, localId, reason } — `reason: 'running'` (it is now executing) or `reason: 'cancelled'` (removed before running). Both are live-only (not in the record), like `chat.message_delta`; the server keeps the chat's current queue from those frames and re-sends `chat.queued` for each message still waiting to any surface that asks for the chat's history, so a surface that connects or opens the chat mid-queue sees what is waiting, in order.
- Delivery at a tool boundary. On a provider that declares `steer` (`02-host.md` § Provider adapters), a queued message does not wait for the whole turn to end; on one that does not, every queued message waits for the turn to end. After each batch of tool calls and before the agent's next step, the host hands it the leading run of waiting plain messages, in order, as one block labelled as arriving while it worked (a person's message and an automatic one are labelled differently, § Messages not from the person). A message sent with send now (the up arrow) shows `interrupted` in its hover strip. Each is recorded in the transcript at that point as a user `chat.message` with `midTurn: true` and announced with `chat.dequeued{ reason: 'running', delivered: true }`, and it never runs as a turn of its own. A message that needs a turn of its own (a branch's first turn, a job, hook or goal resubmit) is not delivered this way, and nothing is delivered past one that is ahead of it. On Codex the host delivers the same block with `turn/steer` against the running turn once a tool call finishes; a refusal fails the turn visibly, since the message has already left the queue. The message shows the time it went in in its meta strip (`14-design-web.md` § Messages).
- Stop keeps the queue. Stopping interrupts the in-flight turn and nothing else: the turns queued behind it are untouched and run in order as the queue drains. A queued message is removed only by `chat.unqueue_request`. Stopping a turn that is paused on a permission request, a question or a hand-off ends that request too (a deny, or `cancelled`) — the turn is suspended on it, so leaving it outstanding would mean the stop did nothing at all and the queue waited for an answer. The agent is told that the turn was stopped rather than that the call was refused. Unlike a new message, which settles only what a message answers or cancels — a question, a hand-off (`02-host.md` § Turn control) — a stop is not selective: it ends the turn, so whatever the turn was paused on goes with it.
- Cancel. A surface removes a still-pending queued message with `chat.unqueue_request` { chatId, localId }; the host drops it from the queue and echoes `chat.dequeued{ reason: 'cancelled' }`. A message the server no longer holds is refused with `chat.queue_refused` (below), never silently ignored; use `stop` to end a turn that already started.
- Edit. A surface replaces the text of a still-pending queued message with `chat.edit_queued_request` { chatId, localId, message }. The turn keeps its place in the queue, its attachments and everything the host folded around the typed text when it was accepted; only the typed text changes. The host echoes `chat.queued` again with the same `localId` and `queueSeq` and the new text, and every surface updates that entry in place. Refused the same way when the message is no longer held — an edit never runs as a new turn. An edit to empty text on a message with no attachments is a remove (`chat.unqueue_request`), not an edit.
- Promote (interrupt, don't wait). A surface promotes a still-pending queued message with `chat.promote_request` { chatId, localId }. The host ends the in-flight turn as `chat.stop_request` does, except that its stated cause is `interrupted`, not `stopped`: the log records a stop with `stoppedBy: 'other'`, `chat.stopped` names `reason: 'interrupted'`, and the goal is not paused, so the queue starts draining now instead of waiting for the current turn to finish naturally — it is the "I meant this instead, stop what you're doing" control. Promoting sends that message and every message queued above it (earlier in send order), in order; messages below it stay queued, in order. Promoting `L3` from `[L2, L3, L4]` hands over `L2` and `L3` as soon as the chat can take them and leaves `L4` queued behind them. The server remembers the press as a watermark on the queue (memory only); nothing is reordered. Promotion does NOT emit `chat.queued` (it changes nothing about the queue's order); the eventual `chat.dequeued{ reason: 'running' }` events as the queue drains are the only wire signal. Refused, with no interrupt, if the `localId` is not a message the server still holds: interrupting an unrelated turn would be a destructive surprise. With no turn running there is nothing to stop, so the message goes in as the chat's next turn at once. ORDERING IS PART OF THE CONTRACT: `chat.stopped` is emitted BEFORE the `chat.dequeued{ reason: 'running' }` of the turn that follows it. `chat.stopped` carries no `localId`, so surfaces attach it to the newest user turn that is no longer queued and tell a promote from a bare stop by its `cause` (`interrupted` or `stopped`), not by the chat's status at that moment (`14-design-web.md` § Running-turn controls); emitted the other way round, a surface would attach the end to the message that has just STARTED running instead of the one that was cut off. Emitted exactly once, whichever awaiter of the aborted run reaches it first.
- Surfaces render queued messages in a distinct pending style with a remove (×) affordance and an up-arrow (↑) promote affordance that fires `chat.promote_request`, visible without hover — it is the queued message's most useful control. ↑ is absent while pressing it would do nothing: the link is down, or the message is `held` for `host_away` or `memory`. Sending never interrupts, with two deliberate exceptions, both explicit: the send button's right-click menu has "Send, interrupt immediately", and `⌘⇧↵` (`Ctrl⇧↵` off a Mac) is its keyboard form. Each sends the message and then promotes it (the same `chat.promote_request`, fired once the message has been handed to delivery, after any attachment upload). Otherwise the ↑ (and Stop, and Esc) are the only ways to cut a running turn short. `↵` and `⌘↵` just send, which mid-turn queues; the menu's "Send, wait until agent finished" sends `afterTurn: true` on `chat.input`, which makes the message a turn of its own (`ownTurn`, chip `· end of turn`) that is never handed over at a tool boundary. `⇧↵` alone is a newline; in an empty composer none of these do anything, and `↵` in an emptied composer never promotes the head (a second `↵` straight after a send once killed the turn the message was queued behind). Each queued entry carries a chip saying when it goes in rather than merely that it is waiting: every queued message reads `Queued`; the order is its position in the block, never words. The chip also names the event that releases it — the head runs when the current turn finishes, the rest run once the turns queued ahead of them have run. It also says WHICH event that is: a plain message reads `· next tool call` (it is handed to the agent when its current tool call finishes, § Delivery at a tool boundary), and a turn that needs a run of its own — a fork, job, hook or goal resubmit, a side-branch message, or anything queued behind one — reads `· end of turn`. The host marks the second kind with `ownTurn: true` on `chat.queued`. Position is counted over the queued block as the surface currently renders it, so promoting or removing an entry renumbers the block immediately and the numbering never contradicts the order on screen. This state is not the offline delivery-pending state (`12-error-and-offline.md`), which waits on the host reconnecting rather than on a running turn; the two are worded differently wherever both can appear, since a reader who confuses them cannot tell whether the agent is working or unreachable. A queued message stays below the live transcript, clear of the running turn's ongoing output: the queued block is always the last thing in the stream — below every settled and streaming message, and below the thinking indicator — so its position reads as not yet sent. It takes its permanent place in the transcript only when it is dequeued and processed, so its position reflects when the agent became aware of it, not when it was sent. Sending while running enqueues the message; the composer stays open. Clicking a queued message's text opens it for editing in place, the same editor a settled turn's edit uses (§ Branching), and saving fires `chat.edit_queued_request`. If the message starts running before the edit is saved, the editor closes, the edit is not applied, an error says it had already been sent, and the edited text is put into the composer so it is not lost.
- Paused. While the chat's turn is held on its account, nothing queued runs until that lifts, so each queued chip says why instead of the position and release event, read from the server's status alone (`12-error-and-offline.md` § Chat status; surfaces never derive it): a limit names its pool, `Paused · session limit · resumes <time>` or `Paused · weekly limit · resumes <time>` (`usage limit` for another, the time omitted where nothing resumes on its own: no reset stated, or the chat waits for the user); only an account that is itself out says `Paused · out of credit`, and a signed-out one `Paused · signed out`. A reset time that has passed is never shown as a promise: the chip reads `· resuming…`. A pending self-wake's bar carries the same words.
- No auto-interrupt. A queued message waits for the turn ahead of it to finish, however long it runs; nothing promotes on a timer. Interrupting is always a deliberate ↑ or Stop.

## Messages not from the person

A chat takes in messages the person did not write: another chat's `patch_send_to`, and the turns Patch starts itself (a job, a self-wake, a watch, a hook's block, a goal step, the Manager's finished chats). Neither the person nor the agent may mistake one for something the person wrote.

- One reading. `inboundOf` in `@patch/wire/rows` decides what such a message is, from the typed record every surface already reads and never from the message's text: a message with `from` (the sending chat, as the server stamped it, `03-wire-protocol.md` § Cross-chat tools) is "From <chat>", a trigger line (`03-wire-protocol.md` § System lines) is "Automatic" with the trigger's own words ("Scheduled wake", "Job fired", "Chats finished"). The host labels the turn for the agent from the same facts, so the agent is told what the person sees. A message whose text begins with something that reads as a sender (`[from <chat>; chat <id>]`) is that text, in whatever row its real origin gives it.
- Said where it starts. The part of Patch that starts a turn states what it is (`started`: a wake, a watch, finished chats, an agent's return) and the host records that as the message's line. The `[wake]`, `[watch]` and `[todo]` tags are for the agent to read; nothing reads them back. A subagent's prompt and follow-ups carry `from`, the chat that wrote them. Its opening prompt is not labelled for the agent: its instructions already say another chat started it.
- An agent reading the chat. `patch_peek` and `patch_history` put a `sender` on every message, from `senderOf` in `@patch/wire/rows`, which reads the same typed fields: `{kind: 'person'}`, `{kind: 'agent'}` (the chat's own), `{kind: 'chat', chatId, title}`, or `{kind: 'patch', source, detail}`. A call's chat status names the sender the same way.
- Old records. Before `from`, the sending host wrote `[from <chat>; chat <id>] ` in front of the message. That tag is read in one case only: a recorded user message with `origin: 'machine'` and no `line`, which nothing writes any more. Such a record still draws its "From <chat>" row.
- Older surfaces. A message from another chat also carries the generic `trigger` line with the chat's name as its detail, so a surface that does not know `from` draws it as "Automatic", never as the person's own.
- A Pad, a view and an MCP app. What one of these writes into the chat is not something the person typed, even when they pressed Send there: a Pad's batch carries its notes and changes (and the agent's own `patch_pad_collect` lands a batch that says the person has not sent it), a view's Send carries its marks, a page's message is in the page's own words and may have gone by itself (`14-design-web.md` § Artifacts, Page actions), and an MCP app's frame chooses its own text, which is sent after the person clicks Send on the surface's own control or has let that app send (`14-design-web.md` § MCP Apps). The server states which it was on `chat.input` (`source` kind `pad`, `view` or `mcp-app`, `03-wire-protocol.md` § Surface → Host) and the host records it on the message as `panel` (`pad`, `view`, `mcp_app`). `inboundOf` reads it as "From" with the name: "Pad <name>", "View <title>", "App <server> · <tool>". Text that merely starts with `[Pad]` names nothing.
- An MCP app's message. The surface drawing the app declares it (`chat.input.fromApp`, the server and tool). The server builds the `mcp-app` source from that and drops any `source` a surface sent, so a surface can only ever say a message is less the person's, never more. Such a message does not count as the person's activity: it does not send the chat's pending Pad changes or take a chat out of Hidden.
- Older surfaces, again. `panel` is beside the `trigger` line, not on it. The line keeps a shape every surface reads: source `pad` with the Pad's name for a Pad (its own line, as before), the generic `automated` with the name as its detail for a view or an app. So none of these draws as the person's bubble on a surface that does not know `panel`.
- Done and Reject are buttons that send fixed words with nothing written by anyone else; a recorded `user_done` or `user_rejected` line stays the person's and keeps its own line. Nothing writes one any more.
- The agent's label. In front of every such message the host says `An automatic message (<source>):` when the agent is idle, and `An automatic message (<source>) arrived while you were working:` when it is mid-turn (§ Message queueing). `<source>` is `from chat <title>, id <id>` for another chat (`from chat <id>` when it has no name), `from Pad <name>: changes and notes made in the Pad, not typed by the user` for a Pad's batch (likewise `from View <title>: marks and notes made in the view, …` and `from App <server> · <tool>: text the app wrote, …`), or the trigger's words; a machine turn with nothing more specific says `An automatic message` alone. A leading `/command` stays first (`02-host.md` § Self-wake). The person's own message carries no label when the agent is idle and `The user sent a message while you were working:` when it is not. The label is said to the agent only; the record keeps the message as sent.
- Surfaces draw it as one collapsed row (`14-design-web.md` § Messages not from you). The notes that arrived with it (§ Notes to the agent) fold into that row, so a batch of finished chats is one row.

## Turns a hook resubmits

An `agent_response` hook (`20-hooks.md` § On the agent's response) can make the host act on a chat on its own — resubmitting a turn after a `block`, or deferring its `advise`/failure onto the next one — with no composer and no job behind it. Both are shaped like every other daemon-originated turn here, not a special case of their own.

- **Block.** The host sends input the same way a self-wake does: `origin: 'machine'` (no completion doorbell — `09-notifications.md` § Whose turn it was), nothing sets `fromUser` (a hidden chat stays hidden — § Chat model — exactly as a job's own fire into it does), and the turn's `message` IS the blocking hook's own `analysis`/`suggestion`, verbatim — there is no separate hidden prompt behind a different visible line. `hookTrigger` rides on the resulting `chat.message` (`03-wire-protocol.md` § Hooks) so a surface renders it as transcript furniture (`14-design-web.md` § Main chat panel) instead of a user bubble, the same signal `jobTrigger` is for a job's later fire. More than one hook blocking the same settled turn combines into one resubmit naming each, not one turn per hook.
- **Advise, and a hook that failed or timed out.** Neither creates a turn. The note — the hook's analysis, or its error when it failed/timed out — is held (in memory) and attached to whichever turn the chat runs NEXT — a person's reply, a job's fire, another hook's own resubmit, anything — the moment that turn is accepted, then cleared: consumed once, win or lose the race with whatever else was about to run. It goes as a note (§ Notes to the agent) labelled "Hook advice" or "Hook failed", its own entry beside the turn it went with, so that turn still reads as whatever it actually was. A batch mixing both kinds reads under the failure's label.
- **Loop guard.** `consecutiveHookBlocks` counts block-resubmits in a row with no genuine (non-hook) turn in between, reset to 0 the instant one lands. At a ceiling declared in code (not a setting — the point is a limit a hook cannot talk its way past) the host stops resubmitting and declares the chat's status instead (`report`, § Chat model), carrying the last blocking analysis: the SAME path `patch_report` uses, which persists, un-hides/un-archives, and puts the chat in the "needs attention" list. A hidden or job-owned chat is surfaced by this exactly as a hidden chat declaring its own status would be — nothing about being hook-driven makes it quieter or louder than the agent doing the same thing on purpose.
- None of this is gated to one provider: a chat on any provider resubmits and defers identically.

## Goals

A chat has one goal: a list of steps, worked in order, which Patch itself reviews whenever the chat stops. The person, a job and the agent all write the same list, and it is visible the whole time it runs. There is no second list: the agent's own to-do tool writes this one.

- **Model.** `goalSet` on `chat.state`, persisted in `meta.json` so it survives a restart. `goals` are the steps (at most 50), each with a `title` and `items`, the lines under it in order, each with its text, a mark (`open` or `done`), a note, its `depth` under the step (1 when absent) and `doing` while the agent is on it. A step is done when it has passed its review (`complete`) or while the agent says it is and the review has not ruled yet (`said`). The set also carries the step being worked on (`current`, the first not done), the review in flight (`check`), the last turn reviewed (`checkedTurnId`) and the last result (`lastCheck`: `complete`, `not_complete` or `waiting`, with its time and message). Surfaces see `GoalSetView`: the steps, which is current, a phase (`working`, `waiting`, `complete`), `reviewing` while a review runs, `waitingForYou` when it waits with a card open for the person, `lastCheck` and the times. A finished goal stays on the chat, showing its outcome, until it is cleared or added to.
- **Writing it.** Every surface edits it as one outline (`14-design-web.md` § Goal, `15-design-mobile.md` § Goal), over `chat.goal_request {chatId, goals: GoalSetInput | null}` → host `goals.set`, echoed on `chat.state`. A request is the whole goal; a line keeps what it was by its id, whatever its text becomes, and `done` on a line is the person's own tick, which needs no review. What a person types is a draft on their device, sent through the outbox when the goal is closed, so the agent never starts on a half-typed line; a draft is carried onto the goal as that changes underneath it. `/goal <text>` adds a step to the end and sends the text as the chat's next turn: the message goes out as typed, and the host reads the command (`parseGoalCommand`, `@patch/wire`). `/goal` with nothing after it (or `clear`, `off`, `none`, `cancel`, `remove`, `stop`) clears the goal and sends nothing. A person's request that begins a step starts the chat on it when the chat is at rest. A job's action or a `patch_goal_set` call does not.
- **The agent's own list.** An agent writes its list with its provider's tool (Claude Code's `TodoWrite`; an ACP agent's plan is recorded as one). The host reads the call as it passes and folds it into the goal (`withList`): an entry already in the goal, by its text, marks that line; any other is a new line, as a step when the goal is empty, finished or the agent's own, and under the step being worked on when a person or a job wrote that. What the agent once listed, has not finished and no longer lists goes; what a person wrote stays. A list that begins a goal writes one line, `Goal set: 4 steps`. A call whose arguments are not a known list changes nothing and is logged. A subagent's list stays its own, and the Manager and other special threads have no goal.
- **Telling the agent.** A change to what the goal asks for, or a clear, queues a note (§ Notes to the agent) for the chat's next turn, labelled `Goal set` / `Goal cleared`, with the whole goal as it now stands. Each step that starts also writes a `goal` line (below) whose `told` field holds the exact text the agent was sent.
- **The judge chat.** The review is done in a hidden, read-only chat: a subagent of the working chat (`meta.subagent.judge = {goalId}`), created at the first review and deleted when its steps leave the goal, the goal is cleared or the working chat is deleted. It runs on `goalModel` (default Sonnet 5.5), except that a chat on a custom endpoint is judged on its own model. It never posts cards, never asks the user anything, and gets none of the user's MCP servers. Its tools are `Read`, `Grep` and `Glob` confined to the working chat's folder (a hook checks every path, symlinks included), plus the chat-reading tools every chat has: `patch_peek`, `patch_history` and `patch_search_chats`, which reach the working chat (its parent) as they would any chat in its lineage, and `judge_status` (the working chat's id, the agents, watches, wake and subscriptions it has, and its open cards), which only a judge has. These are the only Patch tools it is offered: its tools server registers the full set and offers just these four, so it cannot send, post a card or change anything. It is handed the agent's last message and looks up the rest. One review may read 200 KB and make 30 calls of the three reading tools, counted by the host as it answers them, after which a read is refused with `goal.judge.budget` (an answer too big for what is left is refused without using it up, so a smaller read still fits); a review takes at most 40 steps. The limits are constants in `judgeLimits.ts`. A permission request from a judge is always denied. The judge keeps its conversation across reviews, so it sees what it ruled before.
- **When it is reviewed.** Every step is reviewed, whoever wrote it; there is no setting for it. A review is due when the chat has an open goal and no review running, is active, and its last turn ended **completed** (a failed turn or a user stop is not reviewed: that is the user's to retry or continue) and has not been reviewed yet; and the chat is at rest (`pending.atRest`: no turn running or owed, no permission waiting, nothing the server's queue holds for it, no running delegate; a watch or a wake does not hold it). One review covers every step from the first not yet passed up to the one being worked on, so an agent that finished several in a turn is reviewed once. There is no poll and no timer: the host looks at the chat each time its state changes, from the existing state event, with no log reads. A restart resumes a review in flight.
- **The verdict.** The judge answers by CALLING A TOOL, `give_verdict`, never by replying with text to parse: `outcome` (`complete`, `not_complete` or `waiting`), an optional `message`, and optional `items` (marks and notes, by id, for the steps under review only). A verdict from a review that has not been given any of the working chat's record through `patch_peek` or `patch_history`, one naming another step's line, or one otherwise invalid, is refused in the tool's reply so the judge corrects itself within its run. The goal is relentless: a turn that ends by asking whether to proceed, or offering options for something a step already asks for, is not complete. A judge that comes to rest without a verdict is asked once more; a second silence, or a review that cannot run, is an error on the chat like any other, and the next stop after new work reviews again. A review whose chat moved on in the meantime is dropped without a line.
- **What a verdict does.**
  - **Not complete.** Marks are saved, a `checked` line is written, and the host sends the agent on, exactly the way a hook's `block` resubmits (§ Turns a hook resubmits): `origin: 'machine'`, `message` carried in a `[goal: not met]` message tagged `goalTrigger`. An ordinary queued turn in every other respect. There is no cap on repeats.
  - **Complete.** A `met` line is written for the last step passed. If another step follows it starts: a `started` line and a `[goal: complete]` nudge naming it. With none left the goal is complete, nothing is sent, and the ordinary turn-complete path rings the usual done notification.
  - **Waiting.** The remaining work waits on something outside the chat that is set up to pick it up again (a wake, a watch, an agent, a build), or on the user with a card open asking them. A line is written and nothing is sent; the phase reads `waiting`. The next completed turn is reviewed as usual.
  - **Asking the user is the agent's.** The judge never asks the user anything and has no verdict for it; goals never post, count or wait for cards. An agent that needs an answer, an approval or something done posts a decision card (`09-notifications.md` § `patch_decide`). A stop with nothing set up to pick the work up again, or on a question left in prose, is not complete: the message tells the agent to set that up, or to ask on a card. At a checkpoint in a skill, an agent that has asked on a card is waiting; one that has not is told to ask, not to go past it. A chat with a goal needs the user exactly when it has an open card or a permission waiting, as any chat does.
- **Settings.** Settings → Goals holds the judge model (`goalModel`, one for every chat, any provider) and the prompts `goal.judge.core` and `goal.judge.guidance` (extra guidance, empty by default, added after the fixed instructions, never in place of them).
- **Records.** `goal` lines (`03-wire-protocol.md` § System lines): `started` (opens to `told`), `checked` (the verdict and the judge's message), `met`. Each carries the number of steps and which one it concerns (`Step 2 of 5`; `last` is set on the one that completes the goal), the verdict, the judge chat's id and the lines as marked. Lines from before this design (`impossible`, `ask`/`reason` and `needsUser`) stay readable. A turn the goal starts is a `trigger` line with source `goal`; it is quiet and draws no row, since the `goal` line beside it says what happened.
- **Archive.** Archiving a chat with an open goal stops the goal and its watches, so the web and mobile UI confirm first ("Archive with an open goal?"), for a single chat, a project or a selection; neither the host nor the server refuses.
- **Visibility is the point**: the goal is a button in every chat's header, there when the goal is empty too; a sidebar marker shows on a chat working toward one; the `goal` lines are in the transcript. The button reads `goalSet` only; it is not a transcript row. An open goal reads as working in the chat's badge unless the chat needs the user.
- **Jobs** (`08-triggers-and-jobs.md` § Action): a `spawn`/`continue` action's optional `goals` (a `GoalSetInput`) sets the new chat's goal at creation, forwarded on `chat.spawn_request`; a plain goal text from an older job reads as one step. Creation-time only — a later fire into an existing chat never touches its goal.
- **Tools** (`06-threads-manager-speakers.md` § Cross-chat toolset): `patch_goal_set(goals)` and `patch_goal_get()` — set/read THIS chat's goal from inside a running turn. There is no tool for an agent to clear the goal, and none to dispute a verdict: a step ends with its review or a person's tick.
- **What is kept from before.** A goal from an earlier version reads as steps, with its checklist as the lines under each; judge instructions written for one goal are dropped. A task list joins the goal as lines under the step being worked on, or as its steps when none is open. `meta.json` is read into this shape until it is next written. A host below protocol 37 does not keep nested lines or ticks, so the server refuses a goal that has them for it (409 `capability_unsupported`) rather than let them be lost; an older app reads the steps and their lines as the goals and checklists it knows.

## Reminders

A chat carries one reminder: free text set from any surface's composer with `/remind <text>` (a bare `/remind` clears it), shown as a banner above the transcript, and persisted in `meta.json` with the rest of the chat's settings. On its own it is only a banner; the agent is never told.

`/remind every <n> <unit> <text>` makes it periodic, where `<unit>` is `turns`, or `m`/`min`/`minutes`, or `h`/`hours` (hours are stored as minutes). The host then sends the text to the agent again as a note labelled `Reminder` (§ Notes to the agent), so a standing principle does not scroll out of its attention: every `n`th agent turn for `turns`, or on the first turn that starts at least `n` minutes after the last time it was sent (or after the reminder was set) for `minutes`. A turn here is any turn the host runs for the agent, whoever sent it (a person, a job tick, a wake). The counters are in memory: setting or changing the reminder restarts them, and so does a host restart, but the text and cadence persist.

Wire: `chat.reminder_request { chatId, reminder, every? }` with `every: { unit: 'turns' | 'minutes', n }` (n an integer from 1 to 10000), echoed on `chat.state` as `reminder` and `reminderEvery` (`null` for a plain or cleared reminder; a cleared reminder always drops its cadence). A cadence with no text is refused on the surface with an error, not guessed at. The banner shows the cadence ("every 10 turns") beside the text.

## Branching (edit / fork a message)

Editing and side threads are offered only for a provider whose adapter declares native edit at a message and branch at a turn (`02-host.md`); for any other provider the affordances are absent, and a request for one is refused (`unsupported`), never emulated. Where they are offered, a chat is not a line, it is a graph. Any user turn can be edited, which does not rewrite history — it forks a new track from that point. The turns before the fork are shared; from the fork point on, each track has its own future. The user switches between tracks at the fork point, so an alternative phrasing is explored without losing the original.

- Branch (track): `{ branchId (ULID), parentBranchId, forkFromSeq, sessionId, label, createdAt }`. `sessionId` is the provider session backing that track.
- Root branch: every chat has exactly one, created the moment the chat's first provider session id is known (`parentBranchId: null`, `forkFromSeq: null`, label `main`).
- `activeBranchId`: which track the chat IS right now. The chat's `sessionId` is always the active branch's.
- Persistence: `branches` + `activeBranchId` live in `meta.json`, so the graph survives a host restart exactly like the chat does.

### Forking

`chat.fork_request {chatId, seq, message, localId}` — `seq` is the seq of the user message being edited, `message` its replacement text.

1. The host resolves the fork point from the record: the `nativeRef` of the last entry strictly before `seq` that carries one (§ History). Everything up to and including that entry is the shared prefix; the edited turn replaces what came after. A user turn the provider never answered carries no `nativeRef` and is passed over. With no provider output before `seq` at all, the new track starts from an empty context. A provider that forks only at whole turns (Codex) keeps the whole turn holding that entry, which it finds through its own interface.
2. It creates a new branch (`parentBranchId` = the currently active branch, `forkFromSeq` = `seq`) and makes it active.
3. It runs `message` as that branch's first turn, with the adapter forking the parent session at that `nativeRef` through the provider's own interface, so the new track starts with the shared prefix as its context and gets its own session id. The parent session is left as it was, so the original track stays intact and re-openable.
4. It emits `chat.branches` (the whole graph + the new active branch), then the turn streams normally.

Forking a `seq` that is not a user message in the chat's record is an error (`fork_point_not_found`), as is one whose earlier entries were recorded before Patch kept provider ids. Forking from the end instead would silently run the edit as an ordinary new message.

### Side threads (side message)

An edit replaces a turn; a side message asks something off to the side of a turn without disturbing what came after it. It extends the graph sideways: the shared prefix runs up to and including the message the side thread hangs off, and the side message runs as the first turn of its own track. The main track keeps its own continuation, untouched.

`chat.side_request {chatId, seq, message, localId, branchId?}` — `seq` is the seq of the message the side thread hangs off (user or assistant — asking a side question about an answer is the common case), `message` the new question. `branchId` names which branch `seq` belongs to; absent means the chat's active branch — the ordinary trigger, off the main chat.

1. The host resolves the FROM branch (`branchId`, or the active branch if absent) and refuses with `branch_not_found` if it names nothing real.
2. It resolves the side point on THAT branch's own track: the `nativeRef` of the entry at `seq` itself. That entry and everything before it is the shared prefix.
3. It creates a new branch (`parentBranchId` = the FROM branch, `forkFromSeq` = `seq`, label `side N`). Unlike an edit fork (`chat.fork_request`, above), it does **not** become active — `activeBranchId` is untouched, because a side branch runs _alongside_ whatever is active, not in place of it (§ Parallel branches, below).
4. It runs `message` as that branch's first turn with the adapter forking the FROM branch's session at the side point, exactly as a fork does, so the side thread carries the full context up to that message and gets its own session id. The FROM session is left as it was.
5. It emits `chat.branches`, then the turn runs on the branch's own independent pump (§ Parallel branches).

A `seq` with no entry on the FROM branch, or whose entry carries no `nativeRef`, is an error (`fork_point_not_found`). Hanging the side thread off the end instead would silently make it an ordinary message on the main track.

**A user's own message as a fork point.** Where the provider keeps an id the caller gives a message (Claude Code: `branching.userTurnIds`), the host sends each user turn under an id it chooses, gives a new session (fresh or forked) an id it chooses, and records the pair as that message's `nativeRef`, so a side thread keeps the user's message itself. A provider that forks only at whole turns (Codex: `branching.wholeTurns`) hangs a side thread off a user message the way an edit forks: through the turns before it. A fork resumes the session the kept entry's `nativeRef` names, which for an entry a branch inherited is its parent's: a provider may give a forked session's messages new ids.

**Where surfaces offer it.** Edit and side thread are offered on an entry only where the fork would succeed: the provider declares the capability and the entry (for an edit, an earlier entry, or none before it at all) carries a `nativeRef`. Surfaces never see the id; the server marks such an entry `branchable` (`03-wire-protocol.md` § Event categories). Web, mobile and the host share one rule (`forkPointIndex` in `@patch/wire`), so an entry recorded before Patch kept provider ids shows no action rather than failing after the click.

**Branching off a side thread.** Naming an existing side branch as `branchId` hangs a NEW side thread off a message that lives only on THAT branch's own track — the Side threads panel's "branching again from inside the panel" (`14-design-web.md`, `15-design-mobile.md`). Every entry on a side branch carries its own `nativeRef` like any other, so its messages are fork points exactly as the main track's are.

The side branch is an ordinary branch: it appears in the graph, the switcher at its `forkFromSeq` message returns to the main track, and it survives restarts like any other.

**Naming.** A side branch gets a name the same way a chat does (§ Chat model): by the same job, from its first message and last reply, each time a turn on it ends until it has a name. The name is stored on that branch (not the chat) and never overwritten once set, by the job or over a user's rename. The chat title switch (`02-host.md` § Automatic AI jobs) covers it. `null`/unnamed until it lands. Renameable from any surface: `chat.branch_rename_request {chatId, branchId, name}` — `name` may not be empty (a branch has no folder-derived fallback to clear back to, unlike a chat's own rename). An unknown branch is a `branch_not_found` error.

### Parallel branches

Several branches of one chat can be mid-turn at once, each in its own session — a side branch never shares the active branch's turn-execution state, so creating one and sending it messages never waits on, or blocks, whatever the active branch is doing.

- **Addressing.** `chat.input`, `chat.stop_request` and history requests each take an optional `branchId`. Absent means the chat's active branch — every existing caller, unchanged. A `chat.input` naming a branch OTHER than the active one runs a turn on that branch's own session (`02-host.md` § Chat sessions), or joins the one it has running; the active branch's own runner is unaffected and keeps its full feature set (compaction, waits for credit or connection).
- **A side branch's own runner.** Each branch has its own turn runner (`12-error-and-offline.md` § The turn runner), session, ledger, process and idle deadline: a second message to a busy side branch joins the turn or waits behind it, and a fork's first turn starts the session with the fork options. A branch whose turn must wait (credit, sign-in, connection) waits on its own track and never changes the chat's status; its owed turn is its ledger entry, so it survives a restart. It resolves its account like the active branch, and has its own stop (`chat.stop_request {chatId, branchId}`), its own permission requests/questions (below) and compaction.
- **Content stays on its own track.** A side branch's messages and tool calls are persisted to its own track (readable through a history request naming its `branchId`, or `patch_history`) but are **not** broadcast live to every surface holding the chat — no surface broadcasts a second, simultaneous track, so doing so would interleave two conversations into the one view a surface draws for this chat. The Side threads panel (`14-design-web.md`, `15-design-mobile.md`) is what gives it somewhere to go, and it is PULL-based to match: it asks the server for the open tab's branch while that branch is `running`, rather than the host pushing content for a branch nothing is broadcasting live.
- **Permissions and questions address a branch.** `chat.permission_request` carries an optional `branchId` (absent ⇒ the active branch). A question or tool-approval raised by a side branch's own turn is tagged with it, so a surface routes the card to the right track (the Side threads panel's own card on that tab) rather than the chat's main transcript, which draws only the active branch. Resolving it (`chat.permission_response`) is unchanged — it already addresses the request by `requestId` alone.
- **`activeBranchId` stays the chat's "main" track** for everything that expects exactly one: the sidebar preview, resume-on-restart, `patch_send_to`, jobs' `continue` action, and an edit fork (`chat.fork_request`) switches it.
- **Stopping.** `chat.stop_request {chatId}` with no `branchId` means "stop the chat" and ends EVERY branch's turn, not just the active one's. Stop ends turns only: the chat's watches, wake, subagents and goal timers keep running. Archiving (§ Chat model) stops all of it: nothing a chat has in motion, on any branch, survives it.
- **Status aggregates.** The chat's one status (decided by the server, `12-error-and-offline.md`) is the active branch's own, RAISED by any other branch currently running or waiting for the user: `running` if any branch is working, `waiting_for_user` if any branch is blocked on a question (this outranks mere `running` — a blocked branch is more actionable than a busy one), falling back to the active branch's own status when nothing else is happening. A side branch failing silently does not, on its own, escalate anything the sidebar shows. A side branch's OWN `running` flag — carried on its `chat.branches` entry, set the instant its pump picks up a turn and cleared the instant it settles — is the one PER-BRANCH signal beyond this aggregate and beyond permission requests; it drives the Side threads panel's tab status dot without needing to poll.

### Send back

A side branch can post its conclusion back into its parent branch's track two ways: the tool `patch_send_back` (no arguments; callable only from a turn running on a side branch, via `PATCH_BRANCH_ID`), or the surface-triggered `chat.send_back_request {chatId, branchId}` — the Side threads panel's "Send back to chat" button (`14-design-web.md`, `15-design-mobile.md`), which does the identical thing without needing a turn to be running on the branch at all. Both land on the same underlying step below. Refused (naming why — `send_back_failed` on the wire path) when the branch has no parent (the root), or when it has already sent back once (one-way, like the edit fork's session capture); the tool form is additionally refused when the calling turn is not on a side branch.

1. The host generates a short summary of the branch's own conclusion — a cheap one-shot model query reading what the branch was asked and what it last said, the same mechanism a collapsed tool run's label uses (`chat.tool_run_summary`).
2. It posts a quiet row into the PARENT branch's track right now: an ordinary `chat.message` (`role: 'system'`, `branchSendBack: {fromBranchId, fromBranchName}`), reading `From <branch name>: <summary>`. Live-emitted when the parent is the active branch (the one view a surface draws for this chat); otherwise it lands on the parent's own track, same as any other side-branch content.
3. The SAME summary goes to the parent's agent as a note (§ Notes to the agent) on the parent's NEXT turn, so the agent reads it as part of that turn rather than having to notice the row. When the branch's latest turn was restricted, the turn that carries the note is restricted too, even when a person's message starts it (`08-triggers-and-jobs.md` § Outside content).
4. The branch is marked `sentBack: true` (carried on `chat.branches`) and the summariser's own failure (no account with credit, provider error, timeout) is recorded as the row's text rather than silently saying nothing — NO FALLBACK to pretending it worked.

### Switching tracks

`chat.branch_switch_request {chatId, branchId}` — the host points `activeBranchId` (and therefore the chat's `sessionId`) at that branch, persists, and emits `chat.branches` + `chat.state`. The surface then reads the newly-active track's history from the server and re-renders it. Switching to an unknown branch, or to one whose first turn has not yet produced a session id, is refused (`branch_not_found`) rather than silently landing somewhere else. Switching is refused while a turn is `running` — the in-flight turn belongs to the current track; stop it first.

The host publishes the graph on `chat.branches` {chatId, activeBranchId, branches[]}: on fork, on switch, and with a history response so a reconnecting surface learns the graph without a separate request.

### Surfaces

A user turn reveals an edit (pencil) affordance on hover/focus. Editing carries the turn's text back into the chat's MAIN composer (web; a queued message is still edited inline, and the phone has no turn editing), with every control it has — attachments, model, approval mode, `/` skill menu, dictation, quotes. The edited turn is outlined and everything below it greyed and inert, to show the edit runs from that point; the composer's unsent draft is set aside and put back on save or cancel (Cancel button or Esc). Send is Save: it uploads any attachments, then `chat.fork_request` (carrying `attachments` and `disabledTools` like `chat.input`) fires and the transcript re-loads on the new track. Where a message is a fork point with more than one track, a track switcher (`‹ 2/3 ›`) renders on that message; the arrows fire `chat.branch_switch_request`. The switcher sits on the turn the user sees at that fork point: on the original track that is the original turn, on a forked track it is the edit's replacement, which the host logs under a fresh seq (the turn it replaced is not on that track), so ‹ on the edited turn returns to the original. The switcher appears once a chat has been forked; a single-track chat looks exactly as it did.

A side-thread affordance (`14-design-web.md` § Side threads panel, `15-design-mobile.md` § Side threads screen) sits beside the edit pencil: hovering (desktop/web) or long-pressing (mobile) ANY settled message, user or assistant, offers "Open side thread", as does the message's own right-click/context menu. A message with one or more side threads forked from it carries a marker — "Side thread · N messages · running" — clicking/tapping it opens the panel/screen on that tab.

## Document edits

A file the user saves through the host file service (`03-wire-protocol.md` § Files) inside a chat's folder is tracked per chat against what was on disk before, whichever surface or tab saved it; the chat's NEXT turn carries a diff as a note labelled "Document edited" (§ Notes to the agent; mechanics in `02-host.md` § Files — Notes to the agent). Cleared the instant it is delivered.

## Pinning

Any regular chat can be pinned. Pinning lifts the chat out of its folder section and surfaces it at the top of the sidebar, immediately below `Manager`, so the user reaches it without scrolling.

- Storage: pinned state is per-chat metadata on the host (`pinned: true`). Survives host restart.
- UI: pinned chats appear in a Pinned group above the folder list. They keep the same status badge / mic shortcut / kebab menu as any other chat.
- Toggle: kebab menu → `Pin chat` / `Unpin chat`. No dedicated drag-to-pin gesture.
- Order: most-recently-pinned at top.
- Use case: a long-running chat the user opens often. The canonical example is a Home Assistant control chat (see `06-threads-manager-speakers.md` § Smart-home control from a desk) — one chat, pinned forever, used continuously for `lights off` / `kitchen scene`.
- Special threads (`Manager`, `Speakers`) are not "pinned" — they sit in fixed slots (Manager top, Speakers in the Channels section near the bottom) and the pin toggle is hidden for them.

## Tasks

Experimental (Settings → Experimental features → Tasks, off by default). A to-do list the chats hang off: the user's own record of what they are trying to get done, so the open chats can be read by purpose rather than by which one happens to be lit.

- **Areas and tasks.** An area is a named heading (`Home`, `Work`). A task is a named thing to do inside exactly one area. A chat belongs to at most one task; a task holds any number of chats, including none. A chat in no task is **Unsorted**.
- **Owned by the server, account-wide.** Areas, tasks and which chat is in which task live in `<dataDir>/tasks.json` on the server, never in a chat's `meta.json`, so every surface shows the same list whichever host each chat runs on, and a host can be asleep without its chats dropping out of their tasks. Written atomically (temp + rename). This is the user's own data and not re-derivable, so an unreadable file is NOT silently read as empty: it is moved aside to `tasks.json.corrupt-<ms>`, logged as an error, and every surface is told (`tasks.state` `loadError`), which they show in place of the list.
- **Order.** Areas in the order they were made; tasks within an area in the order they were made. A chat's rows inside a task follow the chat list's own sort (`14-design-web.md` § Sidebar ordering).
- **Membership** is by chat id. A chat that is archived, hidden, snoozed or deleted keeps its task but is drawn where those states draw it, not under the task; un-archiving it brings it back under the task. A chat id the server no longer knows is simply not drawn.
- **Starting a chat in a task.** `chat.spawn_request` may carry `taskId`; the server records the new chat (it allocates the chat id) in that task before relaying the spawn, and strips the field, so no host ever sees it. A task that has gone since the surface drew it (ticked off or deleted elsewhere) is reported as an error, and the chat still starts, Unsorted, so what the user typed is not lost.
- **Ticking a task off** completes it: the server archives every active chat in it (`chat.archive_request`, as the user archiving each by hand — § Lifecycle) and drops the task from the list. A completed task is kept in the file with its `doneAt` but is never sent to surfaces; its chats, if un-archived later, are Unsorted. Chats that are already archived, deleted or unknown are left as they are; a running chat is stopped as it is archived. Ticking off a task that is already done or gone (another surface got there first) is a no-op, not an error. Surfaces hold the tick for a short undo window (five seconds) before sending it, so Undo is purely local and nothing is archived until the window passes. A tick the server does not act on (the send fails, or the server refuses it) is unticked, so a task never stays shown as done when it is not.
- **Deleting** a task makes its chats Unsorted; it archives nothing. Deleting an area deletes its tasks the same way.
- Only the user files chats. Agents have no tool for it.
- With the switch off nothing about tasks is drawn on any surface; the server keeps the data, so turning the switch back on shows the list as it was.

## Snooze

Snooze means "I'm leaving this to carry on; don't make me think about it until it comes back." A snoozed chat keeps working — goals, loops, self-wakes and new turns all continue, possibly for many hours — and says nothing until it returns, whatever it needs. When it returns it says what happened.

- Model: per-chat `snoozedUntil: number | null` (ms epoch), persisted in `meta.json` so a snooze survives a host restart. Orthogonal to `status` — snoozing does not archive or delete, and an archived/deleted chat is unaffected by it. Snoozed ⇔ `snoozedUntil !== null && snoozedUntil > now`, so a surface that was offline when a snooze lapsed still shows the chat correctly the instant it renders. Special threads (`Manager`, `Speakers`) cannot be snoozed; the control is hidden for them and the host rejects the request.
- Kind: a snooze is a timer and nothing else. It ends at its time, always — an open goal, a running turn or a chat that needs you do not change that. Every wake time is resolved by the surface into an absolute timestamp; the host never stores a delta.
- How a snooze ends, and only these: its time arrives, or the user unsnoozes (the Snoozed section's row control, the mobile status sheet's snoozed item, the chat bar's control or the banner's Unsnooze, `chat.snooze_request` with `null`). Nothing else ends it: not an agent, a finished or failed turn, a wait for credit, a permission, a question or a report. Unsnoozing never navigates. A snooze from before this rule, stored as until done (`snoozedUntil = 8640000000000000`), is ended when the host starts, as work finished, and the chat returns to the active list; the host refuses to set one.
- Needs you: a snoozed chat that needs the user stays in Snoozed. Nothing comes through a snooze, a pending permission, a question, a report or a failed turn included; the user sees it when the snooze ends or when they unsnooze.
- Silence: a snoozed chat produces no notification of any kind on any channel — push, desktop, the in-app toast and the bell (`09-notifications.md` § Snoozed chats) — including what the agent itself sends with `patch_notify` and `patch_ask_human`, and its results still say `snoozed: true`. `patch_call` resolves as unanswered, without ringing. Dropped notifications are logged and never replayed when the snooze ends; § Back replaces them. The chat otherwise runs exactly as before — no caps, holds or pauses, and `patch_send_to` still delivers. Finished chats (`06-threads-manager-speakers.md` § Finished chats) skips snoozed chats. Reaching the chat by URL or deep link opens it normally, with a banner naming the wake time and Unsnooze.
- The sheet: choosing Snooze — the chat header ⋯ and hamburger menus' Snooze row, or the folder header's clock for a whole project — opens one modal sheet (a bottom sheet on the phone), naming the chat, or "<project> · <N> chats". It is one list: `30 minutes`, `1 hour`, `This evening` (default 5pm; left out once that hour has passed), `Tomorrow morning` (default 9am) and `Next week` (the coming Monday at the morning time; a Monday today means a week out), each with its resolved wake time on the right and any that lands within 15 minutes of an earlier row dropped, then `Pick a time…`. The footer reads "Snoozed chats run in the background". Choosing a row snoozes at once; there is no confirm button. The morning and evening hours are shared account settings (Settings → Chats → Snooze defaults, `snoozeMorningHour` / `snoozeEveningHour`, whole local hours 0–23), reached from the sheet's cog. A wake time is shown `HH:MM` today, `Fri 08:00` within the next 6 days and `Thu 22 Oct` beyond. Layout and steps: `14-design-web.md` § Snooze sheet; `15-design-mobile.md` § Snooze sheet.
- Steps in the sheet: `Pick a time…` opens a step with a date and time (web: the calendar and dial picker; phone: typed `YYYY-MM-DD HH:mm`) and one button, "Snooze until <wake>"; a past or invalid time raises a visible error and snoozes nothing (NO FALLBACK).
- After choosing, a toast (the usual toast duration) reads "<chat or project name> snoozed until <wake>" with Undo, which restores each chat's previous `snoozedUntil`. Snoozing the chat you are reading moves you on, exactly as archiving does (§ Chat model); this holds from the chat bar, the sidebar row and a project snooze that includes it.
- Waking: the host keeps one timer for every timed snooze, set for the soonest wake and read against the wall clock at least every 30 seconds so a sleeping machine wakes its chats on return. When a snooze ends, `snoozedUntil` clears, is persisted, and `chat.state` is emitted, so an open surface pops the chat back without a reload; `lastUpdated`, unread state and activity are untouched, so the chat comes back as it left. Timers are re-armed from `meta.json` on host start, and a time already past clears on load.
- Requests: surface → host `chat.snooze_request {chatId, snoozedUntil, setId?}` (REST `POST /api/chats/:id/snooze` with `{snoozedUntil: number | null, setId?}`); host → surfaces `chat.state` carrying `snoozedUntil` and `snoozeRecords`. An older host still sends `snoozeShown` and an older surface may still send `waitForSet`; both are ignored, and an until-done time is refused. A `snoozedUntil` in the past is rejected (400), so the caller sees the bad value rather than a silent "now".
- Whole project: the folder header's clock opens the sheet for every chat the "archive all in project" button would move — the folder's whole chat set (§ Folders), including pinned and already-snoozed ones, excluding special threads and anything archived or deleted. Each chat is its own `chat.snooze_request`, all with one `setId`, applied and reverted independently — a request that 400s for one leaves the rest snoozed and toasts the failure (NO FALLBACK).
- In the sidebar: a project shows only its active rows. Snoozed chats are reached through the Snoozed view alone, whose toggle carries the count; a project with only snoozed chats has no section.

### Back

When a snooze ends, the chats return to their project as before, and the host records what happened.

- Records: per chat, `snoozeRecords` (in `meta.json` and on `chat.state`, oldest first, the last 20): `{setId, startedAt, startSeq, until, endedAt, outcome, backCleared}`. `startSeq` is the log position the snooze began at. A "set" is the chats snoozed by one action — a project snooze is one set, a single-chat snooze a set of one — sharing a `setId` (the host makes one when the request carries none). While snoozed the host tracks the last turn that finished and the last error; when the snooze ends it fixes `outcome`: `errored` (with the time), else `running` (still going at the end), else `finished` (with the time of the last finished turn), else `none`. `waiting` is no longer produced — a chat that needs you is shown instead — and is only read from older records. A person's own unsnooze closes the record already cleared: there is nothing to say.
- A returned row (a chat whose last record has ended and is not cleared) shows, beneath its name, one line: "finished 03:52", "error at 23:05", "still running"; `none` has no line. There is no project pill and no inset on the row.
- Clearing: the first interaction with any chat of the set — opening it (`chat.snooze_back_clear_request`, REST `POST /api/chats/:id/snooze/back-clear`), sending to it, archiving it, or snoozing it again — sets `backCleared` for the whole set on the host and broadcasts `chat.state` for each chat, so every surface drops the lines together. An agent's or a job's message does not clear it.
- Dividers: the transcript carries two permanent centred lines for each snooze. Where it began: "Snoozed until Mon 14 Dec 09:00" (a clock time on the day it began, a weekday within 6 days, else the date). Where the chat came back, once it has, placed after the log position it returned at (`endSeq`): "Returned from snooze 08:00 · time ran out · finished 03:52", naming why it ended (`endCause`: unsnoozed, time ran out, or work finished for a snooze migrated from until done) and then the outcome's text. A record from before `endSeq` was kept has no return line. A turn that failed and was retried within the minute is one line, "Turn failed at 12:24 and was retried". They stay after the Back state clears.

## Chat query

Every list of chats a surface draws, every count beside a section, every search and every set a bulk action acts on is one `ChatQuery`, answered by the server from its chat index. No surface keeps its own idea of what a section holds.

A query is a `section`, optional `text`, optional `filters`, and an optional `sort` (wire shapes: `03-wire-protocol.md` § Chat query).

- Sections. A chat is in exactly one of `active`, `hidden`, `snoozed`, `archived` and `deleted`, decided in that order (a hidden chat that is also snoozed is Hidden; a snooze lapses on its own, § Snooze). `pinned` is the pinned part of `active`; `all` is every chat that is not deleted. The Manager and the other reserved special threads are in `active` and `all` only. `section` may be a list, which is the union of its sections.
- Filters narrow the section and all must hold: `folders` (a reserved special thread is in no folder, as in the folder roster), `hostIds`, `pinned`, `statuses` (the chat's status state, `12-error-and-offline.md` § Chat status), `automation` (`any`, `none` or the jobs named — how a job's chats are found, since where a chat came from is not a section), `messages` (a count range), and ranges on `archivedAt`, `deletedAt`, `lastUserActivity` and `createdAt`. A chat with no value for a range or count filter does not match it. There is no read/unread filter: what a person has read is held per device, not by the server, so the server cannot say which chats are unread; a surface applies that to the page it holds.
- Text: every term, or quoted phrase, must appear in the chat's name, folder, status summary, first-message preview or one message of its record, or the text is a chat id (§ Search). Structured filters are applied first, so only the chats they leave are read from the record.
- Sort: by `archivedAt`, `deletedAt`, `snoozedUntil` (when a snooze wakes; a chat that is not snoozed comes last in either direction), `lastActivity` (the user's last activity), `created`, `name`, `messages`, `project` (then most recent), `updated` or `relevance`, ascending or descending (descending unless said). A chat with no value for the key comes last in either direction, and chat id breaks every tie, so the order is total. `pinnedFirst` puts pinned chats ahead, most recently pinned first. With no sort, a query with `text` is ranked by relevance (a title match above a summary, a folder, a body match; open chats above the rest; then recent) and any other query is pinned first, then most recently updated. A sort given always wins over relevance.
- Paging: a page is `limit` chats (at most 200) and the `total` the query matches. The cursor it returns is a position in the query's order — the sort key of the last row — so the next page is every row after it, stable while chats move, appear or go in between, and valid only with the query it came from. A page is cut by filtering and sorting the index in memory; nothing is cached between requests. `limit: 0` is a count, and a section's total is that count, so the number beside a collapsed section is exactly what opening it lists.

What the index holds for these, server-owned, never sent by a host, carried across every merge of the chat's state and saved with it:

- `archivedAt` and `deletedAt` — when the server saw the chat become archived or deleted, and cleared when it leaves. Only a change observed on a chat the server already held is stamped; a chat first seen archived (a host announcing its chats, a restart, an import) has no `archivedAt`, which is left unknown rather than guessed. A delete or restore made through the server is stamped when it is made.
- `messageCount` — the user and assistant messages in the server's record of the chat, kept by the record as it commits them and mirrored on the chat's row; absent where the server holds no record. A chat that predates it is counted from its record once, at start.

### Section counts

The sections a surface can fold away — archived, snoozed, hidden and deleted — are served as bare totals, one small response with no chat rows (`GET /api/chats/counts`). Each is the `limit: 0` total of that section's own query, so the number beside a collapsed section is always what opening it lists. A surface loads it on cold start and refreshes it whenever a chat changes lifecycle state.

### Section change hints

The registry notices every write that moves a chat into or out of Hidden, Archived, Snoozed, Deleted or a job's chats, whichever way it came (an action here or on another surface, a host report, a snooze), and sends one `chats.moved {count}` to every surface per tick, `count` being the chats that moved. A new plain active chat, or one that changes in any other way, is not a move. A snooze that lapses by the clock is not a write and sends nothing. A surface refetches what it has open: its lists and its counts.

### Bulk actions

`archive`, `unarchive`, `delete` and `restore` act on many chats at once (`POST /api/chats/bulk`). The target is chats by id, or a query: every chat it selects except the ones the user deselected (`except`). A query target carries `expectedTotal`, the count the user was shown, and the server acts only if the query still matches exactly that many; otherwise it refuses with `409 {error: 'total_changed', total}` and the surface asks again with the new count. Nothing is acted on that the user did not see.

Each chat goes through the same action its single-chat route runs, so it is refused for the same reasons: a reserved special thread cannot be archived or deleted, an unknown chat is unknown, and a chat the action has nothing to do for (archiving an archived chat) is skipped. The answer is `{done, skipped: [{chatId, reason}]}`. Deleting stops the chat first; archiving stops it if it is running. The action is `archive`, `unarchive`, `delete`, `restore`, `hide` or `show`; hide and show take the same refusals as `POST /api/chats/:id/hide` (only an active chat is hidden, never a reserved special thread). Surfaces learn what moved from the section change hint below, not from the bulk answer.

## Search

One search is a chat query with `text` (§ Chat query) and covers every chat on every host except deleted ones — active, pinned, snoozed, archived, the special threads and job-created chats alike. A chat matches when every term of the query appears, case-insensitively, in its name, or in a single user or assistant message of its record. A query that could be a chat id also finds the chat whose id contains it, as a name match. Folder, status summary and first-message preview are not searched. Tool calls and their output are not searched: they are most of a transcript's bytes, and file dumps and command output would put nearly every chat in every result. A term is a whitespace-separated word; a run in double quotes is one term matched as an exact phrase (internal whitespace of the text, line breaks included, counts as a single space; an unterminated quote runs to the end of the query). Message text is matched through a trigram index, so a fragment inside a word matches, but only for terms of at least 3 characters: a query with a shorter term matches chat names (and a pasted id) only, for every caller. The route needs a query of at least two characters after trimming. While the server's index is still catching up after a start, name matches are complete and message matches partial; the answer says so (`indexing`).

Every search covers every chat; the Manager is never a hit. A search can leave out whole groups — `active` (pinned and folder chats), `snoozed`, `archived`, `hidden` — and says how many matches each group holds, counted before any are left out.

Each chat is one hit. Hits are ordered name matches first, then the most recently active chat, unless another sort key is asked for. A hit carries where the chat lives (its host, and the section it is listed under), how many of its messages matched, and a snippet: a window of the most recent matching message with every term occurrence marked, plus that message's `seq` and the time it was written (`createdAt`, from the entry itself). Opening a hit opens the chat scrolled to that message.

The server answers from its own records (`01-server.md`), so every chat is searched whether or not its host is online, and no host is asked. A page is at most 200 hits. The wire shapes are in `03-wire-protocol.md` § Chat search.

## Folders (host-owned registry)

Projects are just folders with ≥1 chat, so to start the first chat in a
project the user picks a host and a folder on it, in the common case without
typing or guessing an absolute path.

Where a chat runs is chosen first, then the folder on that host. With more
than one host registered the new-chat screen offers the hosts by name, and the
folder picker lists only the chosen host's registered roots and recent folders,
so picking `~/projects/patch` on hetzner and `~/code/patch` on Tom's MacBook is
the same gesture made after choosing the host.

- Each host publishes its own folder registry and recent list, and a host's
  folders are only ever offered while that host is chosen, so two hosts sharing
  a path string stay two directories.
- An offline host is listed, marked offline, and can be chosen: the chat starts when it returns.
- Changing the host keeps the chosen folder only if the new host has a folder at
  that path; otherwise the folder clears.
- The picker defaults to the last used (host, folder) pair, and a draft keeps
  the host it was typed against.
- A host added later appears in the picker as soon as it registers.

Folders are defined on the host — each host owns its host's filesystem
and is the only party that knows which folders actually exist. Each host holds
its own registry (a small set of user-designated project roots, seeded from recent
chats and edited through `patch hosts folders` (`17-cli.md` § Commands) or that
host's Settings → Project folders, both writing through to that host). Installing a host creates no folder: Patch never invents a starting folder. A first chat with no folder chosen prompts for one (the new-chat folder picker, which can also make a new folder when the person asks). On a host with no projects yet the picker also suggests the host user's home folder as a labelled "Home folder" one-tap choice; it is only suggested, never preselected, and nothing is created. A host
publishes its folder list to the server, which relays it to every connected
surface over the wire (a `folders.list` snapshot on connect and a
`folders.updated` push on change, both carrying the `hostId`), so one
consistent picker on every surface is populated from the same lists and a folder
that exists on a host is one tap away everywhere.

An edit travels the other way as `host.folder_add` or `host.folder_remove`,
carrying the `hostId` of the host being edited and the path
(`03-wire-protocol.md` § Host events). The host validates the path against its
own filesystem, writes its registry, and answers with `folders.updated`, so the
list every surface shows is the one the host actually holds. A path that does
not exist on that host is refused naming it, and an add aimed at an offline host
is refused up front by the surface rather than buffered.

Within each host's group the picker offers, in order: that host's registered
folders first, then folders seen in recent chats on it, then a clearly-secondary
free-text field for a genuine ad-hoc path on that host. Each host stays the
source of truth for its own paths: the published list is not a substitute for
the spawn-time `folder exists` check on the chosen host — an ad-hoc or stale path
still fails loudly with `folder_not_found` on send.

Recent-folder selection rule (real project folders only). The recent list
is seeded from folders seen in recent chats, so it can pick up paths that are
not project roots. The host filters these out before publishing so
"Recent" shows only real project folders, most-recently-used first. A recent
folder is excluded when it is:

- a reserved special thread's folder (Manager / Speakers — excluded
  by chatId), OR
- junk by the shared junk-folder rule: a special thread's
  working folder recognised by PATH (any path ending
  `threads/manager` or `threads/speakers`), any path with a
  dot-directory segment anywhere (`.patch`, `.git`, `.cache`, …), or a system
  scratch dir (`/tmp`, `/var/tmp`, `/private/tmp`, `/var/folders/*`).

The path test for a thread folder is not redundant with the dot-directory test.
The thread dirs sit under the host's patch home, which is `~/.patch` on an
ordinary install but is relocatable (`02-host.md` § Stack), so a relocated home
gives thread dirs with no dot segment at all (`/daemon-home/threads/manager`) —
those are still patch's own bookkeeping and still never a project. The chatId
test is not redundant either: a folder reaching a picker through the server's
folder roster or a host's published registry arrives as a bare path with no chat
attached, so path is the only thing there is to test.

Explicitly registered project roots are user-designated and bypass the junk
filter (a root deliberately placed under, say, `/tmp/work` is still shown). The
same junk-folder rule is applied on the surfaces' pickers, so a folder the
surface knows only from its own chat history is filtered identically — in the
recent lists, in the pickers' dropdowns, AND in whatever those surfaces DEFAULT
to. A default is drawn from the same filtered set as the list it defaults
within, so no surface can preselect a folder it would refuse to offer.

### Folder roster (folders seen in chats)

The half of a surface's recent list that comes from chat history is served by the
server as its own roster, separate from the chat list: one entry per folder that
holds at least one chat, carrying that folder's host and the timestamp of its
most-recent chat, most-recent first. A surface loads it on cold start alongside
the chat list, and it is what "folders seen in recent chats" resolves to in the
picker.

Archiving does not retire a folder — a folder whose chats are all archived stays
in the roster, so it remains a one-tap entry point for starting the next chat
there, and its host still resolves. Only soft-deleting every chat in a folder
drops it. The roster is deliberately not derived from the surface's own chat
list, which holds only active chats and so cannot see an all-archived folder at
all. Being one entry per folder rather than per chat, it stays small however many
archived chats accumulate.

### Browsing (directory listing)

Beyond the published registry, a surface can browse a host's filesystem
to pick a folder, so the user drills into a directory tree instead of typing a
path. Browsing is addressed to one host at a time, the one whose group the user
is in. Each host exposes a directory-listing control — a request naming a
directory (defaulting to the registered roots when none is given) returns that
directory's child directories only (name + absolute path; files are not
listed — a chat targets a folder, not a file). Browsing is NOT confined to the
designated roots: the host runs with its user's whole authority and a chat can
reach any path on that host the moment it starts, so confining the picker
protected nothing and only stopped a person opening a chat in a folder they had
not registered first. The roots are what the picker OFFERS at the top level —
the shortcuts to where you work — not a boundary on where you may go. Going up
from a registered root returns to that shortcut list; going up from anywhere
else is simply the parent, ending at `/`. A path that does not exist or cannot
be read is still `folder_not_found`, never a listing of something else. An
agent that names a folder to list or make is answered by the file service
instead, which holds it to the folder's real path (`02-host.md` § Files). The
client renders the tree with a breadcrumb of the current path and a "use this
folder" action at any level. This is the mechanism behind the mobile/web folder
browser (`15-design-mobile.md` § New chat flow); the flat published
`folders.list` remains the one-tap shortcut for the common case.

The browsed filesystem is ALWAYS the selected host's — on every surface,
including the desktop shell. A surface offers only that host's filesystem, not
its own, as the folder source: no OS-native directory dialog, no local file
picker, no drag-a-folder-in. The selected host is frequently a different host
from the surface (the Hetzner box vs. the user's laptop), so a locally-picked
path is a path that host does not have and every chat spawned into it dies with
`folder_not_found`. This holds even where the desktop app runs on a host that
is itself a host: it is a surface like any other and uses the same host-backed
browser the browser SPA uses, against whichever host the user picked. The only
ways to name a folder are (a) the published/recent list, (b) drilling the chosen
host's tree, and (c) typing an absolute path on that host.

Performance (sub-200ms for a typical directory). The listing must feel
instant. The host-side listing:

- reads a directory once, taking each entry's type from the listing itself, so
  there is no per-entry `stat` (a missing or non-directory path is
  `folder_not_found`);
- stats only symlinks, to resolve their targets, and runs those concurrently —
  a pnpm `node_modules` is a symlink farm, and serial stats turn one listing
  into hundreds of round trips;
- caches each result (and the roots view) in memory for about 3 seconds keyed
  by the resolved directory, so the picker's rapid re-reads skip the
  filesystem. Live registry changes still arrive over `folders.updated`
  independently.

## Folder trust

A project folder can carry settings, hooks, skills, instructions and MCP servers
of its own, some of which run commands. A host loads them only from a trusted
folder, and asks that one question for every provider.

**Asked once.** When a person's message starts a turn in a folder that is not trusted and holds any of that
config, the host first raises `Trust this folder` (`14-design-web.md` § Requests), with `Trust` and `Not now`,
and the turn starts once it is answered. Either answer is kept with the list, so the folder is asked about once
on that host; a message sent instead is `Not now`. A turn that nobody is there for (a job, a wake, another
agent's message) never asks: it runs without the folder's config. Settings → Agent access → Trusted folders
adds and removes folders at any time. An agent can do none of this.

Trusted folders are:

- a folder listed in `<patchHome>/trusted-folders.json`, and anything beneath
  one. Paths are compared as real paths, with symlinks and `..` resolved.
  Anything cloned or created inside a trusted folder is therefore trusted,
  a fresh clone of someone else's repository included;
  The home folder, everything above it and the temp folders are the exception:
  listed, each is trusted itself and nothing beneath it is;
- a git worktree that a listed repository itself lists. The worktree's own
  `.git` file is never taken as proof;
- Patch's own scratch folders for chats (`<patchHome>/threads`).

A host that has never had a list writes one from the folders it already uses: those
of its chats and of its folder registry. That it has is kept in a file agents are kept
out of, so once a list has gone nothing is trusted, and an error says so. The host reads the file when it starts. A
file it cannot read or parse does not stop it: nothing on it is trusted, an
error naming the file is logged, and the file is left alone; if a person then
trusts a folder, a copy is first kept as `trusted-folders.json.unreadable-<ms>`
(for a link to nothing, a link to the same place) and the new list replaces the
original.
A change applies from a chat's next message.

A folder whose own config changed while outside content was at work on the host
(`08-triggers-and-jobs.md` § Outside content) is not trusted, on the list or not,
until a person trusts it again. Its config here is what runs or allows something
with nobody asking: `.mcp.json`, `.claude/settings.json`,
`.claude/settings.local.json`, `.claude/hooks`, `.codex/config.toml`,
`.codex/hooks.json`, `.codex/rules`, `.gemini/settings.json`, and the files of the
folder these name, such as a hook's script, with the files those name in turn. Before a restricted process or
`patch_watch` command starts, the host notes how the config stands in the chat's
folder, every listed folder and the folders above them, in
`<patchHome>/folder-config-holds.json`, so a host restart loses nothing. When the
last of that work ends, folders that stand as they did are dropped from the note.
A note that cannot be read holds every folder until a person trusts it again.
It is not known who made a change, so a person's own made in that time is held
too. It is judged by what the files say and not by what the run was seen to do, so
it does not matter how they were written. It does not cover:

- a folder neither listed nor the chat's own (a worktree, a folder beneath a
  listed one);
- skills, commands, agents and `CLAUDE.md`, which act only once an agent or a
  person takes them up, as the rest of the folder's files do;
- a hook's script, for a process that had already loaded that hook: it runs the
  script as it is now;
- what a hook reaches without naming a file: the scripts `npm run` finds in `package.json`,
  a `Makefile`, an installed package, a path the script puts together;
- a process a restricted run left behind outside its process group.

A process already running in the folder loads nothing more from it once the folder is
no longer trusted, held or untrusted by a person. Claude Code reads its settings again
whenever one of its files changes, so while that lasts the host refuses it every such
change, the user's own settings included (it reads all of them on any), and has it
neither reload its plugins nor reconnect a server of the folder's. Codex reads the
folder's config only as a session starts. An ACP agent has one session per process; whether
one reads its settings during it has not been tested.

Only a person on a surface trusts a folder, on that card or in Settings:

- The host says `folderUntrusted` on every `chat.state`. A folder that is
  missing is not called untrusted.
- Apps from before the card show a chip on the chat, whose Trust is `POST /api/chats/:id/trust-folder`, open only to an
  app a person drives (no CLI, host or agent). The server sends the chat's host
  `chat.trust_folder_request {chatId}`, and the host takes the folder from the
  chat. The frame is not accepted on a surface or host socket, and the host has
  no control route or agent tool for it.
- The host answers with `chat.state`, or `chat.error` `folder_trust_failed`. The
  server answers 503 when the host is not linked. A surface that sees no
  confirmation within 15 seconds says so.

A person untrusts a folder from the chat's ⋯ menu, "Untrust folder":

- The host says `folderCanUntrust` on every `chat.state`: true only when the
  folder is trusted, is itself listed, and taking it off would leave it untrusted. A folder
  trusted through a folder above it, its repository or Patch's scratch folders
  is not offered the action.
- It is `POST /api/chats/:id/untrust-folder` and
  `chat.untrust_folder_request {chatId}`, from any account caller. A
  host that can no longer make it untrusted answers `chat.error`
  `folder_untrust_failed`.
- Whatever was trusted only through that entry (folders beneath it, a
  repository's worktrees) becomes untrusted with it.

Older peers for untrust: a host or server without it never says
`folderCanUntrust`, so it is not offered.

Older peers: a host from before folder trust never sends `folderUntrusted`, so
no chip appears (it loads every folder's files). A surface or server from before
it ignores the field: the chat runs without the folder's files and that surface
offers no way to trust it.

Claude Code's MCP servers from a folder's `.mcp.json` (`02-host.md` § Claude
Code's MCP servers) are read only while the folder is trusted.

A chat in an untrusted folder runs, without the folder's own files:

- Claude Code loads the user's setting sources only (no project settings, hooks,
  skills, commands, `CLAUDE.md` or `.mcp.json`), and the folder is not marked
  trusted in the chat's configuration.
- Codex marks the folder and every folder above it untrusted (no `.codex/`
  config, hooks or rules), reads no project `AGENTS.md`, and is given no skill
  list of its own, the user's included, because it lists a folder's skills
  whatever the folder's trust.
- An ACP agent loads a folder's files on its own terms, so it does not start,
  and the chat says why.

This does not contain an agent. One running unsandboxed as the same user can
edit the list, as it can edit anything else of that user's.

## Constraints

- A chat's host and `folder` are fixed for its lifetime; moving starts a new linked chat (§ Moving to another host). For isolation, make a new folder and spawn a chat there.

## Cross-refs

- Spawn sequence on the wire: `03-wire-protocol.md`
- Host internals: `02-host.md`
- Status on disconnect: `12-error-and-offline.md` § Chat status
- Hooks that resubmit/defer onto a turn: `20-hooks.md` § On the agent's response
- Goal row, sidebar marker, goal lines: `14-design-web.md` § Goal, `15-design-mobile.md`
- Job-set goal: `08-triggers-and-jobs.md` § Action
- Goal tools: `06-threads-manager-speakers.md` § Cross-chat toolset
