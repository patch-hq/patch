# Error and Offline Behaviour

Patch has several parties holding connections: surfaces ↔ server ↔ hosts. Any of them can disappear, and being offline is a normal state, not an error (§ Offline). This doc defines what happens.

## Principles

- Disconnects don't lose anything. The chat's record is on the server and the provider's session stays on its host; neither depends on a connection, and a dropped connection is never a chat outcome.
- No fallbacks. When something breaks, it's visible, not silently absorbed (`principles.md`).
- One surface per failure. A failure is reported once, in one place. A surface never repeats the same message in a second element beside the first — two copies of one message read as two separate faults, and the spare copy is the one that ends up unstyled. On web that one place is the error toast; a failure that needs to persist past the toast belongs in the affected control's own state, saying something the toast doesn't. A change that is not sent is such a case: it stays in its own row with the reason and Send again (§ Offline).
- Said in plain English, code kept. What the user reads is one sentence saying what to do next. The machine-readable code, and any wording a host wrote for whoever wrote the host, are never the message and are never appended to it — an unrecognised code least of all, which takes a generic sentence rather than being interpolated into one. Neither is discarded: both are kept verbatim in a Details disclosure under the sentence, collapsed by default, and a toast holding one does not auto-dismiss while that disclosure is open.
- Full-page failures use one page. A path no pane claims, and a crash while rendering a pane, each take the panel with a title, one sentence, the path or stack under Details, and the way out (Back to Manager / Reload). A render crash never leaves a blank window, and navigating away clears it. A failed action's toast is `<Action> failed. Try again.` with the thrown message under Details.
- Not set up is not an error. A feature that needs something the person has not set up (a speech model, a voice, a key, the voice component) opens its first-use setup window (`07-voice-app.md` § First use). A code such as `voice_component_missing`, or an instruction for a developer (start a sidecar, set an environment variable), never reaches the person; a real failure of something that is set up is still reported as one.
- Positions. A surface holds a position in each chat and asks the server for what is newer, or for older pages before its earliest entry. Only the server answers, and opening a chat never waits on its host (`03-wire-protocol.md` § Chat history, `05-surfaces.md` § Loading).
- Catch-up arrives as a burst, and is applied as one commit. A surface gathers inbound entries for up to one frame and applies the run to its store as a single commit, in arrival order — the result is identical to applying them one by one. Applying them one at a time costs a render of the whole transcript per message: the chat visibly fills in from its oldest message down while the scroll chases the growing content, and the work is quadratic in the transcript's length. Anything that reads or writes chat state outside that fold — working out the position to ask from, or resolving a question card — commits the gathered entries first, so it never acts on a transcript missing entries that have already arrived.
- Questions survive any reconnect. A history answer carries every question still unresolved on the chat, whatever range was asked, and the record holds each answer, so a surface catching up never draws a settled question open or an open one without its controls. Surfaces identify a question by its request id and ignore one they already hold (`14-design-web.md` § Main chat panel, `15-design-mobile.md` ## Chat detail). Questions past their deadline come back expired.

### No polling

A surface never re-asks for history on a timer. New entries are pushed to the surfaces following or focusing a chat (`03-wire-protocol.md` § Account feed). `chat.focus_change` replaces that surface's previous focus, and a history request never subscribes as a side effect. After its socket reconnects the surface announces its focus and resumes the feed from its positions. A healthy connection that misses an event is a bug to be found and fixed, not something a poll papers over.

## Chat status

The server alone decides a chat's status (`01-server.md` § Responsibilities). Hosts report facts — a turn started, a turn ended with its outcome, a question raised or resolved (`03-wire-protocol.md` § Session events) — the server sees each host connect, announce a restart or go, and accounts report their state (`10-auth.md` § Account states). Surfaces display the status the server sends and never derive it (`05-surfaces.md` § Chat status). Snoozed, archived and pinned are user flags, kept apart from status.

Beside the state the status carries what surfaces would otherwise guess (all optional). `lastEnd` { `turnId`, `cause`, `stoppedBy`? }: how the last turn ended, as the host stated it — `completed`, `stopped` (any stop; `stoppedBy` says `user` or `other`), `interrupted` (a newer message or a send now), `failed` or `cut-off` — kept on every state until the next turn ends, so a surface reads "stopped" from it at any time, not from the status it happens to see when `chat.stopped` arrives. While `waiting_for_user`, `waitingOn` says what the turn is parked on (`permission`, `question` or `handoff`, an approval outranking the others) and `messageEffect` what a person's message does to it (`answers` a question, `cancels` a hand-off; absent for an approval, which a message does not settle). Both come from the host's per-request `kind` and `message`.

| Status                     | Wire                  | Means                                                                                                                                          |
| -------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle                       | `idle`                | No turn running and nothing owed                                                                                                               |
| Running                    | `running`             | A turn is in flight                                                                                                                            |
| Waiting for the user       | `waiting_for_user`    | A question is unresolved                                                                                                                       |
| Queued for an offline host | `queued_offline`      | The server holds a message for the chat's host, which is offline                                                                               |
| Host updating              | `host_restarting`     | The chat's host announced a restart (an update or a service restart) and has not yet reattached, whatever the chat was doing; read as Updating |
| Host offline               | `host_offline`        | The chat's host went without announcing a restart, or did not return within two minutes of announcing one, whatever the chat was doing         |
| Paused until a reset       | `paused`              | The turn met a temporary limit; carries the reset time and the account (§ Limits and sign-in)                                                  |
| Waiting for sign-in        | `waiting_for_sign_in` | The account the turn needs is signed out; carries the account                                                                                  |
| Failed                     | `failed`              | The turn ended in a failure that will not clear by itself; carries a reason                                                                    |

A chat query can filter on the status state, as the server derives it (`04-chats-and-folders.md` § Chat query), so a list of the failed, or of the chats waiting for the user, is the server's answer, not a surface's guess.

Every chat of a host that is away reads Host updating or Host offline, idle ones included, so a list of chats shows which of them cannot run now. The facts beneath are kept: when the host is back, each chat reads what its own facts say again. A chat the host speaks for (its `chat.state`, a turn's start or end) is decided by that; once the host closes its start-up announcement (`folders.list`), every other chat of it with nothing in flight goes back to what it was (idle, interrupted, failed), and one that was mid-turn is decided the same way, because the host reports every chat it holds a live turn for (a turn started, or the chat running) before it closes: a chat it did not report has no live turn on that host, so the turns the server still holds open for it are closed as interrupted (never re-sent) and its away mark cleared. The same holds when the server itself has just restarted with open turns in its saved facts. Marking a host's chats away is told chat by chat as each moves and runs ahead of the host's own snapshot in one queue, so a returning host's snapshot is always the last word. A turn started on a branch also closes any older open turn of that branch, as a host runs one turn at a time per branch. A message the server queue holds for an updating host is delivered when the host reattaches; one held for an offline host reads Queued for an offline host, and one that expired undelivered reads Failed, as both are what the user is waiting on. After the server's own restart each host has the two-minute restart window to reattach; the chats of one that has not read Host offline, whatever the server last knew of them.

### Allowed transitions

The server keeps to these. A host's report of its own state is a fact and always wins, so a report that implies any other change is applied and logged as a fault — a wrong status left on screen would be worse than a broken rule — while a change the server would make on its own outside the table is never made.

| From                                      | To                                  | On                                                                                                                                                                                |
| ----------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle, Paused, Waiting for sign-in, Failed | Running                             | a turn started                                                                                                                                                                    |
| Idle                                      | Waiting for the user                | the agent's declared question lands just after its turn ended                                                                                                                     |
| Running                                   | Waiting for the user                | a question raised                                                                                                                                                                 |
| Waiting for the user                      | Running                             | the question resolved                                                                                                                                                             |
| Running, Waiting for the user             | Idle                                | the turn ended done or stopped                                                                                                                                                    |
| Running                                   | Paused                              | the turn ended limited                                                                                                                                                            |
| Running                                   | Waiting for sign-in                 | the turn ended signed out                                                                                                                                                         |
| Running                                   | Failed                              | the turn ended failed                                                                                                                                                             |
| any but Host offline                      | Host updating                       | the host announced a restart                                                                                                                                                      |
| any                                       | Host offline                        | the host's link went unannounced, two minutes passed since it announced a restart, or two minutes passed since the server started without it                                      |
| Host updating, Host offline               | Running, Waiting for the user       | the host reattached and the turn is live                                                                                                                                          |
| Host updating, Host offline               | as the turn's outcome gives         | the host returned and its outbox reports the turn ended while it was away                                                                                                         |
| Host updating, Host offline               | as its other facts give             | the host returned and closed its start-up announcement, and the chat had nothing in flight                                                                                        |
| Idle, Failed, Host updating, Host offline | Queued for an offline host          | a message was held for the chat's offline host                                                                                                                                    |
| Queued for an offline host                | Running                             | the host returned and took the message                                                                                                                                            |
| Queued for an offline host                | as its other facts give             | the host took the message without a turn of its own (steered into a running turn, merged into the next one, or a duplicate it had already taken), refused it, or left the account |
| Queued for an offline host                | Failed                              | the held message expired undelivered (the server's own fact; a host cannot report it)                                                                                             |
| Paused, Waiting for sign-in               | Idle                                | nothing is owed any more, or the user switched provider and the new linked chat carries on                                                                                        |
| Paused, Waiting for sign-in, Failed       | Paused, Waiting for sign-in, Failed | the account the chat's turn ran on changed state: signed out, out of credit, signed in again or credit seen (§ Limits and sign-in)                                                |

Nothing becomes Failed because a connection dropped, and nothing stays Running once its host has gone silent: the server's heartbeat check (§ Host → server disconnect) makes it Host offline within 15 seconds.

Every status fact has one owner, and the others are given its current value, never its changes. The host owns, per chat: the turns running (id and branch), the requests open (approvals, questions, a blocking browser hand-off, each with its kind and whether a message settles it), how the last turn ended (the cause the host stated), a turn owed after a limit (scope, reset, account), a question the agent declared, the account and how the last turn failed. It derives them from its own disk records and sends the whole set for a chat as one snapshot (`host.chat_facts`) whenever any of it changes. On attaching it sends the snapshot of every chat it holds work for, then an explicit end marker (`complete`); a chat left out is at rest. The server replaces its copy with each snapshot and keeps nothing of its own about them. The server owns only: the messages its queue holds (by `localId`, until the host acknowledges or refuses it, the host leaves the account, or it expires after seven days away), the host being away, account state (`10-auth.md` § Account states) and its own queue; work the queue owes a chat counts as running, so a chat draining its queue never reads Idle between turns. So does a spawn sent with a first turn: the new chat reads running from the moment it is made until the host's facts show that turn, which a job's concurrency slot relies on. Status is derived from the host's snapshot and these server facts alone. A turn refused before it could start (signed out, folder gone, provider session gone) is recorded by the host as a turn that started and ended failed with the reason, so it reads Waiting for sign-in or Failed rather than Idle. Turn and request events remain in the record and drive notifications; they never change status.

### Restarting, offline and failed

Host updating is a planned gap: the host said it was restarting (`host.restarting`, `03-wire-protocol.md` § Session events), its turns keep running as their own processes, and it reattaches to them (`02-host.md` § Host restarts). Host offline is an unplanned one — a laptop asleep, a lost network, a crash, a restart that has not come back — and says nothing about the turn itself: it may still be running, and the record catches up from the host's outbox when the host returns. Failed is a turn that did not finish (§ A turn that did not finish).

### A turn that did not finish

A turn ends in one of four ways: finished (the provider's own record says so), failed for a permanent named cause, waiting for a named reason, or stopped by the user. One owner decides between failing and waiting, for every provider: the turn runner (§ The turn runner). Patch acts only on facts the provider, the OS or the user state; nothing is inferred from timing or from prose.

- Failed: the provider returned an error. `chat.error` carries `error.provider` — `{name, status?, type?, text}` with `text` the provider's own words, and `status` and `type` only where it stated them. Surfaces show one short headline and the provider's text under Details, verbatim.
- `turn_stopped` is no longer sent: a process that ends is carried on, never failed. Surfaces still draw it for turns recorded before.
- A host that states no `provider` (`sdk_error` alone) is shown as "The turn failed", with its message under Details.

Each surface draws a failure with one component (web and phone), the same words from `turnFailureView` in `@patch/wire`. The newest failure of an idle chat carries Continue and Retry; an older one, or one an attempt kept, is the quiet line. A `daemon_unavailable` error is not a failure and draws nothing in the record: the status line says what is wrong with the host (§ Offline).

### Continue

A failed chat shows the failure under its turn (§ A turn that did not finish) with Continue and Retry on every surface. Continue is one request, `chat.continue_request`, sent the same way from web, mobile (the error row included) and `patch chats continue`; its message is always the one word "Continue", visible in the chat like any other message, and nothing is added to the turn unseen. Where the provider's adapter declares `resume`, the message goes into the chat's own saved session, so the agent carries on with its memory of the cut-off turn; where it does not, the same "Continue" is sent as an ordinary turn. The original message is never sent again. The server forwards a Continue only for a chat it reads as Failed; the host answers it from its own state, so a Continue that finds nothing to continue does nothing and one pressed after any number of restarts still works. The host sends one itself in only two cases: a turn that waited (§ The turn runner) and whose provider holds its session, and a turn whose process died unasked, up to three times in a row (§ The turn runner). A turn that was only queued never began, and is sent as it was.

### The turn runner

One runner per chat and track is the only thing that starts a turn. It asks three questions, in this order, every time.

1. Can it run? One answer from the owners of what a turn needs: the folder, the provider's reachability, the accounts (`10-auth.md` § Limits). It is `go` on an account, `wait` with a reason and, when known, the time to ask again, or `never` with an error. Nothing else decides this; a waiting runner is told when an owner's answer may have changed, and a person pressing Resume or changing the model asks again at once.
2. What does it send? Continue, when the provider's saved session holds the turn; otherwise the original message. A turn that cannot be continued is sent as it was: there is no "cannot continue".
3. What came back? Finished ends the turn. A refusal is handed to the owner of that fact (a limit to the account, a rejected credential to sign-in, an unreachable provider to reachability) and the runner asks question 1 again; the owner's answer must now differ, or the turn ends with that error rather than looping. Anything else ends the turn with its error, written once.

The ledger entry is the one durable record of what is owed: a restart reads it, picks a live detached process up at question 3 and any other turn at question 1. The chat's status is derived from the runner: running while it works, owed while it waits for credit, waiting for connection or sign-in, retrying while the provider is down. No status is stored separately and nothing is parked on disk beside the ledger.

A runner starts nothing until start-up has reconciled with the server and the host has read the shell's PATH. A message sent to a waiting chat is accepted into the ledger and queued behind the waiting turn.

A process that dies without the host stopping it is continued, with one counter per turn: after three deaths in a row the turn ends with an error, and the counter clears when a turn completes. There is no backoff.

### No connection

A provider that cannot be reached is the reachability owner's fact, not a failure: the runner waits and the host states `waitingForConnection` (the server shows the chat Paused, reason `no_connection`; surfaces say "no connection"). A provider that cannot be reached while the host's link to the server is up is an outage: the answer backs off (5 s, doubling to 5 minutes, per provider), looks at the provider on each try and carries on when it answers; the chat says "Can't reach Claude · trying again 10:40". A host with no network at all waits for an event: the link returning, or any turn getting an answer from that provider. The Patch server is one more such origin, the one every credential is asked of (`10-auth.md` § Credentials on a host): a turn whose credential ask it does not answer in time goes through the same wait and backoff, and the chat says "Can't reach the Patch server · trying again 10:40". Only a turn that will ask the server for a credential waits on it: one handed to a live process, or run on a Bedrock profile, does not. The server answering any ask ends the wait for every turn waiting on it, and the host's queue of asks keeps them from arriving at once. A turn that starts on the answer runs once; Stop and message withdrawal end a turn waiting on the server as they do any waiting turn, and a restart finds it in the ledger and asks again. A provider the host cannot locate (an ACP agent's own service, a configured endpoint) has no such wait, and its turn ends with its error. A side branch's turn has its own runner and goes through the same questions; its wait is shown on that branch's track and never on the chat's status. Archiving or stopping the branch ends its runner. A failure no named cause matched ends the turn, and is logged at error level as unclassified, with the raw error and provider, so it can be named.

### Credit

Out of credit is a wait the accounts owner states: no account the chat may use has credit, which is every account in the order for an Automatic chat and its own for a pinned one. The turn stays owed and the chat is paused; nothing is written as an error, no `chat.error` and no message, and the chat's activity is idle, never errored. The wait ends when the owner's answer changes: the stated reset, a usage reading taken after the refusal or a sign-in showing credit on an account the chat may use (Claude, ChatGPT and ACP accounts alike), or a person's Resume. It never ends on a guessed minute and survives a host restart, because the turn is in the ledger. A side branch's turn is decided the same way, on the account it ran on, and never fails for want of credit.

### Limits and sign-in

A host reports a turn that met a limit as a fact on its end (`chat.turn_ended.limit`: the account, the pool, the stated reset and the provider's words) and keeps the turn owed (§ Credit). The server reads the state of the account the turn ran on (`10-auth.md` § Account states) and derives the status from it, and works it out again whenever that account's state moves:

- Waiting for credit — whatever the account's state, with the reset when one is known (the account's own, else the one the provider stated): the chat is Paused, carrying the reset time and the account, and surfaces say "waiting for credit". An account that is out, limited with no reset, or at credit again while the turn is still owed reads the same; there is no failure to show.
- Signed out → Waiting for sign-in, with a Sign in action on every surface (`10-auth.md` § Signing in). A turn that failed for any reason on a signed-out account reads the same.
- Broken → Failed with reason `account_broken` and the provider's message under Details.
- A turn that failed for another reason on an account that is out reads Failed with reason `out_of_credit`.

A chat the host holds for credit is never read as running, even while its session still counts the message as unfinished. A limit stands only while the host's latest `host.chat_facts` snapshot says it holds the owed turn (`owed` set, with the account, the pool, the stated reset and the provider's words), whichever of the two facts reaches the server first. Surfaces read it from `chatStatus.limit`. A turn that moves to another account is asked again at question 1 and starts at once. The limit is read from the owner's answer, so a snapshot sent after a restart still says paused with its reset. The server never reads a chat as idle while its host says it holds an owed turn.

The pause is one card, the same on web and phone (`limitCardView` in `@patch/wire`): a full-width card under the turn it belongs to, because it is about the reply that is not coming yet.

- The heading names the limit and the account the chat is set to — "Session limit · Work", or "Session limit · every account" for an Automatic chat — with "Resets in 16 min · 15:00" on the right, ticking. Where nothing stated a reset there is no countdown, rather than an invented one. Once the reset passes with the card still there the countdown goes and the line below says "Credit is back. Carrying on now." All text is at least 14px.
- The headline names a pool a person spends — the session (5-hour) or the week (7-day), never the overflow. Overage is what covers for those two when they empty, and naming it as the limit reached suggests no action.
- One line says what happens next: "Carries on by itself on the first account back." for an Automatic chat, "Set to Work, so it waits for it." for a pinned one. Nothing needs pressing for the chat to carry on, so there is no Send, Continue or Retry, and no setting to choose a behaviour.
- Buttons are drawn only when they can do something now, as buttons, the first one filled: for a pinned chat, "Use Automatic" and then "Use Home" for each other account with usage left, never the account it is already set to (`chat.account_request`; the pin changes and the chat carries on at once); "Switch to Codex" for each other provider with usage left, which starts a new chat on it linked to this one (`04-chats-and-folders.md` § Provider switches); and "Extra usage ↗", a link to the provider's usage settings, only while extra usage failed to cover the limit. An Automatic chat is never offered an account move: it walks the accounts itself, and its card shows only when every account it may use is out. A pressed button waits for the host (the buttons are disabled; a request the host does not confirm is said as "Account not switched"). There is no model picker: a session or weekly limit covers every model on the account.
- A new message to a paused chat just queues behind the owed turn.
- The card is withdrawn from every surface the moment the host stops stating the turn as owed on credit, which is when the chat leaves Paused or its own route has credit again: choosing an account with credit withdraws the card at once, before the released turn has started. A choice whose account is also out keeps the card, now naming that account.

Where Patch states a failure itself, the provider's sentence is not copy anywhere. A failure the provider states structurally is reported in Patch's own words, built from those fields, and that one account is what every surface shows: the transcript, the chat's failed status, and the run log of a job whose chat failed. The provider's sentence is diagnostic detail — it stays in the host log and as the raw field of the structured block — and is never rendered as the failure. This is driven off the structured fields, never off a match on the wording: a failure Patch has no structured account of keeps its real message, in full.

### What a recovery leaves behind

Patch sends only what a person sent, or what a person pressed Continue for, apart from the one visible "Continue" the runner sends to carry on a turn the provider's session holds (§ The turn runner):

- The provider never took it, and the turn never started: the original is delivered once more, and the record does NOT take it again: no second user entry. That is known from the provider's own refusal with nothing it produced following the message.
- A wait that ends carries on the turn the provider took as the one visible "Continue" on the same session. If the provider no longer holds the session, the original is sent.
- A turn whose process died with its host or its machine is not failed: the session is reopened and the one visible "Continue" carries it on (`02-host.md` § Turns outlive the host). A session the SDK aborted unasked waits for the provider like a lost connection. A session that goes idle without a result has nothing more it is doing: the turn ends, and nothing is failed.

- Retry never branches. Only Edit makes a track (`04-chats-and-folders.md` § Branching). A turn that settled has no Retry; the failure of the newest turn carries it.
- Retry in place. A person's Tap to retry on a turn that failed to deliver is
  the same thing from the other side: the surface sends `chat.input` with
  `retryOfSeq` set to the ORIGINAL user message's seq, draws no bubble of its
  own, and the host's resulting `chat.message` folds into the existing bubble
  as another attempt — the `< >` pager gains a page. The page is added the moment
  Retry is pressed, not when the host answers: the earlier reply leaves the
  transcript at once (one `<` away), and only the new run's content appears. The
  page holds the retry's own `localId`, and the bubble shows that retry's delivery
  under it like any message (Sending…, Sends when you're back online, Not sent with
  Send again and Discard); a press while it is pending sends the same id again. The
  page comes off when the retry ends without reaching the record: discarded, or
  withdrawn while queued.
- Retry vs Continue. A turn that failed offers BOTH on the failed message, and both run it on the track it was on. Retry runs that same message again as `chat.input` with `retryOfSeq`: where the agent took the message (the record holds anything it produced for the turn) the host carries it on with the one visible "Continue", and where it never did the message is sent as it was, folded into the same bubble. Continue is always the carry-on. Since a turn fails only for a permanent named cause (§ A turn that did not finish), Retry is for after that cause is put right (signing in again, a setting corrected).
- A failure belongs to the attempt it ended. It sits on the failed turn until a
  Retry of that turn folds in; from then on it is filed on that attempt, where
  the `< >` pager reaches it as a quiet line drawn by the same component.
- A turn that went round again says so, on the message's own meta strip
  (`14-design-web.md` § Main chat panel): `Retried once` / `Retried twice` /
  `Retried N times`.

Why it matters. Unattended work has no one to notice. A job-spawned chat
that dies on its first turn has not yet claimed its task, so it leaves no trace
anywhere — the job records the _spawn_ as `ok`, and the task looks like one
nobody ever filed. A job's run log therefore records a `chat-error` entry
against the job when a chat it spawned fails, in addition to the earlier `ok`
for the fire itself.

## Scenarios

### Surface → server disconnect

- The link state becomes `reconnecting` at once and the surface redials with exponential backoff (1s doubling to 30s). A connection that outlived the wait before it earns a fresh start at 1s, decided when it drops; one that is greeted and dropped sooner than that wait, however often, keeps backing off, so a server that greets and hangs up is never dialled in a loop. Retry now, the app coming back with no socket and a change of network dial at once and start afresh.
- Whether the socket is answering is one fact, held in one place: a frame the server must answer is owed, and a socket that has not been heard from in time is dropped and redialled after the backoff. The greeting owes `auth.ok` and a heartbeat owes `surface.heartbeat_ack`, each within 12 seconds, which a round trip of 8 seconds passes; a dial owes the socket opening and greeting within 30 seconds. Anything heard clears the debt. Every other frame the surface sends is followed by a heartbeat, so the answer proves it arrived, unless the link was asked less than 2 seconds ago: a stream of frames never adds more than one heartbeat per two seconds. The heartbeat every 10 seconds while the surface is in front of the user, coming back to the front, a request with no answer and the machine waking all ask the same question; an idle link is found within 22 seconds, and one something was sent into within 13. A heartbeat's answer queues behind any page still on its way and a frame cannot be seen arriving, so a debt that begins while pages the surface asked for have not all arrived has 30 seconds. A send queue the OS is still taking is a live link, not a silent one. A server cuts a page of history at 64KB of entries, always carrying at least one, and says `more`, so a frame crosses a thin link inside this patience.
- A change of route (a different kind of network, or one back after none) dials afresh at once, open socket or not: a socket or a dial on the old route will never be answered, and a failed dial from the old one says nothing about the server. Only a change counts: the first report is a state, and one that repeats the route does nothing, so reports never restart a dial. The machine waking or unlocking, and a request with no answer, only doubt the link: an open socket must answer a heartbeat, a dial in flight is left to finish, and a connection waiting out its backoff dials now.
- On reconnect the surface sends `hello`, then `feed.resume` with its feed position and the position of every chat it follows (`03-wire-protocol.md` § Account feed). The server sends what changed while it was away. Nothing restarts from the beginning and nothing waits on a host.
- A feed position the server no longer keeps is answered with `feed.reset`, and the surface reloads the chat index; the copy on screen stays until the new one arrives.
- A request that got no answer holds and goes again when the link is back (§ Offline), if sending it twice does no harm: every read, a PUT, PATCH or DELETE, and a POST that says so because it names what it makes by an id the device chose (a pad, a chat, a job, an attachment key, a voice note's `localId`) or sets an absolute value. Any other POST is not sent again: it fails as not reached, since it may have gone through, and the person sees that and decides. A secret shown once (a new webhook address, a rotated secret) is of that kind by nature. A file deleted or renamed is done when the host says it is already gone or already named. While the socket still reads connected, it makes the link prove itself at once with a heartbeat: a half-open socket that does not answer within the answer limit drops and redials after the backoff rather than holding for a transition that never comes, and one that answers is working, so the request fails to its caller instead of going again. A slow or silent host, or a proxy timing out in front of a busy server, never drops a working link, and doubts that arrive while a probe is waiting share it.
- What the user did meanwhile is in the outbox (§ Offline), not in memory.

### Host → server disconnect

A host dials out to the server, so this fires whenever that link breaks: the host or server restarting, or a laptop host sleeping, changing network, or moving out of range. Reconnection is a normal operating mode.

- The server does not wait for a close to notice. It pings every host socket every 1s, and a host that has sent neither a pong nor any frame for 10s has its link dropped; a link that does not return within a further 3s is announced `host.offline` and its chats read Host offline, unless the host announced a restart: then no `host.offline` is sent, the chats read updating, and `host.offline` follows only if the host has not reattached when the restart window ends, carrying the reason `did not come back after the update` (or `restart`). That is within 15 seconds end to end, from one place (`host-away.ts`), which also owns the announced-restart window and the window a freshly started server gives each host to attach. A laptop whose lid is shut leaves a TCP link that looks open for minutes, and surfaces must show it offline within seconds.
- The host's work carries on: turns run, and everything they produce waits in the host's outbox on disk (`02-host.md` § Host outbox).
- Every chat of the host becomes Host offline (§ Chat status). Nothing is marked failed.
- When the host is back and has finished announcing, each chat the outage touched (a turn in flight or a message held) gets one quiet line in its record, `<host> was offline 16:41 to 17:02`, on the host's own clock. A chat that was sitting still gets no line, however recently it was used. The server sends the span (`chat.host_offline_span`) and the host writes the line, so it sits in the record in the host's own order. Only a real outage writes it: an announced restart or update writes none, and neither does a drop shorter than a minute.
- On reconnect the host resends everything after the server's last acknowledged outbox position, in order, then carries on live. Messages the server held for it are delivered (§ Guaranteed input delivery), and each chat's status follows the facts that arrive.
- The server announces `host.online` to surfaces.

### Offline

Having no network, or a poor one, is a normal state, not an error. The work of an AI chat happens on another machine, so a person keeps working and the AI gets it later.

- One status line, across the top of the window, says which fact holds; the one function that decides it reads the link state and the open chat's status, so every surface says the same words and nothing else repeats them: no banner, no composer placeholder, no toast. Its states, in order of precedence:
  - Offline: the link is down and the device has no internet (the OS's answer). A link that still answers is never offline, whatever the OS says.
  - Updating: the server announced a restart and the link is down, or the open chat's host is updating (§ Chat status). Server and host restarts are the same word, with no version and no time estimate; the user is never asked to tell them apart.
  - Can’t reach Patch: only once a dial has failed since the link was last up. A redial still in flight, as on resuming from the background, shows nothing, and a dial that failed while the device had no internet does not count: when the network returns the device dials at once and starts clean.
  - `<host> is offline. Last seen 16:41`: the open chat's host is offline. This is the only line that names a host.
    Link states win over the chat's host state, because what the device knows about hosts is stale while the link is down. The right side of the line reads `N waiting to send` from the outbox: what the device still holds, not what the server holds for an away host.
- Connected means the server has greeted the device. A socket that opens and is dropped before the greeting is not a connection; the restart notice stays up through repeated redials until the greeting arrives or the restart window ends, so the line does not flicker.
- No grace-period banners, no escalation for how long the server has been gone, no takeover, no toast caused by having no network. A slow or intermittent link shows no banner and no toast: requests simply hold, and a screen with nothing yet to show says so itself (§ Loading).
- A search while the link is down holds like any request and says "Searches when you’re back online"; a search the server answers with an error says "Search failed", never a status code.
- Requests hold. A request that got no HTTP answer waits for the link and goes again, in the one request layer. No answer is what the request layer saw happen, not what an error says: a fetch that rejects, or a 502/503/504 from a proxy with no Patch error in it. A request that ran out its own ceiling got no answer either. A caller that aborts is not sent again. When the link proves to be working the request goes once more, since it may have been lost with the connection before this one; lost again on a working link, it fails to the caller. A real answer (4xx, 5xx) is an error, reported as everywhere else. A server that answers is never "offline". The call that renews the credential is the one request that never holds: the socket's redial waits on it, so it is one try with a 30-second ceiling and the redial's backoff is its retry; a call whose renewal only failed waits for the link and asks again. A read (GET) is safe to send again, and a replaced socket does not prove its HTTP connection dead, so a read begun before the socket was replaced (the link came back after a loss) goes again beside the first: the first answer wins and the other is let go, with never more than two out, the oldest and the newest, so a link that drops every few seconds still lets a slow read finish. Only a server's answer, or the failure of the last request out, ends a read: a connection that dies half way through its body waits for the other request. A read begun before the route changed (a different kind of network, or one back after none) has lost its connection for certain, and is cut and sent again in its place. A launch's first greeting replaces nothing. A read on a link that has not changed is never sent again, however long the server takes, and no timer does it; a call that writes, or that the server takes 90 to 150 seconds over (speech, MCP apps and transcription are all POSTs), is never sent again by this. The caller's own abort reaches the request that answers, body and stream included. A read that is only waiting for an answer on that unchanged link ends with the caller's own Retry (§ Loading).
- The phone owns what the user did. Every change (a message, a new chat, rename, pin, snooze, mark read, archive, delete, a job or Pad edit) is stored in the outbox on the device before anything else happens to it, shown at once as if it had landed, kept across the app being killed, and sent in order per chat (job, view) when the link allows. An item that is not sent (refused, or past its hour) holds everything behind it in its lane until it is sent again or discarded; discarding a new chat discards the rest of its lane, which belongs to a chat that will not exist. The pending count and each item's delivery state are read from the outbox alone; no store or screen keeps its own copy. The outbox is replayed once per reconnect, whatever mix of link and host events the reconnect brought.
- Changes are safe to send twice. A payload is an absolute value (set pinned, set name, read, snooze until T) or carries an id the device chose (a new chat's `chatId` and `localId`, a turn's `localId`, a job's `id`), so a repeat after a reset mid-request does no harm and the server keeps no idempotency store.
- One hour. A change the phone still owns that the server has not confirmed within an hour is not sent. It is shown as not sent, with a reason ("not sent within an hour", or the plain sentence from `errorCopy` for the server's refusal; the server's own code and message appear only under Details) and Send again or Discard, never dropped silently. A message that was handed to the link and never confirmed says "Not confirmed within an hour" instead, with the same two actions: the server may have it, and Send again is safe because it goes under the same id (§ Guaranteed input delivery). Whether an hour has passed is read when it is about to be sent and when it is drawn, whether or not it was handed over; the outbox exposes the earliest moment an entry's state changes by itself so a screen re-reads once at that moment. Once the server holds a change (a message for an offline host), it is the server's (§ Guaranteed input delivery).
- Not now is not a refusal. When the server answers a change with a condition that resolves itself (`daemon_timeout`, `host_offline`, a host restarting), the outbox holds the change, still inside its hour, and sends it again when the link or that host's presence next changes. Nothing retries on a timer. An attachment is held the same way: the server answers `host_offline` with the host's id at once, and the file goes again when that host is online.
- A new chat the server lists is a new chat the server has. Its change is done the moment the chat is listed, whatever answer the request got or lost, so a chat that was made is never also shown as not sent. A not-sent change is drawn once, under its row in the sidebar, in line with the row's text.
- New chats are never refused for being offline. A new chat appears in the list at once ("Starts when you're back online") under an id the device chose. For an offline host the server holds the spawn in the host's inbox and the chat exists meanwhile.
- Device copies are never replaced by an error. Chats, transcripts, projects, folders, jobs, hosts and Pads (their screens and files) are served from the device first. A refresh replaces a copy only with a newer good answer; one that cannot be answered or is refused leaves the copy as it was. A chat the device does not hold says it needs a connection; it is never shown empty.
- Whose data it is. A credential the server refuses or that expires is forgotten with the copies of the server's data (the chat list, cached transcripts, settings): unsent messages and changes, drafts and the rest stay, and are there when the same account signs in again. The account is left only by signing out, which says how many unsent messages or changes it will lose, or by pairing as a different account from the one the data belongs to; then everything of the first is dropped, in memory and on the device, before the second can read or send. Pairing the same account again drops nothing. What describes the device itself (its key, its server, its logs, its layout and settings) stays. The browser and the desktop app do the same with the page's storage and databases, record the owner for a browser already signed in, and another open tab reloads when the account in it changes or goes. The same rule, in `@patch/client`, is the phone's.
- Diagnosis needs a network. With no internet on the phone there is no diagnosis: the Offline line is the whole story and nothing is probed.

### Loading

What a screen draws for something it loads is one rule over the load's own facts (`loadView` in `@patch/client`), the same on web, desktop and phone, whichever owner holds the load (a device copy, or the web's query cache).

- A value the device holds, or has just been answered, is shown, and nothing else is said: a refresh that is slow, or refused, changes nothing on screen (§ Offline, device copies).
- With no value yet and the link down, the screen is waiting for the connection: it says "Opens when you're back online", looks unlike loading, offers no Retry (it fills in by itself when the link returns, and a read refused meanwhile is asked once more), and always keeps its way back (a chat that has no copy yet keeps Back to chats or Back to Manager). Waiting comes ahead of loading and of failed, never ahead of a value.
- A Files screen whose host is away, with the link up, says "<host> is offline" in place of loading and of the refusal it caused: a host that is away is not a phone that is offline. Retry stays, and the host coming back is heard from presence: each file or folder that has nothing to show is asked again once on the return, with no Retry press (what is held is left to the host's own announcements).
- Every fetching screen is one of these: a surface that has a value, loading, waiting, or failed with Retry, including the first page of a chat's history, so a chat the device has not read never shows as empty before the server has said so. A screen draws these through `loadView` (`LoadState` on web, `NotLoaded` on the phone) and does not word them itself.
- With no value yet and the link up, the first 8 seconds of an ask show the screen's normal loading state. After that it says "Still loading" with Retry. A load that was refused or failed says what failed in the words of `errorCopy` ("Couldn’t load list"), the code and the server's wording out of sight, with Retry.
- Slow is a fact about the load: it began 8 seconds ago and has not settled. It cuts nothing. Nothing in the request layer ends a read that is waiting on a link that has not changed; the server may take as long as it takes.
- Retry replaces the ask. The old one is cancelled where cancelling frees something (a served file), and its late answer writes nothing. A load that never settles never blocks the next ask of the same copy.
- A load that got no answer asks again once when the link next returns, and only if a screen is still showing it, so a returning link costs one request for each load on screen and none for the rest.
- Signing out ends every load in flight: an answer for the account that left is written nowhere.

### Connection page

Reachability is a chain: this phone → the Patch server → each host. Each node reads reachable, not answering (with the reason it gave) or can't check from here, because a link before it is broken, with when it was last seen. The server is probed once; hosts are read from what the server reports. The page is opened from Settings and never taken over the app. The status line offers it only as "Can’t reach Patch" (the device is online and the server does not answer), where it is worth reading; the other states are not tappable. The server node says why in plain words: the address could not be looked up, refused, timed out, a proxy says the server is down (502/503/504), or TLS; hosts past it read can't check, with when each was last seen. Retry dials at once and probes again; Report copies the chain and the surface's build.

### Hosts fail independently

Offline is per host:

- Chats on reachable hosts stay usable while another host is down. The status
  line names the host only while the open chat is on it.
- Every buffer below (pending webhook/cron payloads, held messages) is
  keyed per host and flushed when that host reconnects.
- A chat, job or voice request stays with its own host, whose folders, tools and
  state are the ones it needs (`04-chats-and-folders.md`).
- While the Manager host is offline, Manager and Speakers are unavailable,
  and the surfaces say so (`06-threads-manager-speakers.md`). Announcements
  on the channels those threads mediate still go out from the hosts that own them
  and are still recorded, so the thread has them as context on its next reply
  (`09-notifications.md` § The broadcast log).

### Host-offline UX

An offline host is an explained state, not a failure.

- A host's chats show that host as offline or updating (§ Chat status), scoped to that host. Navigation and reading stay available.
- A message or document save into an offline host is accepted and held, and delivered on reconnect. Host settings do not queue: they are disabled while it is offline.
- An unsent message has exactly one line under its own bubble, whoever holds it, with Retry beside it: "Sends when you’re back online" while the link is down, "Sends after the update" while updating, "Sends when <host> is back" while the host is offline, and "Sending…" once a message has been handed to the link and gone about a second without the server's answer. A message the server confirms within that second shows no line. A message not yet handed over, with an earlier message of its chat showing a line of its own (not sent, sending or waiting), reads "Sends after the message above", with no Retry since pressing it would do nothing; when the link or host is down their line wins. It clears by itself when the one above is sent, discarded or confirmed. There is no transcript notice for a held message and no "Checking…" on the send button.
- File browsing, file open and document history on an offline host show a calm "<host> is offline". A host-away answer (offline or updating) is a state, never an error toast.
- Every refusal because a host is away says so in one wording: the host's name with Updating or offline, built in one place from the same away state and one host-name lookup. A client never builds its own wording or falls back to the host's id.
- A new chat for an offline host is accepted too (§ Offline).

### Guaranteed input delivery (surface → host)

A user's `chat.input` is either delivered or shown as not sent. Every input carries a `localId`; the host dedups on `(chatId, localId)`, and so does the server for what it holds, so re-delivery is a safe no-op.

- The outbox keeps a turn from Send until the server confirms it holds it, including one still uploading an attachment and any text behind it. After a restart the rest goes through the same queue in order.
- One id, one answer. The server confirms a message with `chat.input_ack` carrying `forSurfaceId`, to the surface that sent it, as soon as the message is on the server's disk: in its queue file, or on the host's inbox for one that goes straight on. A write that fails is refused instead: `chat.error` `input_not_saved` naming the message in `rejectedLocalId`. Only a `chat.error` whose `rejectedLocalId` names a turn refuses that turn: it is not sent, for the plain reason, until the user sends it again or discards it. A try-later code (`daemon_unavailable`) that names it holds it for its host. Any other `chat.error` is the chat's and never touches the outbox. A server older than this leaves such an error unnamed; the turn then stays unconfirmed, drawn as Sending…, until the user presses Retry or its hour ends.
- The host's own `chat.input_ack` (no `forSurfaceId`) means the message landed on the host and ends the server's hold; the surface has already let go. A message the host refuses after the server confirmed it is the chat's to show: the refusal is an error entry in the chat, drawn as such, whenever the host knows the chat. A refusal for a chat the host does not know has no place in a chat's record and is shown only to the surface that is looking.
- Retry. On a message not yet confirmed it sends the same id again and asks the link to prove itself; pressed any number of times it is one message. On a message that was sent it runs the turn again where it is, as a new turn folded into its bubble (`retryOfSeq`), with the attachments it had; its id is derived from the bubble and the attempts it already has, so one retry is one turn however often it is pressed. Web and phone offer it the same way, on any sent user message.
- Uploads. A message still uploading says how much has gone: "Uploading 40%", each of its files counted alike, or "Uploading…" while nothing is known to have gone (a relay does not say). An upload is given up on only when nothing has moved for a minute, not when a minute has passed, so a large file on a slow link finishes. Each file goes under its own key (`01-server.md` § Draft attachments), so one sent again after a lost answer is the same attachment, not a second.
- Changes on the socket. Stop, model, effort, approval mode, account, Continue, a queued message's remove, run-next and edit, an answer to a permission request or question, a command for a call, an edit's fork, an edit of areas and tasks, and a draft's text (the composer's and a new chat's) are changes in the same outbox, in lanes of their own so a message stuck ahead never holds them. Each goes as `change` under its own id and is done when the server answers `change.result` for that id (`03-wire-protocol.md`); a socket that closes first leaves it held for the link, and it goes again under the same id, which the server answers without doing it twice, including a copy that arrives while the first is still being handled. Stop and Continue name the turn the person was looking at, so one held across a drop can only end that turn: the server answers `stale` when it is no longer the running one (or the latest failure), and the surface clears it without a word, since what the person wanted has come about. An older surface's bare Stop still ends whatever is running. The check is the server's, from the host's facts, and the host never sees the turn id, so older hosts are unaffected; the one gap is a turn that ended and another began on the host before the server heard of it. A change for a host that is not linked is answered `later`, not `done`: the outbox holds it, still shown as waiting, and sends it when that host returns, within the hour. A model, mode, account or effort is an absolute value; a queued message removed or already run is a no-op. An answer is done when the host echoes its request (`chat.permission_response`, sent for an expiry too), not when the server has it, so a drop before the echo sends it again, and so does its host coming back without having echoed it (a restart can lose what it was handed); the host, which remembers how it settled, echoes again. Pressed twice it is one entry. A command for a call is not held for its host: `later` refuses it at once with a message, since a call is now or never. An edit's fork has an id of its own: the same edit still waiting in the outbox is the one already there, so a double press is one fork, and sending it again is too, while the same text edited in again once the first has landed is a second fork. Task and area edits share one lane, so they apply in the order made, and their refusals show above the task list. A draft has a lane of its own; its edits replace the one still waiting, so a link that is down for a while leaves at most the last text, and a removal is held the same way until the server has it, with no list of owed ids kept apart; it is not counted among what is waiting or not sent, since the person did not do it, and it never expires: the hour is for what a person sent, not text they are still writing, so a draft typed offline goes whenever the link returns. A draft sent before this was a change is not carried over: one typed offline and never sent by the old build is not sent. A change the server refuses, or does not confirm within the hour, shows where it was pressed: on web a line above the composer in the chat with Send again and Discard, and on the phone the same line above the composer, with the chat's row in the list saying so too. A refusal that means the message had already gone, or was never there, clears silently. A server that did not say `changes` is sent the bare frame, and the change is done once sent. The meeting controls are not yet changes.
- Sending is never counted out by the link. A link that drops any number of times leaves a turn waiting and sends it again on each reconnect; only its hour, or a refusal that names it, ends it.
- Every input goes through the server's queue and then the host's inbox on the server's disk (`01-server.md` § Host inbox), whether the host is online or not. It is sent with a position until the host acknowledges, and applied once, so a half-open socket or a server restart loses nothing and runs nothing twice. Held inputs for an away host are delivered in arrival order when it returns.
- A message the host has not taken within seven days is not delivered: the chat shows an error entry naming the host and quoting the message (`held_message_expired`) and its status becomes Failed with that reason. The queue sends the host `chat.held_input_expired` so its own record says the same.
- A connected host is not proof that a worker is healthy. Ten minutes with no provider event or tool progress ends a started turn with a visible, retryable "agent stopped responding" error.
- A turn that was delivered, started and failed for an unclassified reason is reported on the message, with Retry, as a brand new turn (the original is recorded as run; resending its exact input would be deduped to nothing).

### Server restarts

- All connections drop; surfaces show Updating until the server greets them again or the restart window ends (§ Offline).
- The stop is bounded: every connection gets the going-away notice, open requests are cut rather than waited on, a socket still open 2 seconds after its notice is closed, and a stop that has not finished in 15 seconds ends the process and is logged as a fault.
- Nothing is marked failed and no chat changes status because the server went. Turns keep running on their hosts, whose outboxes hold what they produce.
- The server starts from its record, chat index and held messages on disk (`01-server.md`), so every chat and its history is available to surfaces as soon as it is up, before any host has reconnected.
- Hosts reconnect and resend everything after their last acknowledged outbox position; surfaces resume the feed from their positions.

### A host restarts

- Turns, terminals, watches and background jobs run as their own processes and keep going. The host reattaches to them on start and loads only the chats with live or owed work, which includes a chat whose last turn failed, so its Continue still has a chat to act on after any number of restarts (`02-host.md` § Host restarts, § Chat loading).
- Every stop the host chooses (a self-update, a service restart, a signal) announces itself first (`host.restarting`, with `update` as the reason when the installer is what stopped it), so its chats show updating rather than Host offline (§ Chat status). Anything refused because the host is away (a new chat, an AWS profile check) names it as updating or offline from the same away state. A host that crashed is Host offline until it returns.
- When the host is back each turn is live again, or ended while it was away and reported through the outbox, or, if its process is gone, continued on the provider's session (§ Continue).

### A host's machine goes down

- The turns' processes die with the machine. When the host is back, each turn that was running is continued on the provider's session (§ Continue).
- Chats with no turn owed come back idle and stay there — a reboot does not wake a chat that was already finished.
- A turn that was mid-tool-call loses that tool call; the provider's session holds everything up to it.

### Requests for unknown chats

The server answers 404 `chat not found` for a chat id it has never registered. Its chat index is persisted, so a registered chat is known whether or not its host has reconnected; `host_offline` is only for a known chat whose host is away. A request about a registered chat the server has not yet loaded into memory (after a restart, before its host reattaches) is answered from the persisted index, with the chat's host and status known: focus changes, meeting requests and messages are accepted or held exactly as for a loaded chat, never refused as unavailable.

### Events for unknown chats

- A `chat.state` or `chat.error` for a chat absent from both the chat index the surface holds and its own optimistic rows is ignored. State and errors update a chat; they never create one.
- Hidden is independent of failure: a hidden background/job chat that becomes Failed remains in Hidden and never moves into the main project list. Archived and deleted lifecycle states still take precedence over Hidden.

### Webhook arrives while a host is down

- Server can't route to that host. Keeps the fire in `/data/fires/<fireId>.json`, waiting on that host.
- When that host reconnects, server releases what it kept.
- Bounded: max 100 waiting per job; the oldest is dropped and its run row says so (`dispatch-error`).
- A webhook subscription's delivery is not a fire: it goes to the chat's host through the message queue, which holds it.

### Cron fires while a host is down

Patch's server owns the cron scheduler (see `08-triggers-and-jobs.md`), so a tick still fires regardless of host presence. Routing the resulting action is the question:

- Server fires the trigger, evaluates the filter, resolves action templates as normal.
- If the action's host is connected, it dispatches over that host's WebSocket.
- If that host is offline, the fire is kept in `/data/fires/<fireId>.json` (as buffered webhook fires are) and released when the host reconnects.
- Bounded the same way: max 100 waiting per job; the oldest is dropped and its run row says so (`dispatch-error`).

A buffered fire does not wait unseen. Once any fire waiting on a host is more than 10 minutes late the server adds one silent entry to the notification bell, never a push, naming the host, the jobs waiting and the time the oldest was due, so the user finds out on opening the app. That is one entry per outage, however many fires pile up behind it, and one more when the host is back (marked on the waiting fires so a restart does not repeat the first). When the host returns and the fire is released more than 10 minutes after it was due, the chat it creates is named `<job> — ran late (due HH:MM)` (the due time in the account time zone, zone named: `due 03:00 GMT`); a `message` fire into an existing chat leads with `[Ran late (due HH:MM zone): its host was offline.]`. A job may also ask its host to wake ahead of time (`08-triggers-and-jobs.md` § Wake host).

If a host stays offline through multiple cron firings, the user gets a backlog of spawns/messages on reconnect rather than missed work. For idempotent jobs (e.g. "spawn a daily bus-watch chat") this is usually fine; for jobs where a backlog would be wrong, the job should set its own dedup key inside the spawned chat's prompt.

A backlog released by a reconnect is still subject to the job's own concurrency limit (`08-triggers-and-jobs.md` § Concurrency) — a host coming back does not let a limited job run its whole backlog at once. This is the difference between the two queues: the pending buffer is per host, capped, and drops its oldest when full; the concurrency queue is per job and unbounded — a fire waits, it is never refused.

In-chat timers use `patch_wake_me` (`02-host.md` § Self-wake), which is durable across host restarts: the pending wake is persisted to disk, re-armed on boot, and any wake that came due during downtime fires once on restart (`principles.md` § Patch-owned state).

### Voice session mid-disconnect

- All voice surfaces (phone, web, voice device) stream audio to the host over WSS for host-side Whisper + Kokoro. If the WSS drops, the audio session ends. On the phone/web, surface UI shows "voice disconnected" and falls back to text input. On the voice device, LED ring shows the disconnected state and returns to idle.
- Reconnect resumes the next voice session from scratch — audio sessions are not replayed on reconnect. Dictation is the exception to "audio is ephemeral": a dictation's audio stays on the device, written as it is made, until the words it became have landed, the dropped live leg is not redialled, and the whole recording is read once at the stop through the transcribe route, which waits for the link (`07-voice-app.md` § Dictation engines). The app being killed or updated during a recording does not lose it: the next launch reads it and lands the words where the dictation was.
- If a voice user-turn message had been transcribed but not yet delivered to the chat when WSS dropped, the host retries on reconnect. If retry fails within 10s, the surface is told "delivery failed, try again."

## What we don't do

- No transactional guarantees across chats. Each chat is its own stream.
- No end-to-end receipts for notifications — we don't confirm a user actually saw a push. (User input, by contrast, IS delivery-guaranteed — see Guaranteed input delivery. The distinction: an input we accept must reach the host or fail loudly; a push is fire-and-forget.)

## Observability

- Every WebSocket connect/disconnect logged with reason code.
- Host heartbeat dashboard in the web app (admin/developer view).
- `patch doctor` (CLI) runs: check server reachability, per-host status, pending webhook/cron count, failed chat count. See `17-cli.md`.

## Cross-refs

- Frames, positions and the account feed: `03-wire-protocol.md`
- Status authority, held messages and the chat record: `01-server.md`
- Host outbox and reattach: `02-host.md`
- Account states, limits and sign-in: `10-auth.md`
- Device copy and loading: `05-surfaces.md`
- Surface heartbeat + presence: `05-surfaces.md`
- Notification-on-disruption: `09-notifications.md`
