# Notifications

Outbound messages from a chat to the user (not to another agent).

## Notifications are a doorbell, with a bell to look back at

A notification is a doorbell first: it exists in the moment, on whichever surface it reaches, and the OS keeps its own copy (phone notification centre, macOS notification centre). The user can still miss one, dismiss it by accident, or have it dropped because the chat was already on screen, so the server also keeps a short log of what agents sent, and the web surface shows it behind a bell.

- **What is logged:** every agent-sent notification (`patch_notify` at any importance, and `patch_ask_human`'s push). Not logged: a `patch_call` ring, and the notifications the server raises itself (turn finished, permission waiting, batch check-in) — those have their own place in the sidebar (`04-chats-and-folders.md` § Chat model).
- **Entry:** id, source chat, message (as the agent wrote it), importance, `deepLink` if any, time sent, and read state. Logged whether or not the channel was suppressed — the log is "what the agent said", not "what reached me".
- **Read state is account-wide and server-held**, so reading on the web clears the unread state everywhere. An entry is unread until the user opens it from the bell (which also opens its source chat), presses "Mark all read", or reads its source chat: reading a chat marks every unread entry for it read. A push being tapped does not mark one read, since the log is a separate surface from the OS tray.
- **On the chat row:** logging an entry for a chat marks the chat unread (`05-surfaces.md` § Chat status), so its row draws the ordinary unread `done` dot (`14-design-web.md` § Status badges) until the chat is read. The row reads the chat's read mark alone and never the log. Like any unread, it lifts only the quiet states — a chat that is working, failed or waiting on a decision keeps that badge, which outranks unread. There is no separate bell glyph on the row: one column, one mark.
- **The bell** sits in the web header. It shows no count; the unread total is only in its accessible label. Opening it lists entries newest first, unread ones visibly distinct from read ones. Clicking an entry marks it read and opens its source chat.
- **Background work in the bell.** Long jobs a person should not have to watch (a speech-model download, a component install on a host, the Claude Code install, adding a machine) are tasks, one shared mechanism (`startAppTask` in the web client). A running task is a row at the top of the bell panel with its label, a progress bar and a figure (`212 of 590 MB`); the bell button shows a spinning ring while any task runs. A failed task stays as a row: the label on one line (truncated, the full name as its tooltip), the dismiss `×` at the right of that line, the reason in words below, and what the work itself reported behind `Details`. A finished task becomes an ordinary entry (`Dictation is ready`) that opens where the feature is used, and raises a system notification with the same deep link when the device allows notifications. Host component downloads and agent CLI installs (Claude Code, Codex) are followed from the host's own report, so a download started from Settings → Hosts, the first-use window or the meeting speech setup, or an install shown on Connect a provider, shows in the same place, and each of those reads its progress from the same task. Adding a machine is followed from what the other machine reports to the server (Connected, Download Patch with its MB, Start agents); Continue in background leaves the screen and the task goes on, and the figure is live only once the installer's own code reports it (the large download inside the shell bootstrap reports its size after it ends). Finished entries are kept on the device for the session; they are not agent notifications and are not part of the server's log.
- **Retention:** the newest 200 entries. Older ones are dropped; read ones are never dropped before unread ones within the cap.
- **Live:** a change to the log is broadcast to every surface as `notifications.changed` (`03-wire-protocol.md`), and surfaces refetch.
- The source chat stays the canonical record: every `patch_notify` call is also a tool-call entry in the source chat's history. There is still no cross-channel timeline of OS-level toasts — the bell shows what agents sent, not how it was delivered.
- The server's broadcast log (speakers) stores broadcast metadata for the agent's reply-context purposes. The thread's agent sees it only when interpreting a reply.

Not in the bell: it is not how a chat becomes worth looking at later. That is a status (`04-chats-and-folders.md` § Chat model), persisted and set by a different tool. A notification does, however, un-archive (but not un-hide) its source chat (`04-chats-and-folders.md` § Chat model), so the chat that rang is in the list when the user follows it.

REST: `GET /api/notifications` → `{ items, unread }`; `POST /api/notifications/read` with `{ ids: string[] }` or `{ all: true }` → the same shape.

## `notify` vs `send_to`

These are the two cross-chat tools and they answer different questions:

| Tool                                               | Receiver                                                                                | Persisted as                                                                                                                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `patch_send_to(chatId, message)`                   | An agent in another chat.                                                               | A `user`-turn message in the recipient chat. The recipient's agent processes it as if you said it and will respond conversationally.                                     |
| `patch_ask_human({ task, why? })`                  | The user, when only they can unblock the agent. Pushes and un-archives the source chat. | Tool-call record in the source chat.                                                                                                                                     |
| `patch_notify({ message, importance, deepLink? })` | The user, on whichever OS surface the server picks from their presence.                 | Tool-call record in the source chat. Nothing in the recipient thread's session JSONL — see Broadcast context below for how the receiving thread's agent learns about it. |

Mental shorthand: if the destination is an agent, it's `send_to`; if the destination is a human, it's `notify`.

## Channel ≠ surface

Two distinct concepts:

- Surface = where patch the app runs: web app, mobile app, voice device. A surface hosts an active session of patch.
- Channel = where a notify gets delivered: phone push, desktop OS toast, voice speaker.

They overlap (your phone hosts both the mobile-app surface and the phone-push channel) but they're different concepts.

`patch_notify` takes no channel. The agent says how much a message matters and the server routes it: every computer, and the phone too when the user is away from their computer (§ Reaching the user).

## The `patch_notify` tool

Available to every chat (project chats, special threads, automated jobs):

```typescript
patch_notify({
  message: string,
  importance: 'silent' | 'normal' | 'urgent',
  deepLink?: string,
  quickReplies?: string[], // at most 2
  spoken?: string // urgent only, max 200 chars
})
```

**An agent knows two things: what it has to say, and how much it matters.** It does not choose a channel, and there is no channel argument. Whether the phone is also sent one is a fact about where the user is standing, and the server is the only thing that knows it: **every computer always, and the phone as well when he is away from his computer.** Every rung goes by the same rule, except `urgent`, which goes to every device — every computer and every phone — whatever the user is doing, with a more urgent sound.

Speaking out loud is a different act, not a delivery option, so it is its own tool:

```typescript
patch_speak({
  message: string,
  deviceId?: string
})
```

It fills the room, anyone in it hears, and nothing is left behind to read later. `deviceId` names a speaker; omitted, the server picks one as in `### speakers`.

`deepLink` is an `https://` link, which the OS routes to an installed app that answers for it, or one of Patch's own (`patch://`), that the notification should open instead of the source chat. Any other scheme (`tel:`, `intent:`, an app's own) is refused by `patch_notify`, and by the phone and web for a link that reaches them (`isOpenableLink` in `@patch/wire`): the agent does not choose what another app is told. Only a delivery that lands as a push acts on it (see `### push` below); a desktop toast or a speaker ignores it. Every notify's tool-call record carries the `deepLink`, so the chat transcript shows the same tappable link that fired (`14-design-web.md` § Main chat panel, `15-design-mobile.md` § Chat detail).

`spoken` is a short line read aloud automatically, on the phone or desktop app, when an `urgent` alert goes out — sent at any other importance it is refused. The tool description tells the agent this, so it writes one plain sentence meant to be heard.

`quickReplies` is at most 2 short strings the agent can predict as likely answers (e.g. `["Yes", "Snooze 10 min"]`). Each becomes its own button on a push or desktop notification (§ Notification actions); tapping one sends that exact text back into the source chat as the user's reply, the same as typing it. From a restricted chat or turn the host sends them as `restrictedReplies` instead, and a tap sends the text `restricted` (`08-triggers-and-jobs.md` § What a restricted chat sends or schedules); an app from before that name offers Reply alone. Omitted, the notification carries Reply alone.

The call is fire-and-forget from the source chat's POV — a tool call recorded in the source's history, after which the host takes it from there.

## `patch_ask_human` — blocked on a person

Permissions and questions already escalate themselves: a chat that blocks on either comes out of Archived and pushes (`04-chats-and-folders.md` § Chat model, § Waiting on you). That covers a decision to make and a tool to approve. It does not cover the third case — work only a person can do, in the world:

```typescript
patch_ask_human({
  task: string,
  why?: string
})
```

Granting a permission the OS will only take by hand, plugging something in, signing a form, taking a photo. The agent is blocked, but there is nothing to approve and nothing to decide, so neither existing path fits, and without this a job in that position can only write into a chat nobody is looking at.

It goes to the computer and the phone both, at the alert rung, and **declares the chat's status as `question`** (`04-chats-and-folders.md` § Chat model), which un-archives it and shows it through Hidden while it stands: a chat blocked on a person cannot stay hidden. Blocked on an answer and blocked on a person are the same fact about the chat, so they are the same kind.

Declaring is what makes the ask survive the notification. `task` becomes the line on the chat's row and is persisted, so a missed push does not lose the request and a restart does not either. It stays until the user puts a turn into the chat. Write `task` as an instruction the user could follow without opening the chat; `why` carries the consequence of not doing it. Having called it, the agent decides for itself whether to wait or carry on with whatever is still possible — the platform does not park the turn on its behalf.

## `patch_decide` — decisions and answers for later

A long-running chat often needs something from the user that it should not stop for: a choice, an approval, a draft to sign off, a finding to acknowledge. Asked in prose, it ends up an hour of transcript away, phrased against context the agent has since compressed ("what do you think of the designs from earlier?"). `AskUserQuestion` blocks the turn and expires. A decision card is neither: it is posted, the agent carries on, and the card stands on its own until the user deals with it.

```typescript
patch_decide({
  cards: Array<{
    kind: 'yesno' | 'choice' | 'text' | 'answer' | 'todo' | 'form',
    title: string,             // ≤ 120 chars, one line: the decision itself, readable with nothing else on screen
    context?: string,          // ≤ 2000 chars of markdown: what the user needs to decide, nothing else
    images?: string[],         // ≤ 6 image files inside the chat's folder
    refs?: Array<{ label: string, url?: string, path?: string, pad?: string }>, // ≤ 8, exactly one target each: an http(s) url, a file that exists in the chat's folder, or a Pad
    draft?: { label: string, text: string }, // the thing being approved, e.g. { label: 'WhatsApp to Mum', text }
    options?: string[],        // choice only: 2–8 labels, ≤ 80 chars each
    multi?: boolean,           // choice only: the user may pick several
    labels?: [string, string], // yesno only: the two buttons, default ['Yes', 'No'] (e.g. ['Approve', 'Reject'], ['Send', "Don't send"])
    questions?: Array<{        // form only: 1–20, answered together
      kind: 'yesno' | 'choice' | 'text' | 'number',
      question: string,        // ≤ 200 chars, one line
      options?: string[],      // choice only: 2–12 labels, ≤ 80 chars each
      multi?: boolean,         // choice only: the user may pick several
    }>,
  }>, // 1–10
}) // → { ids: string[], snoozed?: true }

patch_decisions({ withdraw?: string[] }) // withdraws those still open, then → this chat's newest 50 cards with their status
```

Kinds:

- `yesno`: two buttons. One tap answers.
- `choice`: one row per option; one tap answers. With `multi`, rows toggle and a Send button answers, enabled once one is picked.
- `text`: a typed answer and Send.
- `answer`: something the agent found or finished that the user should see, not a question. One button, `Got it`.
- `todo`: things the user does away from the chat that the agent cannot detect, ticked off one by one. A question is never a `todo`. Where the agent can detect it, it also sets a watch and withdraws the card when it sees it done.
- `form`: several questions answered together on one card, each with the control its kind takes: Yes/No, its options (one, or several with `multi`), a typed answer, or a number. `Send answers` sends them all at once, enabled as soon as any one question has an answer; the rest may be left blank. For questions that belong together, such as the fields of a form the agent fills in for the user; a question that is its own decision is its own card.

Every card also has a note field, so a note can go with the answer, and a note can always be sent on its own: there is always a way to say that none of the options fit. On `yesno` the note sits above the buttons, so it is typed first and a button sends it; on `choice` it sits under the options. On both, `Send note` sends the note alone, and the turn's answer reads `None of these`. On a `multi` card Send sends the picks with the note, or the note with nothing ticked. On `text` the typed answer is the whole reply, and `Nothing to add` answers with exactly that. A card with a `draft` shows it in full; the user can edit it before answering, and the edited text is part of the answer. The arguments are validated whole; a card that breaks a limit, a `draft`/`options`/`multi`/`labels` on the wrong kind, an image that is not a png, jpeg, webp or gif inside the chat's folder, or a ref path that is not a file or folder inside it refuses the call with the reason, posting nothing. Images are published to the server when the card is posted, as `view_file` does (`14-design-web.md` § view_file), so every surface loads them by URL.

Cards are persisted per chat on the host, so a restart, a deploy or a compaction loses none of them. A card stays open until one of:

- Answered: the host sends the answer to the agent as a user turn in the chat, queued behind a running turn like any message. The turn restates the whole card, so it stands alone after a compaction: `[Decision] <title>`, then the card as posted (`Context:` and its text, `Options: A | B | C`, and the draft as approved, `Draft (as written) - <label>:` or `Draft (edited) - <label>:` with its text), then the user's part: `Answer: <option(s), button label or typed text>` and `Note: <note>` when there is one. An `answer` card with a note sends `[Answer] <title>`, its `Context:`, and `Reply: <note>`. A `form` card sends `[Decision] <title>`, its `Context:`, then `Answers:` and a `Q: <question>` / `A: <answer>` pair per question (several picks joined with `, `, one left blank as `A: Not answered`, so the agent does not read it as a no), and `Note: <note>` when there is one. A note on a `todo` card sends the same turn, but the card stays open (only ticks or the agent settle it) and is listed as open (below). The card is marked answered before the turn is queued, so a second answer is refused; if the turn cannot be queued the card goes back to open.
- Acknowledged: `Got it` on an `answer` card with no note. Nothing is sent to the agent.
- Dismissed: `Dismiss`, on any card. Nothing is sent to the agent; it is the user declining to engage, not a refusal.
- Withdrawn: the agent's `patch_decisions({ withdraw })`, when the question no longer applies or the user has answered it another way.

An answer is an ordinary message that names its card: `chat.input` carries `answers: { decisionId, picks?, draft? }`, and its text is the note (the answer itself on a `text` card, the reply on an `answer` card) with its attachments beside it. The host, which owns the cards, checks it against the card, writes the turn above and settles the card in one step. It therefore waits offline, uploads files, is retried and is acknowledged exactly as any message is. An answer to a card that is no longer open, and not the one the message settled, is refused as a message is refused, so the user's words stay in their hands. Dismissing, ticking an item and `Got it` with nothing typed send no message and are requests of their own, and so is an answer from a client older than protocol 29; all of them reach the one settling on the host. Only a person's message answers a card: the server refuses `answers` from an app, an overheard screen and a host below protocol 29, and the host refuses it from a job, a hook, another chat or an agent, and checks the picks, the draft, the card's kind and the length of the note itself. A message that answers a card never answers a question the turn is parked on. The host is the one place that knows what became of it, so delivering it twice is safe: the card records the message that settled it and the turn written for it, and when that message comes again, from the server's queue or after a host restart, the host delivers that stored turn under the same id, which the chat acknowledges without running it again when it already holds it. A note on a to-do card leaves the card open and stores nothing; it is made into its turn from the message each time. The host settles the card, and tells surfaces, before it writes the turn, and until it has the card stays out of every surface's dock: a held answer is shown from the surface's echo or the server's `chat.queued`, which name the card.

The user may also answer by typing in the chat with the card folded. Every message from the user that reaches the agent while cards are open (not one from another agent, a job or Patch, which cannot answer them) carries a reminder listing them, each with its id, title and any items left, and telling the agent to withdraw first those the message answers. The agent decides: a message about something else, or only a question back, leaves them up.

An answer's turn is drawn as a decision record rather than a chat bubble (`14-design-web.md` § Decision cards); surfaces recognise it by its `[Decision]` or `[Answer]` opening line and its `Answer:` or `Reply:` line, reading the user's part from the last such line. Turns in the older layout, with an edited draft after the answer, are read too. A message the user types in the same shape is drawn the same way; nothing else marks the turn. A card settled without a turn leaves a notice line the agent never sees: `Acknowledged: <title>`, `Dismissed: <title>` or `Withdrawn: <title>`. `patch_decisions` is how the agent learns about cards that sent nothing.

While a chat has open cards it needs the user, exactly as a declared `question` does (`04-chats-and-folders.md` § Chat model): it leaves Archived, shows through Hidden, counts as waiting on you, and its badge is the permission badge. Each call pushes once, at the alert rung: `<chat>: <first title>`, plus `and N more`. The push, and the Inbox entry beside it, carry the card's id (`cardId`; for a to-do, the card its item is on), and a tap or Open chat opens the chat with that card open (`patch://chats/<id>?card=<card id>`). Snoozed chats get it as for `patch_ask_human`, with `snoozed: true` in the result.

The tool's description steers agents: a decision card for anything the user will not answer within the minute, `AskUserQuestion` only for a quick question while the user is plainly present, and never a decision asked in prose. One decision per card, a title that is the question itself, context only as long as it takes to decide, the draft itself rather than a description of it, and refs for PRs, files and Pads so the context stays readable.

## `patch_report` — a report the user reads on its own

The third and only agent-elected way into the sidebar (`04-chats-and-folders.md` § Chat model), and the way an agent hands the user a finished piece of work to read without the working that led to it: the morning email digest, the overnight bug hunt, the week's listings.

```typescript
patch_report({
  title: string, // ≤120 chars, one line: the finding itself
  body: string, // ≤8000 chars of markdown: the report, written to be read with nothing else on screen
});
// → { id }
```

A permission is a request the platform is holding and a question is the chat being stuck; a report is a judgement. Of twenty jobs that ran overnight, it is one of the one or two worth a person's morning. One call does four things:

- Keeps the report. The host relays it to the server (`POST /api/reports/agent`, the chat named by the host, never by the model), which stores it (`01-server.md` § Reports) and answers its id. A server that cannot store it fails the call and nothing else happens.
- Declares the chat's status `report` with `title` as its summary (`04-chats-and-folders.md` § Chat model): it takes the chat out of Archived and shows it through Hidden and Snooze while the report stands.
- Sends a normal push, `"<chat>: <title>"`, routed like any message and held back while the user is active at a computer. It carries `kind: 'report'` and `reportId`: a tap on a phone opens that report (`15-design-mobile.md` § Reports); a computer opens the chat. The agent never needs a separate `patch_notify`.
- Shows in the transcript as the report itself (`14-design-web.md` § Reports), so the chat's working stays above it and the report reads apart from it.

The report then stands on the chat's card in the Inbox (`14-design-web.md` § Inbox) until the user is done with it (§ Done below).

Because the agent elects it, the bar belongs in each job's own prompt: a run that did what it always does and found nothing unusual says nothing and stays hidden. `title` is the finding itself ("the backup has been failing silently since Tuesday"), not a description of the run ("backup check complete"); `body` is what the user needs and nothing about how the agent got there. Use `patch_notify` instead only to interrupt without a report, or at a higher importance when it is urgent now. A question goes in `patch_decide`, never in a report.

It replaces `patch_surface`, which put one line on the chat's row and pushed it; that tool is gone, and a call to it is an unknown tool.

Done. A report is open until the user is done with it, then done for good; nothing reopens it. Done is one fact on the server, so every surface agrees: handling the chat's Inbox card (a reply that reached the agent, or Mark read) marks every open report of that chat done, and Done on the phone's report screen marks that one (`POST /api/reports/:id/done`, `POST /api/reports/done {chatId}`). Opening the chat clears the row's `report` status as before but leaves the report open in the Inbox: reading the transcript is not reading the report.

## `patch_call` — the phone-call escalation tool

`patch_notify` is one-way speech / text. When an agent wants to engage the user in a sustained voice conversation — Manager ringing you on a walk, an urgent build-failure escalation, a chat saying "I need a decision before I keep going" — it calls `patch_call` instead. See `06-threads-manager-speakers.md` § Cross-chat toolset for the full signature.

Every chat's agent has `patch_call` and decides for itself when to use it. It rings every linked device at once — the phone as a native incoming call (`15-design-mobile.md` § Incoming call), desktop and web with a window-raise and banner (`14-design-web.md` § Incoming call) — and the first to accept wins; the others stop ringing. On accept, a voice agent call opens on the calling chat — not Manager, the chat that called (`07-voice-app.md` § Agent-initiated voice). So a project chat can ring you and you end up in voice with that project chat's agent. Settings → Voice calls → Agents calling you turns calls off for the account (the tool then says so and nothing rings) and can have a device answer on its own in hands-free.

The reason is required: an agent that gives none is refused and nothing rings. The ring shows it and the call opens with it.

The agent cancels its own ring with `patch_end_call`, on whichever host the chat is. Every device stops ringing (`endReason: 'ended_by_agent'`), no missed-call push is sent and the chat is told nothing extra.

Declining on any device ends the ring on every device (the surface sends `call.command` `end` for the ringing call; the host ends it with `endReason: 'declined'`). If nobody answers in 30 s — about as long as a phone rings — or every surface is offline, the host ends it as `unanswered` and the server sends a `push` notification carrying the original `reason` text, the user's prompt to open the chat manually. It is silent (no sound, no heads-up): the ring was the alert, and a missed call is a record, not a second alarm. A declined call sends no push: the user has just said no.

Either way the calling chat is told, as a turn of its own that starts `[call]`, so an agent that rang does not wait on an answer that is not coming: `[call] The user declined your call.` or `[call] Nobody answered your call.`, each followed by the reason it rang with. The turn is the machine's (`origin: 'machine'`), like a self-wake, so it does not ring the doorbell when it ends. A call that was answered tells the chat nothing extra: the call itself is in the chat.

A phone that rings an agent's call natively says so when it registers its push token (`ringsNatively: true` on `POST /api/auth/push/register`), and the server sends it the call's push as data only, carrying the title and reason the visible push would show: Android draws a push that has a notification itself, so only a data-only push reaches the phone's own receiver while the app is closed. The push only wakes the phone, which rings once the server confirms the call (`15-design-mobile.md` § Incoming call); it carries the title and reason for phone apps from before that. A call to be answered on its own goes the same way: the phone learns that from the host's record, not from the push. A phone that predates this keeps the visible push.

When a ring ends for any reason (answered, declined, unanswered), the server sends every phone a silent data push `{ kind: 'call_ended', callId }` so a phone that missed the end over its own connection stops ringing. The push is not taken at its word: a phone still ringing connects afresh and stops when the server no longer has the call ringing. One that is not ringing does nothing.

### Offering a feature that is off

Some of what an agent can do is behind an account switch the user may never have found. When the agent reaches for one that is off, the tool says so and that it may offer to turn it on, and `patch_offer_feature({ feature, reason })` does that: it posts a decision card (§ `patch_decide`) of kind `yesno` titled for the feature, with the agent's reason as its context, the labels `Turn on` / `Not now`, and `offer: <feature>` on the card. Turn on switches the feature on for the account: the surface the person pressed it on writes the account setting with its own credential, then answers the card, and a write that fails leaves the card open and says why. Either answer reaches the agent as any decision does. The agent and its host cannot switch it on themselves; an agent that writes the setting is asking to change a setting (`10-auth.md` § Agent access).

| Feature      | Setting         | Card title             | Off says                                          |
| ------------ | --------------- | ---------------------- | ------------------------------------------------- |
| `agentCalls` | `agentsCanCall` | `Let agents call you?` | `patch_call` returns `rang: false` with the offer |

On the phone, Turn on for `agentCalls` first asks for full-screen ringing where it is missing (`15-design-mobile.md` § Ringing full screen) and answers only once it is granted; Not now in that ask leaves the card open.

A call demands attention in a way a notification doesn't, so agents reach for it sparingly. CLAUDE.md guidance for Manager and other proactive chats specifies when calling is appropriate ("only ring if I haven't replied for an hour and the question blocks progress").

## Reaching the user

How Patch is allowed to reach the user when no voice session is open is one account-wide setting with two values, set from the Notify switch in the Manager view's header on the web (`14-design-web.md` § Manager view) and the phone's Voice tab (`15-design-mobile.md` § Voice tab (Manager)) and left alone for hours at a time:

| Reach         | What it does                                                             | Good for                                          |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------------------- |
| `notify`      | outbound only — notifications, and a ring the user can accept            | a walk: nothing to check, music playing           |
| `auto-notify` | the same, plus Patch may speak an interrupt aloud without being accepted | driving, or hands in plaster: it reads itself out |

Under `notify` an agent has four rungs and picks the lowest one that fits:

| Rung       | How                                      | What it takes                                               |
| ---------- | ---------------------------------------- | ----------------------------------------------------------- |
| aside      | `patch_notify` at `importance: 'silent'` | nothing now — it is there when the user next looks          |
| alert      | `patch_notify` at `importance: 'normal'` | a notification, wherever the user is                        |
| high alert | `patch_notify` at `importance: 'urgent'` | a notification on every device, with a more urgent sound    |
| ring       | `patch_call`                             | the user's attention now — it rings, and they accept or not |

Normal and silent notifications go to every computer (the desktop app and each allowed browser tab), and also to the phone when the user is away from their computer (§ Presence heuristic). Presence decides only whether the phone is sent one. Urgent notifications, call rings and `patch_ask_human` go to every device, always, and no device drops an urgent one or a ring.

Each device decides for itself whether the user is in the chat, and drops a normal or silent notification only then. A computer drops it when its window is visible and focused, the chat is in the pane the user is working in (not merely visible in another pane), and there has been input on that computer within the last minute. A locked or sleeping computer, a hidden or minimised window, a chat in another pane and a computer left idle all show it. The phone drops it when the app is in the foreground with that chat on screen. Every device also applies its own level (Settings → Notifications).

An aside is the same routing with no sound: on the phone its own quiet channel, with no vibration and no heads-up; on the desktop a soundless pop-up. It asks for nothing now, so its value is being there the next time the user looks. It is the rung for a watcher's daily line, an evening summary, anything worth knowing and not worth interrupting for.

**When the urgent sound plays.** It is the loudest thing Patch does, so it is kept for what cannot wait: a live ring, a timer or alarm going off, or something blocking on the user right now (a sign-in request, a call just refused for credits, an agent stuck on a question). A missed call, a finished job, a problem that has lasted a while (a credential that stays refused, a provider limit read from a plan) and anything that can wait an hour is `normal` or `silent`. A notice the platform raises about a standing condition is told once, not on every host restart: the host keeps what it has already told (`mcp-rejections.json`, a fingerprint of the refused credential, never the credential) and tells again only when the credential changes. The `patch_notify` description tells agents to choose `normal` when unsure.

The rung is the agent's call. Patch carries out what each one means and does not second-guess the choice, demote a rung it thinks is over-stated, or ration how many an agent sends — the platform gives arms and legs, it does not decide what matters.

Under `auto-notify` the first two rungs are unchanged; the third does not ring. A `patch_call` is spoken aloud on one surface, the one the user is at, instead: the computer with the most recent input while someone is at one (§ Presence heuristic), otherwise the phone, and when neither qualifies a notification that opens the chat. The choice and what it rested on are logged. Only that surface is sent the message, in the short no-microphone session of `07-voice-app.md` § Speaking with no session open. Nothing is accepted and nothing is answered — the user hears it and carries on, and opens a session if they want to reply. This is the mode for a phone in a pocket with a podcast on: each interrupt pauses it, is read out, and hands it back.

When a sustained voice session IS open, both settings are moot — a `patch_call` speaks into that session (`07-voice-app.md` § Which surface it reaches), because ringing a user who is demonstrably already connected is the wrong doorbell.

An answer a voice call was owed that lands after the call has ended follows the same setting (`07-voice-app.md` § Answers after hang-up): said on the voice device the call was on, else spoken aloud on the surface the user is at under `auto-notify`, or a notification that opens the chat under `notify`. The host sends it as `voice.result`, and the server applies the rules above, snoozed chats included.

Silencing Patch altogether is the operating system's job, not a fourth value here: Do Not Disturb already does it, for every app at once.

## Direct replies vs `patch_notify`

`patch_notify` is for asynchronous outreach — the agent decides to push something to the user that isn't a direct reply (bus reminder fired 20 min later, build failed, scheduled job result).

It is not the mechanism for replying to a turn the user just sent. Direct replies route automatically back to the source channel (per `06-threads-manager-speakers.md` § Reply routing):

| User turn arrived via                            | Direct reply auto-routes to            |
| ------------------------------------------------ | -------------------------------------- |
| Speakers (physical voice device with `deviceId`) | TTS on the originating device          |
| Web/mobile composer in any chat                  | The same surface (text in the thread)  |
| Manager voice queue                              | Voice on the surface holding the focus |

Use `patch_notify` only when the message is unsolicited or destined for a different channel from the one it came in on.

## Notification actions

A `push` or `desktop` notification carries inline actions so it can be acted on without opening the app, on top of the tap-through that already opens the chat (or a `deepLink`). What actions it carries follows from what kind of notification it is:

| Notification                                                  | Actions                                                                                                                                                                                 |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Any chat notification (turn finished, failed, `patch_notify`) | Reply — a text field whose typed text sends as the user's own message into that chat (queued if the chat is already running).                                                           |
| Pending permission that the notification says whole           | Allow once / Deny. Allow once requires the device to be unlocked, because approving can run a command; Deny and Reply both work from the lock screen.                                   |
| Any other pending permission                                  | None: the tap opens its card, which has all of it (§ Waiting on you).                                                                                                                   |
| Pending Patch request (`10-auth.md` § Asking a person)        | None: its card says what would run, which a line cannot.                                                                                                                                |
| Pending question (`AskUserQuestion`)                          | Its options as buttons, when there are 3 or fewer and it's a single question with a single-select answer. Otherwise, Reply — the typed text becomes the answer.                         |
| `patch_notify` with `quickReplies`                            | Each of up to 2 short strings renders as its own button alongside Reply; tapping one sends that exact text as the user's reply (`06-threads-manager-speakers.md` § Cross-chat toolset). |

Buttons that answer with a fixed text (quick replies, a question's options) open the app as they send, because Android only hands the tap to the app's code while that code is running — with the app killed, a button that did not open it would do nothing. Reply and Deny send without opening it.

Button text that is itself dynamic (quick replies, a question's options) is only known once the push arrives, and the OS draws the push before the app can set it. So when the app receives such a push it rebuilds the category and replaces the notification with a local copy drawn against the right buttons. With the app's code not running at all (killed) there is no one to do this, and that notification shows without them; tapping it still opens the chat.\n\nTapping the notification's body (rather than one of these actions) still opens the source chat, or follows a `deepLink`, exactly as without actions.

A reply/action that can't be delivered (offline, not authenticated) keeps the notification up, reading "Not sent — tap to retry", and keeps whatever was typed — tapping it again retries the same thing. Nothing an action tries to send is ever silently dropped. A delivered reply/action updates the notification to read "Sent".

Every action answers the SAME request the full app would: a Reply's text is an ordinary chat turn; an Approve/Deny or an option answers the pending permission/question by its `requestId`; a quick reply sends its text as a chat turn.

A push is not proof of what it says: anyone who has the phone's push token can send it one. So an Approve or an option goes with the words of the notification it was pressed on (`notice`), and the server takes it only when those are the words it would itself use of that request now, on a request it would offer that button for. Otherwise it answers nothing, and the notification reads "Open the chat to answer this"; a tap opens the chat. A chat renamed since the push is refused the same way. Deny is always taken.

## Channel semantics

### `push`

Routed via Expo's push API to the user's registered Android phone. The server holds no push credential of its own — it posts the message and the phone's registered Expo push token to Expo, which delivers it on to the device. Goes straight to the OS — no thread record needed; there's no agent that processes the user's tap. Tapping the push opens the source chat in the patch app, unless the call carried a `deepLink` the notification's own text names (`15-design-mobile.md` § Push notifications), in which case the tap opens that URI instead — standard Android intent resolution (the installed app if its scheme/link is registered, otherwise whatever the OS falls back to), not something the host or server picks between. A link that is not `patch://` is shown in full and opens only after a yes, because the sender writes both the link and the words that name it. `deepLink` only changes what a _push tap_ does; the chat itself still opens normally from the sidebar or by tapping the `patch_notify` row in its transcript.

Drop rule: the phone drops a normal or silent push for the chat it is showing — the app in the foreground with that chat on screen (`chat.focus_change`; it clears when the app is backgrounded). The push carries `priority` in its data so the phone can apply this; an urgent push, and a `patch_call` ring, always show. The server does not hold a push back because the phone is open: a normal or silent push is sent only when the user is not at a computer, and an urgent one always is.

Every push is sent at FCM **high priority**, whatever the rung. Normal priority is deferred while an idle Android phone is in Doze, and a phone idle in a pocket is the very case push exists for; the rung is carried by the channel, not by message priority.

Each rung is **interpreted per surface** — it is a statement about how much this matters, not an instruction about a mechanism, and every surface honours it in its own terms. On Android that means a notification channel, because a channel is the only thing there that controls sound and vibration (message priority merely decides how promptly the device wakes): a silent push carries the LOW-importance `patch_quiet` channel with sound and vibration off, a normal one the `patch_messages_v2` channel, an urgent one `patch_urgent_v2`, a question `patch_question_v2` and a ringing timer `patch_timer`, each playing its bundled sound (§ Notification sounds). On the desktop the rungs are a toast with no sound, or a toast with that rung's sound. The rung crosses surfaces; the mechanism never leaves the surface that needs it, and no agent ever names one.

### Notification sounds

Patch has its own sound for each kind of notification that makes one, and every surface plays the same one: there are no system sounds, which differ from device to device. Each is soft — bells and marimba notes with rounded edges, nothing square or buzzing — and no notification sound is louder than half of full scale (the agent-calling ring is a call sound, rendered for the call-sound volume setting). They were chosen by ear from `design/notification-sounds/`.

| Sound    | When                                                               | What it is                                                     |
| -------- | ------------------------------------------------------------------ | -------------------------------------------------------------- |
| normal   | a `normal` notification                                            | one short, high bell                                           |
| urgent   | an `urgent` notification (§ When the urgent sound plays)           | a rising three-note marimba, twice                             |
| question | a chat blocked on `patch_ask_human`, unless it is urgent or silent | two rising bells, like a voice asking                          |
| timer    | a timer or alarm going off (`16-…` § Timers and alarms)            | a kitchen-timer bell, ringing until stopped                    |
| ring     | an agent's call (§ `patch_call`)                                   | the agent-calling call sound (`07-voice-app.md` § Call sounds) |

A `silent` notification makes no sound anywhere. The sounds are drawn once, in WebAudio (`packages/web/src/lib/notificationSoundSynth.ts`), and rendered to WAV files for the surfaces that play files (`packages/web/scripts/render-call-sounds.mjs`). The timer's file is six rings, about ten seconds.

- **Android** — each sound is a raw resource (`res/raw/patch_<name>.wav`) played by its notification channel. Android fixes a channel's sound when the channel is made, so a new sound takes a new channel id and the app deletes the channel it replaces. A phone on an APK older than a channel shows that push on Android's fallback channel: the default sound, and none of the channel's heads-up.
- **A ringing timer on Android** — a phone that rings timers natively (it says so when it registers its push token, `ringsTimers`) is sent data only. Whoever holds the phone’s push token can send one, so the push rings nothing: it wakes Patch, closed or not, which connects and reads the server’s own list of timers. A timer ringing there gets an insistent notification on `patch_timer`, in the words the server’s timer gives it, so the timer sound repeats until the notification goes: swiped away, tapped, or taken down when the timer stops ringing anywhere, which a data-only `timer_ended` push wakes Patch to look for. A phone that cannot reach the server within 30 s changes nothing and logs it. An app from before 0.3.35 rings and stops from the pushes themselves, so they still carry the words. An older phone is sent an ordinary notification on `patch_timer`, which rings once (`16-voice-device.md` § Timers and alarms).
- **Desktop app** — every toast is shown silent and the shell's main process plays the sound file beside it (`afplay` on macOS, `paplay` on Linux), so it is heard even when Notification Centre mutes the toast. A sound that cannot play is logged as `notification:sound-error`, never replaced by another.
- **Browser tab** — a web Notification cannot choose its sound, so it is raised silent and the page plays the sound itself.

A push from an **archived** chat un-archives it, one-way, exactly as blocking on a permission does (`04-chats-and-folders.md` § Chat model). The tap target of a push is its source chat, so a notification from a chat that stays archived points somewhere the user has no reason to look.

### `desktop`

Routed to the desktop notifier process. Direct OS toast — no thread record. Every notification reaches every computer, whether or not the user is at it, and the computer drops a normal or silent one only when the user is in that chat on it (§ Reaching the user).

A browser tab is a computer surface too: it receives the same frame and raises a web Notification, once the user has allowed them in Settings → Notifications. A tab that has not been allowed reports that in an error rather than dropping the notification silently.

Clicking the toast brings the Patch window forward and opens the source chat in it, the same tap target a push has. The window is raised by the desktop shell and the chat is opened by the app running inside it, so both halves have to act on one click.

### `speakers`

Voice devices connect to the server (`16-voice-device.md` § Connection model), so the server delivers a speakers notify. It picks the device and opens a session on it for the calling chat; the chat's host speaks the message on that session. Muted devices are skipped. Resolution order:

1. Explicit `deviceId` in the call, matched against a device's id or name (e.g. `kitchen`) → speak there.
2. Otherwise the device the user spoke to most recently.
3. If none has been used since it connected, every connected device.
4. No device reachable → the server routes it as a `push` notify instead. Voicemail.

After speaking, the device stays open for the follow-up window like any reply, so the user can answer without the wake word.

The Speakers thread's agent is not in the delivery loop. The agent only gets involved when the user replies — see Broadcast context.

Failures (Expo push rejected, a speakers voicemail whose push the provider then refused) are logged to `/data/undelivered.jsonl` and surfaced via `patch doctor`. Every channel either delivers on the server or comes back to it as a further notify, so that log has a single writer.

## Broadcast context

This is the mechanism that lets the Speakers thread make sense of a user reply ("snooze for 10 min" only means anything if the agent knows what was just announced).

### The broadcast log

For the thread that mediates a channel (Speakers), the server keeps an append-only broadcast log outside the agent session JSONL:

```
/data/broadcasts/speakers.jsonl
```

Each entry: `{ ts, sourceChatName, message }`. The server appends one as it routes a notify on that channel, whichever host goes on to deliver it. Never read by the agent directly.

The log lives on the server because delivery is spread across hosts while the thread that reads it is on one: the bot post happens on the server, a speakers announcement on the server those devices connect to, and the thread runs on the Manager host (`06-threads-manager-speakers.md` § Where special threads run). The server is on the path of every notify (`03-wire-protocol.md` § Notifications), so it is the one host that can record them all, and an announcement made while the Manager host is offline is still context when that host returns.

A record is written as the notify is routed rather than on a host's confirmation that it spoke or posted: an announcement that fell through to voicemail reached the user too, and a reply to it needs the same context.

### On user reply

When the user sends a real reply into the Speakers thread (transcribed voice utterance), the Manager host asks the server for that thread's pending broadcasts (`GET /api/broadcasts/:thread`, authed with its `daemonKey`) and sends them ahead of the reply as a note labelled `Broadcasts` (`04-chats-and-folders.md` § Notes to the agent): an ordinary message in the thread's record, shown as a quiet row the user can open.

```
Recent broadcasts delivered on this thread (newest last):
- 5 min ago: "washing done" (from chat: washing-watcher)
- 1 min ago: "bus arriving in 8 min" (from chat: bus-watch)
```

The agent interprets the user's reply against the broadcast list, and asks for clarification if it's still ambiguous. Timestamps are relative (`5 min ago`) so the agent can judge whether a broadcast is still relevant — a reply 2h later may be unrelated. Like every message, the note stays in the thread's record and the provider session, where its timestamps make it clearly stale later.

### Flush

After the agent commits a response to the user's reply, the host clears what it consumed (`DELETE /api/broadcasts/:thread?through=<ts>`, naming the newest entry it was given). Next reply only sees broadcasts that arrived since.

If the turn fails (network drop, provider error), no flush is sent — the broadcasts are still pending and go with the next attempt.

### Mid-turn arrivals

A broadcast that fires while the agent is processing a user reply lands in the log but is deferred to the next turn. The agent's current turn doesn't see it, and the `through` cutoff on the flush leaves it pending. Reading happens once at turn-start.

### Cap

Broadcast text sent with a turn is capped at 10k chars; the server returns the newest entries that fit, and the flush that follows clears the older ones along with them.

## Chat completion

When a chat's turn settles — its status goes from running to idle — the server notifies the user without any agent asking it to. This, § A turn that failed, § Waiting on you and § Batch check-in are the four notifications Patch raises on its own; everything else on this page starts with a `patch_notify` call.

- It is one normal notification, routed as any other (§ Reaching the user): a toast on every computer, and a push too when the user is away from their computer. A device where the user is in this exact chat drops it; a window that is not focused or is hidden, or has the chat in a pane the user is not working in, is not showing it.
- Archived and deleted chats are skipped (and the reason logged), snoozed ones are silent unless they need you (§ Snoozed chats), as are the special threads — Manager and Speakers each already reach the user through their own channel, and a Manager turn answering finished chats is caused by other chats finishing rather than being news of its own.
- A turn the user heard in a call is skipped (§ Said in a call).
- A chat a job created is skipped when that job's action sets `notifyOnComplete: false` (`08-triggers-and-jobs.md` § Action). Absent — the default — the job's chats notify like any other.
- A chat that is a member of the currently-running batch (`14-design-web.md` § Batch mode) is skipped — only while the account's `Batch view` switch is on, and never a hidden or snoozed chat, which is not a member — and so is § A turn that failed below for the same chat — that is the suppression the feature is for. It applies for as long as the batch is running, check-in included: the one check-in notification already said what there was to say, and a member finishing afterwards must not go back to pinging one at a time. § Waiting on you is unaffected — a permission ask is not a finish, and stays live.

It goes out at normal priority, so overnight silence is Do Not Disturb's job as it is for every other notification here.

### Said in a call

A turn the user has already heard in a call does not also notify: the call said it, so a toast or a push for it says the same thing twice. This holds for § A turn that failed too.

A turn counts as heard when, as it ends, the chat's host

- pushes its reply into a voice agent call on the chat (`07-voice-app.md` § The voice agent and the chat's agent), or its answer or failure into the call whose hand-off it settles, and the call takes it to say; or
- has a direct call open on the chat (`07-voice-app.md` § Direct calls), which reads the reply as it streams — open meaning its record is connecting, live or lost (a lost line still reads; a restarted host keeps the record), not paused. A failed turn's error is not read, so it still rings.

It does not count when the call has nothing to say it with: a dictation session, a Manager call (its agent's results stay in the chat), a speaker the call may not let hear the chat, or a turn on a chat no call is on. Those turns ring as ever.

Only the host knows what its calls said, so it decides, and says so on the settling `chat.state` as `turnSpokenInCall` (`03-wire-protocol.md`); the server skips that turn and logs why. It describes one turn, like `turnSummary`, and is read off the settling frame for the same reason. A host too old to send it is read as not, so its chats ring as before.

A reply held back for the call is still never left only in the chat. A push waits for a quiet moment, so the call can end before it is said; it then reaches the user as an answer after hang-up does (`07-voice-app.md` § Answers after hang-up).

### What the message says

The message is `<name> finished`, and where possible `<name> finished: <what it did>`.

The name is the chat's own — its title, or a snippet of its first message when it has never been titled.

The trailing half is the best account of **this turn** available on the frame that settled it, in order:

| Source                              | What it is                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `turnSummary` on the settling frame | The agent's own closing words — the last thing it said before the turn settled, flattened to one line and cut to notification length. |
| The chat's current status summary   | A model's after-the-fact reading of the settled thread (`04-chats-and-folders.md` § Chat model).                                      |
| nothing                             | `<name> finished` alone.                                                                                                              |

The agent's own words come first because nothing else here was written by the thing that did the work. The status summary is second because it is second-hand and, more practically, because it is generated by a separate call that lands on a LATER `chat.state` than the settling one — so at the moment the doorbell rings it is usually the previous turn's line, or nothing at all.

The chat's first-message preview is not in that list at any level. It says what was asked for once, not what just happened. It still resolves the name, where being a durable label for the chat is exactly the job.

`turnSummary` is read off the settling frame and not off the server's stored state of the chat, for the same reason `turnOrigin` and `stoppedBy` are: the stored state is the fold of every frame so far and still holds the last turn's summary until this turn's arrives, while the frame is the one thing that speaks for the turn that just ended. The host clears it as the next turn goes running (`03-wire-protocol.md`), so a settling frame never quotes the turn before it.

It is optional on the wire, and its absence changes nothing: a host too old to send it leaves the message reading exactly as it did before the field existed. `null` is read the same way, and means the turn genuinely ended with nothing said — it finished on a tool call — in which case no line is invented to cover it.

### Whose turn it was

A chat finishing is only news if the user is the one waiting on it. Every turn therefore carries an origin — `user` or `host` — and only a `user` turn rings the doorbell.

A turn is `host` when the host started it for the chat rather than a person did:

| Host-started turn                             | Why it is silent                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A self-wake firing (`02-host.md` § Self-wake) | This is the loop that checks something every few minutes. It is the whole reason the rule exists.                |
| Another agent's `patch_send_to` landing       | The destination of a `send_to` is an agent, not a human (§ `notify` vs `send_to`). Nobody is waiting on the tap. |

Everything else is `user`: a composer turn from any surface, a voice turn, a fork or a side thread. Origin is a property of the turn, not of the chat — a watcher chat that loops silently all day still notifies the moment the user types into it themselves.

A retry inherits the origin of the turn it retries, and survives a host restart carrying it, so a user turn that went through transient-error retries or a limit pause still notifies exactly once when it finally settles — and a self-wake that did the same still says nothing.

A chat draining a queue settles once, when the queue is empty (`04-chats-and-folders.md` § Message queueing), and that settle carries `user` if the user sent anything into the drain — a self-wake or a `send_to` that queued in behind their message and ran last does not swallow the notification they were waiting for.

The origin rides on `chat.state` as `turnOrigin` (`03-wire-protocol.md`). It is optional on the wire, and a host too old to send it is read as `user` — the value that preserves the behaviour that host already had.

The rule deliberately does not judge whether a turn's _content_ was interesting. An automated run with something worth saying says it with `patch_notify`, which none of this affects.

### A turn the user stopped

Stopping a chat (`04-chats-and-folders.md` § Stopping) is silent. The turn did not finish, the user is the one who ended it, and they already know where it got to. Finished chats (`06-threads-manager-speakers.md` § Finished chats) leaves it out for the same reason.

The fact rides on `chat.state` as `stoppedBy` (`03-wire-protocol.md`), stamped when the stop aborts the turn and cleared as the next turn goes running. It cannot be inferred from `chat.stopped` instead: the two are emitted independently and their order differs by case — a bare stop settles idle before the stop is announced, while a stop with turns queued behind it announces the stop first and the next idle belongs to the promoted turn, which really did complete and must notify. Optional on the wire, and absent reads as not stopped — the value that preserves the behaviour a host too old to send it already had.

Only the stopped turn is silenced. A chat that is stopped and then given a fresh turn notifies when that turn settles, as does the promoted turn a stop exists to start.

### A chat that is not done yet

A turn settling is not always the chat finishing. The chat can settle `idle` while a backgrounded command or sub-agent is still running (`backgroundTasks` on `chat.state`, `02-host.md` § Background task completions), or while its goal is not yet met (`04-chats-and-folders.md` § Goals). Ringing then says "finished" for a chat that is still working.

So when a `user` turn settles and either holds, the notification is owed rather than sent. It goes out on the next idle frame at which neither holds — whether that frame ends a machine turn (the one that reports a background completion, or a goal continuation) or is the goal being met with no turn at all. A machine turn on its own still never starts a debt, a stop clears one, and a failure clears one. Absent `backgroundTasks` counts as none: it is not a measurement, so it holds nothing back.

A message the user has just sent makes the chat owe a notification once its turn is seen running. Until then an idle frame belongs to the turn before it, which has already been announced, and rings nothing.

## A turn that failed

A turn that errors out is the same news as one that finishes — the thing the user was waiting on is not coming — so it rings the same doorbell. It fires on the edge into `failed` (`12-error-and-offline.md` § Chat status; from `running`, or a pre-flight failure such as a missing folder), reads `<name> failed: <error>`, and is delivered exactly as § Chat completion is, to the same audience: a `user` turn, not stopped, on a chat that is not archived, deleted, snoozed (§ Snoozed chats), hidden, a special thread, or a job's with `notifyOnComplete: false`. The error is the failure's reason, flattened to one line and cut to 200 characters.

Host offline, host restarting, paused until a reset and waiting for sign-in are not failures and never ring here; out of credit and a broken account are failures and do.

## Waiting on you

A turn that stops rather than finishes is the other thing the server notifies on unasked. When a chat's status goes from running to waiting for the user — a permission decision, or a question asked with `AskUserQuestion` (`02-host.md` § Permission mode) — the turn is parked until a person answers it, and never reaches idle, so § Chat completion never covers it.

Delivery is identical to chat completion: one normal notification, routed as any other (§ Reaching the user).

Each ask notifies once: when it opens, and never again for as long as it stays open, however long it waits and whatever turns the chat runs meanwhile. A new ask in the same chat notifies for itself. What the user has been told of is saved, so a server restart does not repeat it. A chat that comes out of a snooze is told afresh. Deleted chats are skipped, and snoozed ones (§ Snoozed chats), as are the special threads. Archived is not a case that arises: a chat blocking on the user leaves Archived as it does so (`04-chats-and-folders.md` § Chat model).

Origin is deliberately not consulted here. A machine turn is silent when it finishes because nobody was waiting on it; a machine turn that stops to ask is the opposite — it is the run nobody is watching, and it stays stopped until a human answers. This is the same judgement that unarchives such a chat.

The message names the chat and what is being asked: the question text itself for `AskUserQuestion`, otherwise what the tool was given, as the request's card says it (`requestView`): the tool, then each value, with an argument's own name in quotes and the agent's own words after `Agent says`. The server writes it, so every phone and computer shows the same.

A request can be approved from a notification only when the notification holds all of it. One that is too long, changes a file, spans lines, has a hidden character, or would be altered as markdown is taken out of a notification says how it starts, ends in `…` and has no buttons. A chat's name is cut to 40 characters, so it cannot push the request out of view.

`GET /api/chats/asks` → `{ asks: [{ chatId, line, notice, actions? }] }` is what each waiting chat asks first, for a surface that shows it outside the chat (`15-design-mobile.md` § Home-screen widgets). `line` is the ask alone; `notice` is the words an answer goes back with; `actions` is there only when a notification would carry them.

## Snoozed chats

A snoozed chat (`04-chats-and-folders.md` § Snooze) produces no notification of any kind on any channel — push/FCM, desktop, the in-app toast and the bell — for completion, `patch_report`, `patch_notify`, `patch_ask_human`, `patch_call`, permissions, questions and errors. The rule is applied once, where every notification is routed (the server's notification router, the bell's log and the call orchestrator), by looking the chat up at the moment the notification would be sent. A dropped notification is logged, is not queued and is not replayed when the snooze ends; the Back state replaces it (`04-chats-and-folders.md` § Back). A permission prompt that expires still expires, and finished chats (`06-threads-manager-speakers.md` § Finished chats) skips snoozed chats.

A chat a connected app started (`01-server.md` § App items) is silent in the same way, for as long as the app's item is tied to it.

## Batch check-in

A running batch's check-in (`14-design-web.md` § Batch mode) fires exactly one notification, `Batch ready: N done, M still running`, on the time elapsing or (for `When all done`) every member finishing — whichever comes first. Delivery is the same as § Chat completion, and it opens the batch view rather than a chat. Pressing `Check in now` reaches the same checked-in state without firing it — the user is already looking at the view. `End batch` ends the batch with no notification at all.

## Account sign-in expired

When a host pauses an AI account because its sign-in expired, the server notifies once (`kind: 'sign-in'`, normal, routed as any other). It has no chat: a tap opens Settings → Providers on desktop and the Settings tab on the phone, never a chat lookup.

## Presence heuristic

Implemented in the server (see `01-server.md`). The question is whether the user is at a computer, and only evidence from that computer answers it: a Patch window can be open on a desk nobody is sitting at.

- Web and desktop surfaces send `surface.input { idleMs, scope, away? }` every 15s, whether or not their window is visible, and at once whenever `away` changes. `idleMs` is the time since the last input; `away` is `'locked'` or `'asleep'` when the surface knows nobody is at the host.
- The desktop app reports the whole host (`scope: 'system'`): input in any app counts, and it reports `away: 'locked'` while the screen is locked or the session is switched out, and `away: 'asleep'` as the host goes to sleep, including on a closed lid. On wake or unlock it reports again straight away.
- A browser tab reports the whole host too (`scope: 'system'`) once the user has granted idle detection in Settings → Notifications, which is offered only in browsers that support it and never in the desktop app. Otherwise it can see only its own page (`scope: 'page'`) and never reports `away`.
- A computer is active when it reported within the last 45s, did not report `away`, and its `idleMs` is under the away threshold. The threshold is the account setting `Send to my phone after` (`01-server.md` § Settings): 1 minute (the default), 5 minutes, or `Only when I lock`, which never lets idle time alone make a computer inactive. Page-scope evidence uses 5 minutes whenever the setting is 1 minute, because time away from one browser tab is not time away from the host.
- `isComputerActive(account)`: any web or desktop surface is active. For routing a particular notification, a computer whose own level (Settings → Notifications) would not show it does not count: being at a muted computer is no reason to keep the phone quiet. A terminal surface never reports.
- Phones use `surface.heartbeat`, sent every 10s while the app is in the foreground; it does not decide where a notification goes.
- Routing reads `isComputerActive` for the particular notification only to decide the phone: at the computer, a normal or silent notification is a toast on every computer and the phone stays quiet; away from it, the phone is sent a push with its own message and deep link as well. Urgent notifications and call rings ignore presence and go to both. A notification shown on a computer counts as seen: there is no catching up, bundling or second delivery when the user later leaves.
- The computer's own check that the user is in a chat is separate and local: the same idle signal the report is built from, against one fixed window of one minute (page-scope input counts, since input on the page is exactly the evidence wanted), and unaffected by `Send to my phone after`, which is only about when the phone takes over.
- Every routing decision is logged with the evidence it rested on (which computer, `away`, or how long idle), and Settings → Hosts & devices shows each computer's current presence: active with the time since input, away and why, or not reporting.

## Delivery failure

Expo accepting a push only means it queued it; whether FCM took it is in the receipt. After a send the server reads the receipts (after a short delay, once more for any not yet ready). A rejection, at send or in a receipt, is logged as a warning naming the surface and the reason, and appended to `/data/undelivered.jsonl`, which `patch doctor` surfaces. There is no retry queue. `push` has no server-side credential to check: Expo's push API takes none — the FCM V1 credentials that actually reach the device are a one-time upload to the EAS project, made by the app publisher, never read from this server's env.

A token Expo reports permanently dead (`DeviceNotRegistered`, `InvalidCredentials`) is removed from the registry and its surface is marked unable to receive push, with the reason and time; Settings → Hosts & devices shows that on the device. The server refuses to register that same token again (`409 push_token_dead`). The phone answers by deleting its native push token, minting a fresh one and registering it marked `fresh`, which the server accepts and which clears the mark — Expo can keep the same token string across a re-mint, so the string alone cannot tell old from new. If the fresh one is dead too, the next receipt marks it again. Android auto-backup is off so a restore cannot bring a dead Firebase token back. Revoking a device removes its token.

## Cross-refs

- Tool invocation path: `03-wire-protocol.md` (`notify` event)
- Presence mechanics: `05-surfaces.md`
- Voice surface mechanics: `07-voice-app.md`, `16-voice-device.md`
- Special threads: `06-threads-manager-speakers.md`
- `patch_send_to` semantics: `06-threads-manager-speakers.md` § Cross-chat toolset
