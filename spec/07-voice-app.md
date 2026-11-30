# Voice — App Surfaces (Phone + Web)

## Two kinds of call

Every voice interaction is a two-way exchange with a chat. A call comes in two kinds, and dictation sits beside them:

| Kind             | Who listens and speaks                                                                         | Where its speech engines run                      |
| ---------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Voice agent call | A hosted realtime voice agent, which talks with the user and passes work to the chat's agent   | The provider's cloud, relayed by the chat's host  |
| Direct call      | Nobody but the chat's agent: speech to text, a turn for the chat's agent, the reply read aloud | The device the call is made from (§ Direct calls) |
| Dictation        | Nobody: words into the composer                                                                | Per device (§ Dictation engines)                  |

Every call button starts a call the way the account's one call mode says (`callMode`: `proxy`, the voice agent, the default, or `direct`; Settings → Voice calls → Call with, and `patch settings set call-mode`). No call button chooses per call. Hands-free (§ Session modes) is a separate thing, not a third call mode: a voice agent session that only answers when addressed, started by its own control whatever the call mode; a call an agent makes (§ Agent-initiated voice) and taking a call over are voice agent calls too. A voice device (`16-voice-device.md`) follows the same call mode as every call button and has no setting of its own; it has no speech engines of its own, so its direct conversations run speech on the chat's host (§ Host speech engines).

### The voice agent

The account has one voice agent setup, used by every voice agent call: a provider, a model, a voice (when none is chosen, the provider's named default, shown as such in Settings and sent by the host: Gemini `Puck`, OpenAI `marin`; an ElevenLabs agent speaks in the voice it is configured with), how it sounds (`14-design-web.md` § Voice), and the voice instructions (§ Voice instructions). The providers:

- Gemini — a Gemini Live session is the voice agent end to end: it hears and speaks directly, with no separate speech to text or text to speech step.
- OpenAI — an OpenAI Realtime session, the same way.
- Local — a cascade the chat's host runs itself, for the lowest cost: speech to text, a text model with tool calling and text to speech, each chosen on its own in `setups.local` (`stt.engine`: any speech to text engine the host runs; `model`: a fast, cheap text model with tool calling, called with the account's key for its provider. Which models suit a spoken front desk, and what each costs, is the one table `LOCAL_MODELS` in `@patch/wire` (OpenAI, Gemini, Anthropic Claude and Groq's hosted models; current generations only, priced from each provider's published rates). What is offered is each provider's own model list, read by the host (`voiceCatalog[provider].localModels`, as for the hosted agents' models) and narrowed to that table: a model the provider no longer lists is not offered, and one it lists with no price in the table is not offered either. Settings offers the models of each provider the account holds a key for, says why a provider's models are missing when its read is loading or failed, and keeps the model already chosen listed if its key is gone or the provider dropped it. A call whose chosen model the provider no longer lists is refused, naming it, never swapped; `tts.backend` and `tts.voice`: any of the host's text to speech engines). It has no voice list of its own and does not touch the account's speech to text or speaking-voice settings. The voice activity detector hears the user start and stop (Smart Turn, when the host has it, decides whether a pause is the end); the model's reply streams into speech sentence by sentence, so the first sentence is spoken while the rest is written; the user speaking over it stops the speech at once, and the chat keeps what was heard. Tools, start context, hand-offs, pushes, call lines, live cost and provider-limit errors are the shared ones. Cost is the text model's tokens plus the speech to text billed and the speech made, priced from fixed tables; a part with no price makes the call's cost unknown, never guessed.
- ElevenLabs — ElevenLabs Agents: the host keeps one permanent agent per kind of call (chat voice, Manager), created on the first call and its id kept in `elevenlabs-agents.json` in the host's home; it is updated in place when the LLM, voice, sound, instructions or tools change, and a missing agent or failed update is an error, never a quiet new agent. Each call opens a conversation on a signed URL over a server-side WebSocket with the prompt (carrying the start context) as a conversation override, relays 16 kHz mic PCM in and 24 kHz agent audio out, and deletes nothing, so ElevenLabs keeps each conversation and its charge breakdown (logged after the call). Billed by the call minute ($0.08/min on every plan, plus the LLM's own per-minute charge from credits), recorded in the voice cost ledger by call length. Hands-free cannot stop the agent answering, so an unaddressed transcript is reported heard-but-not-sent and the agent's reply to it is dropped (its audio and words never reach the surface or the chat); unlike OpenAI it is still in the agent's context and still billed.

The model and voice lists are read from each provider's API, not built in, and Settings refreshes them on request. A stored model or voice the provider no longer lists is refused at session start, naming it, never swapped. Changing any part of the setup applies to the next session.

How it sounds is the provider's own controls and nothing more:

- ElevenLabs: speech model, tone, expressive mode, stability (Expressive ↔ Steady), similarity, speed (Slower ↔ Faster) and reply eagerness (Patient / Normal / Eager). Defaults are calm: stability 0.7, speed 0.95, reply eagerness Patient.
- OpenAI: tone and speed.
- Gemini: tone and match my tone.

Tone is raw text, kept per voice. It goes into the voice's instructions as written; on an ElevenLabs v3 speech model any `[tags]` in it are also sent as suggested audio tags.

### Voice instructions

What the voice agent is told is the user's. The account's voice instructions are a default the user edits in Settings → Voice calls, and the voice agent receives them, then who is speaking and that person's own prompt (`16-voice-device.md` § Who is speaking; on an app call, the owner profile's prompt), then the tone, then the start context (§ Keeping voice and text as one conversation), with nothing added on top. The default says what the voice agent is (the voice of this chat, not an assistant with no knowledge of the user) and gives no tone directions. Everything the voice agent needs to know about a tool is in that tool's own description.

### Provider keys and failures

The host relays every voice agent call. A surface opens the same audio WSS with the same `audio.session_start`, streams the same 16 kHz PCM16 up and plays the same 24 kHz PCM16 down whatever the provider; the host holds its own server-side connection to the provider and relays audio both ways (resampling where the provider's rate differs). No surface ever talks to a voice agent provider or holds a provider key or ephemeral token. The provider keys (Gemini, OpenAI Realtime, ElevenLabs, Groq, Anthropic and the rest) are the account's: set once in Settings → Connected services and sent to every host, which holds them in memory and reads no environment variable or key file for a provider — `02-host.md` § Provider keys. A key set or revoked there applies to the next session on every host, with no restart, and any host can run any engine the account has a key for. A missing key never stops the host — voice is one setting, and every chat on the host would go down with it, and a host that is down cannot be given the key from Settings. Instead:

- Whenever the voice setup changes, and whenever the account's keys change, the host logs an error if the chosen provider has no account key, naming the key.
- Every voice agent session there is refused at its start with `audio.error {code: 'voice_key_missing'}`. The message is the readiness sentence for the missing key (§ Readiness), for example _"Calls need a Gemini key. Set it up in Settings → Connected services."_ Nothing falls back to another provider or to a direct call.
- A host reports which on-device engines it has on `host.host.voiceLocal: {whisper, parakeet, kokoro}`; which keys exist is the account's, read by every surface from the shared settings. Settings marks a choice the account has no key for _"Needs a Gemini key."_ with a Set up action, and the line clears as soon as the key is added.

### Readiness

A voice feature is checked when the user engages with it, not when it first fails. Each feature declares what it needs: a provider key, a speech-to-text engine, a text-to-speech engine or voice, microphone permission, notification permission, an installed on-device engine. One model (`voiceReadiness` in `@patch/wire`) evaluates those needs against what the host and the device report. Surfaces use it at the moment of engagement; the host uses the same function when it refuses a session, so the two never disagree and say the same sentence.

- Engagement is the moment the user picks the feature: turning on Auto-notify, starting a call of any kind, the call menu, choosing a provider or engine in Settings, the mic.
- Missing setup is an invitation, not an error: one calm sentence naming what is missing and where (_"Spoken alerts need a speech voice on the Mac."_; for a key, _"Calls need an Anthropic key."_, the same on every host) and a Set up action that opens the Settings page that fixes it in one step. It is neutral, never red, never "failed, try again". The feature is not started, and a switch stays off.
- Where a feature truly cannot run at the moment it is needed (a spoken alert arrives and the host has no voice), the surface says so in the same calm sentence with the same action.
- An announcement needs only text to speech (§ Speaking with no session open). It never needs speech to text, the microphone or a voice agent key.
- Nothing known yet (preferences not loaded, host not reported) is not a gap: the host decides, in the same words.

A provider's failure (other than a missing key) — it could not open, it errored, a reply failed or produced no audio, a transcription failed — reaches the surface as `audio.error {code: 'gemini_unavailable' | 'openai_unavailable' | 'elevenlabs_unavailable'}` naming what went wrong. If the provider's side of the session is gone (never opened, or closed under the host), the host also ends the surface's session, so the surface stops streaming into a dead engine and shows the failure with a retry (§ 2. Voice call).

A call whose microphone delivers nothing but digital silence for its first 5 seconds of audio is failing, not quiet: any working microphone delivers a non-zero sample well within that time. The check belongs to the user's call, not to a provider session, so a switch-over, reconnect or resume never starts it again, and it says so once. It is an indication only: silence never ends a call (a muted microphone and a paused input send the same zeros). The host says so on the wire (`audio.error {code: 'mic_silent'}`, one of the notice codes a call carries on through) and the surface shows it without ending the call, naming the likely cause — on macOS, an app without microphone permission is handed a silent stream rather than an error — and the place to fix it. Every call's closing log records the loudest sample it received.

## The voice agent and the chat's agent

A call is the chat it was started on, spoken. It is never a separate assistant. On a voice agent call two models share that one conversation:

- The voice agent holds the back-and-forth: anything it can answer from the conversation so far and its own knowledge.
- The chat's agent — the agent the chat already runs on (Claude or Codex, whatever the chat's harness and model are), with its tools, folder and session. The voice agent passes a request to it whenever it needs something only the chat's agent has: tools, files, the user's data, an action, or real work.

This works the same on every provider. The voice agent has two tools for it:

- Pass to agent — answers at once with "received". The request becomes a message in the chat for the chat's agent, which takes it when it is free; nothing interrupts the chat's agent's work, whatever it is doing. The voice agent says, in a few words of its own, that it has passed the request on, and carries on talking: anything else the user says gets a normal reply.
- Check status — called only when the voice agent needs it. Returns each open hand-off (what was asked; waiting, being worked on or answered; time since it was sent) and the chat agent now (idle or working; the step it is in and for how long; its last message and how old it is).

Every call, on every provider and whether or not it is a call to the Manager, also has these tools, answered by the host at once with no model:

- Look back — searches this chat's older messages (§ Keeping voice and text as one conversation).
- Find chats and Chat status — the same two tools the Manager has (§ A call to the Manager), so the voice agent can find another chat and say how it is getting on without handing off. One shared definition and one implementation serve every call: the server-routed lookup behind every chat agent's `patch_list_chats` and `patch_peek`, so a chat on another host is found and read the same way, and hidden, snoozed and archived chats are included and marked as such. The call's own chat is a valid answer; the Manager chat is not named.
- Send to chat — delivers a message to another chat as `patch_send_to` does (a machine turn the recipient's agent processes as if the user had typed it; a visible sender, so the recipient comes into view), so a request to another chat goes voice agent → that chat, not through the chat's own agent. One shared definition and one implementation serve every call, the Manager's included (§ A call to the Manager). The chat is resolved with the same lookup as Find chats and Switch chat, so a chat on another host, or a hidden, snoozed or archived one, is a valid target, and a message to an archived chat brings it back. It never refuses a chat for being busy: it answers "sent" at once, or "queued behind the current turn" when that chat is mid-turn, or "queued: <chat name>'s computer is offline; it will get this when it's back" when its host is offline (the server holds the message and delivers it in order on reconnect; no reply is awaited; a chat whose host was removed still refuses with the reason), and the message waits in that chat's own turn queue (the one a message typed into a busy chat joins, `04-chats-and-folders.md` § Message queueing) and is delivered in order. The voice agent says in a few words that it has gone and carries on. The chat's reply, read from the server's record by the delivered message's own id (`patch.reply.request`, `03-wire-protocol.md` § Cross-chat tools), is pushed into the call when that chat's turn ends, labelled with the chat's name, the same way a hand-off answer is, and the voice agent says the gist. A reply that is only a receipt, with no answer in it, is never pushed as an answer. A failure to deliver is an error the call shows; a chat that fails to answer is pushed as a failure. Any number of messages to the same chat may be awaited at once; each reply is read by its own message id. The send and the reply are each one quiet line in the calling chat (`-> "<chat>": <message>`, `<- "<chat>": <reply>`). A name that fits none or several chats, or the call's own chat, sends nothing and is handed back to the voice.
- Switch chat — resolves the chat with the same lookup (§ A call stays on its chat), so a hidden, snoozed or archived chat is a valid target.
- End call.

When the chat's agent answers a hand-off, Patch pushes the answer into the voice agent's conversation and the voice agent says the gist. A reply from the chat's agent that ends a turn during the call, not in answer to a hand-off (a typed message, a job, another surface), is pushed in the same way. Progress messages mid-turn are not pushed, and nothing else the chat's agent writes reaches the voice agent while the call is open. A pushed message would cut across speech, so the host holds it until neither the user nor the voice agent is talking, then sends it; pushes queue in the order they arrive. Patch hands the content over as plain data and says nothing about where it came from: a push is the user's relay instruction for that kind, then the few facts needed to place it (the request, or which chat), then the content as it is. There are four kinds, each with its own instruction in Settings → Voice calls (`voiceRelayHandoffAnswer`, `voiceRelayChatReply`, `voiceRelayUnprompted`, `voiceRelayFailure`), read afresh for each push, the same on every provider. Their defaults say how to speak, never who the content is from. Speech the voice agent starts unprompted — not in reply to the user or to a push — is dropped beyond one acknowledgement per hand-off, neither played nor written into the chat.

Each hand-off is written into the chat the moment it is made, in order with what was said around it, as one row (`14-design-web.md` § Main chat panel — Hand-off rows); the chat's agent's answer belongs to that row, never a second copy at the bottom. A hand-off reaches the chat's agent as an ordinary message saying the request was spoken and to do only that. A hand-off that fails says so on its row. Silence or noise heard as an empty or punctuation-only utterance is never written as the user speaking.

### A call to the Manager

A voice agent call opened on the Manager chat works differently: the voice agent is the manager itself, and the Manager's own agent is not in the loop. The Manager's work is talking to other chats, so handing each request to the Manager's agent, which then sends it on with `patch_send_to`, put two agent hops between the user and the chat they meant. Instead the voice has no pass to agent or check status; it has tools of its own, answered by the host. The voice answers questions itself from the conversation (the Manager chat's start context) and acts directly on common requests; it hands real work to the Manager's agent only through `ask_agent`. Three of the tools concern chats. They are the cross-chat tools every chat's agent has (`patch_list_chats`, `patch_peek`, `patch_send_to`) under shorter names, so the Manager reads and messages every chat through the server the same way, whichever host the chat is on. `find_chats`, `chat_status` and `send_to_chat` are the same tools every other call has (§ The voice agent and the chat's agent), one definition for every call:

- `list_open_chats` — the open chats on the account (not archived, not deleted; hidden and snoozed ones included and marked), newest activity first, a page at a time (`offset`), narrowed with `hidden` and `jobs` (each true, false or left out for both), each with its name, id, whether it is working and when it was last active. It reads the server's chat registry (`patch.list_chats.request` with `scope: 'open'`), the same list the start context's roster and `patch_list_open_chats` (the Patch tool every chat's agent and the Manager have) use. A page says how to get the next. An empty `find_chats` is the first page of the open chats that are not hidden, then a line counting the hidden ones and how to page them (`hidden` true).
- `find_chats` — the account's chats (every host, as `patch_list_chats` lists them with `scope: 'all'`), or those whose name or folder matches a few words, each with its name, id, whether it is working and when it was last active (as a time, § Times in what the voice and the Manager read). Hidden, snoozed and archived chats are included and marked as such, so the voice can tell the user; when a name fits several, the active chat is preferred over a hidden, snoozed or archived one; the Manager itself is left out. A list the host cannot get (the server link is down) is an error, never a shorter list.
- `chat_status` — where one chat stands: its status line, goal, open to-dos and last few messages, each message with the time it was said, read from the server's record of the chat as `patch_peek` reads it. A chat whose host is offline reads like any other; a read the server cannot answer is an error.
- `send_to_chat` — the shared tool described above: answered once the chat has the message, its reply pushed into the call later.

Four more are quick actions, answered at once and never a search for a chat: `add_task` (a to-do, filed in Todoist through the `td` command on the host), `calendar_agenda` and `add_event` (read and write the calendar through the script named by `PATCH_CALENDAR_SCRIPT`; unset, the tool says the calendar is not set up), and `ask_agent` (passes a request to the Manager chat's own agent and returns at once; the result lands in the Manager chat, not in the call). A failed action is reported as failed, never as done.

A chat is named by its id or by what the user called it. An exact name wins; otherwise the words must pick out one chat. When a name fits several chats and only one of them is not archived, that one is meant. A message to an archived chat brings it back, as any message does (`04-chats-and-folders.md` § Chat model), and the Manager chat's line for it says so. A name that fits none or several is handed back to the voice to ask the user, naming the choices, and nothing is sent; that is not an error. A message that was not delivered is an error the call shows.

The Manager chat records the call as any call is recorded — the user's words and the voice's replies — plus one quiet line for each message sent (`-> "<chat>": <message>`) and one for each reply or failure (`<- "<chat>": <reply>`). Whether a call is a Manager call is fixed when it opens. A host that cannot provide the tools refuses a voice agent call to the Manager rather than opening it with the usual hand-off.

What the voice is told is the Manager's own prompt (`managerPrompt`, Settings → Manager → Prompts → Prompt) followed by the account's `managerVoicePrompt` (Voice, how to speak on a call), read at the start of each call, in place of the voice instructions — one Manager, not a separate voice persona; what the voice needs to know about each tool is in the tool's own description. A blank prompt uses the built-in one.

Calls on any other chat are unchanged apart from the shared tools above.

### Voice tools

Beside its own tools, the voice agent has the tools of the MCP servers the user has added (Settings → MCP, the same list every chat's agent uses, `02-host.md` § What else a chat gets). The host is the MCP client, the same on Gemini, OpenAI and ElevenLabs: at the start of each call it connects to every server whose Voice switch is on, lists its tools, gives the voice each tool that is not turned off under its own name and schema (declared as `<server>__<tool>`, one shared definition turned into each provider's schema dialect), and runs the voice's calls through MCP; the result returns into the call as any tool's does. A server's tool that fails answers the voice with the failure. The conversion reduces each schema to one plain shape (resolving `$ref`, `allOf`, unions and nullable types, filling a missing description from the property's name) and writes it in the provider's subset. A tool whose schema a provider cannot take (an argument with no type, a free-form object) is left out of that call, logged and shown on the call bar (`<server>: 1 tool left out on ElevenLabs: <name>`); it never fails the call. A server the host cannot reach is shown on the call bar and its tools are left out; the call carries on.

Tools are on unless switched off. Only the turned-off tool names are stored, per server (`voiceOff`), so a tool a server adds later is simply on, one it removes disappears, and one it renames is a new tool. Nothing keeps a tool list: it is read at the start of each call and again before each tool runs, so a tool that went away or was turned off mid-call is refused, naming it. A server that says its tool list changed (`notifications/tools/list_changed`) is read again for Settings, and every call open reads its tools again and gives the provider session the new set for the next turn, a tool added, removed or changed alike. Where the provider allows tools to change mid-session this is silent: OpenAI Realtime takes them in a `session.update`. Gemini Live fixes a session's tools in its setup message, and an ElevenLabs agent's tools are created for the call before it connects, so on those two the call carries on with the tools it opened with, the call bar says `<server> changed its tools: <provider> cannot change tools during a call; the next call has them`, and the next call has the new set. A list that is read again and has not changed does nothing.

Each group of tools has a Voice switch and an Agent switch (Settings → Tools (MCP)): Patch's own groups (Chats, Timers, Screens, TV, Tasks and calendar) and each MCP server. A server's Voice switch is saved with the server (it is always stored, never assumed) and starts on when the server is added; a tool added later is on. Voice off leaves a group's tools out of every call. Agent off leaves them out of every chat's agent on that host; for an MCP server that is its `enabled`, and for a Patch group it is the group's `agentToolGroupsOff` entry (beside `voiceToolGroupsOff`, per host like the server list), which the host adds to each turn's disabled tools. A group's agent tools are its `patch_*` tools on Patch's MCP server: Chats is `patch_list_chats`, `patch_search_chats`, `patch_peek`, `patch_history`, `patch_activity` and `patch_send_to`; Timers is `patch_set_timer`, `patch_update_timer`, `patch_cancel_timer`, `patch_list_timers` (the user's timers and alarms, `16-voice-device.md` § Timers and alarms), and `patch_wake_me`, `patch_loop`, `patch_cancel_wake` and `patch_wake_status` (the chat's own self-wake); Screens is `patch_list_screens`, `patch_show_on_screen`, `patch_update_screen` and `patch_remove_from_screen`, `patch_show_card`, `patch_list_cards` and `patch_dismiss_card` (`16-voice-device.md` § Screens, § Glance cards); TV is `patch_tv_status`, `patch_tv_open`, `patch_tv_control`, `patch_tv_show` and `patch_tv_limits` (`16-voice-device.md` § TV). Tasks and calendar has no tool on an agent's server (an agent reaches a to-do list or a diary through its own tools or an MCP server), so it has a Voice switch only; it gains an Agent switch when an agent tool for it exists.

One rule joins this to the per-chat tool switches (`14-design-web.md` § Tools panel, `15-design-mobile.md`): a tool is on for a chat's agent when its group is on for the host and the chat has not switched it off. The host's group setting is the default for every chat; a chat can switch more off, and cannot switch a tool back on while its group is off (the chat's panel shows it off and not switchable, saying it is off for every chat). The chat's own off set is stored as it was and is not rewritten when a group changes, so switching the group back on restores what the chat had chosen. Hand-off tools, the browser servers and Patch's whole `patch` server (`patchMcpEnabled`) keep their own switches. Hand-off, look back, switch chat and end call are in no group and are always on. A server is a command the host starts or a remote Streamable HTTP address; a remote server's token is read from the host's Secrets entry its `tokenSecret` names, never stored with the server. A named secret that is not set fails the connection, naming it.

There is no limit on tools. Settings shows how many the voice has, with a plain note that many tools can make it slower or pick the wrong one.

Each tool the voice runs through MCP is written into the chat as a tool call in the one tool-call style (`14-design-web.md` § Tool calls): the same `mcp__<server>__<tool>` call and result an agent's own call makes.

On Gemini the address rule (§ Session modes) is applied before the audio reaches the provider, because Gemini Live cannot transcribe an utterance without answering it: the host turns Gemini's own activity detection off, cuts the mic into utterances with its local VAD, and sends Gemini an utterance (`activityStart`, audio, `activityEnd`) only once it is addressed. An utterance inside the 30-second follow-up window, and every utterance in `call`, streams live; any other is held, transcribed on the host's own speech-to-text, and either released whole (addressed, so its first word is delayed by that transcription) or reported as heard-but-not-sent and never sent to Gemini. If the host cannot transcribe a held utterance it reports the failure rather than guessing. On OpenAI it is: the provider is told not to answer on its own in `hands-free`, each finished transcript is run through the address rule, an addressed one is answered, and an unaddressed one is reported as heard-but-not-sent and removed from the provider's conversation. Barge-in on a voice agent call comes from the provider's own VAD; in `hands-free` on OpenAI another voice in the room does not cut a reply off.

### Times in what the voice and the Manager read

Everything the voice or any agent is shown from another chat carries its time, so "when did it say that" is answered from the text and never guessed. A time is the clock time in the account's time zone (`01-server.md` § Settings, `timezone`) with the zone named, and the day (weekday, date, and the year when it is not this one) when it is not today, then how long ago: "08:14 GMT, 9 min ago", "Saturday 28 November 06:23 GMT, 26 h ago". It is never the host's own zone: a host and the person using it can be in different places. One formatter (`packages/wire/src/spokenTime.ts`, used by the host and the server) writes every one, for every tool and every provider, so a time never reaches an agent as a bare epoch number, a bare "9 minutes ago" or a clock time in a zone it has to guess. A formatter given no zone refuses rather than choose one.

- Voice tools never put a chat, host or session id in text the voice may read: chats are named, and a list carries its ids once, in a separate block marked not to be said aloud, which the tools accept back in `chat`. One formatter builds every such list.
- Voice tools: `find_chats` gives each chat's last activity, `chat_status` gives the chat's last activity and the time of each of its last messages, `check_status` gives when each hand-off was sent and answered and when the agent's last message was written, and a reply or answer pushed into the call (a hand-off answer or failure, a chat's reply to `send_to_chat`, a reply that ends a turn) says when the request was sent and when it was answered. The start context's messages and its "It is now" line ("It is now Sunday 29 November 08:14 GMT") use the same words, as do the wake tools' answers (`fireAtSpoken`), a delegate's "resumes automatically at" note, a card's expiry and an alarm's clock time. A time the user says to the Manager's calendar, alarm and card tools without a zone is read in the account time zone.
- Agent tools: `patch_peek`, `patch_history`, `patch_list_chats`, `patch_search_chats` and `patch_activity` return their JSON as the server gave it, and beside every moment in it (`ts`, `createdAt`, `lastUpdated`, `at`, `start`, `end`) a `<name>Spoken` field in these words, at any depth. A search excerpt carries the `ts` of the message it quotes. A side branch's `patch_send_back` conclusion reaches its parent as a note that says when it was sent back.
- Durations ("being worked on for 3m 10s") are not times and stay as they are.

### Keeping voice and text as one conversation

The voice agent and the chat's agent are separate models, so neither inherits the other's memory. Patch keeps them on one conversation:

- Start context. At session start the voice agent's instructions end with the chat as it stands: its name and goal; questions to the user still open; a catch-up of everything before the last 4 messages (what the chat is for, decisions made, what is done, what is in progress, what is open); and the last 4 messages in full, each with its time. Tool calls and their output are left out. The catch-up is written by a small job (`02-host.md` § Small jobs) while the call connects, so it costs the call no waiting and only cheap tokens; a catch-up that fails is shown on the call bar and the call opens without it. It is background the voice agent answers "what is this chat about" from, not a transcript replayed as turns (a replayed history of hundreds of short messages came back as "this is just a new chat", and cost most of a call's price in input tokens). The start context ends with a roster of the active chats only (not hidden, not snoozed, not archived: name, id, status, last active as a time, one line each, newest first), on every provider and on the Manager's call too, and then one line of counts with no titles: "Also N snoozed and M hidden chats. Use list_open_chats or find_chats to look them up." Hidden chats are thousands on a real account (most are job chats) and snoozed ones are not in play, so listing them would cost every call start in tokens and latency; the roster is held to about 4,000 characters and a cut list says "N more active chats: use list_open_chats"; a list the host cannot get fails the session loudly.
- Anything older, the voice agent gets with look back: the host searches the chat's saved messages for a few key words and answers at once (plain keyword matching; no model, no cost beyond the call's own tokens). Work or fresh data still goes to the chat's agent as a hand-off.
- The top of the instructions is never rewritten mid-call, so the provider's input caching keeps working; what changes reaches the voice agent as pushes (§ The voice agent and the chat's agent).
- Every spoken exchange is written into the chat's timeline as ordinary messages: the user's utterance as their message, tagged `[voice • <surfaceKind>]`, and the voice agent's reply as an agent message, streamed into the chat as it speaks. Everything the voice agent says is written, including its words about a pushed answer.
- The chat's agent never ran for exchanges the voice agent answered alone, so they are not in its session. The next turn the chat's agent does run on that chat — a hand-off or a typed message — carries the voice exchanges it has not seen, in order, as a note ahead of the new input (`04-chats-and-folders.md` § Notes to the agent), so the user can open it and read exactly what the chat's agent was given.

Open the chat in text later and the whole conversation, including the parts the voice agent handled alone, is there, and the chat's agent knows about them.

Words said in a call read differently from typed ones. On web, the user's spoken words, the voice agent's replies and a direct call's read-aloud replies are drawn in italics with a filled round call badge, level with the first line, leading the text, on the message's own side. Web and mobile draw all of this the same way.

### Call cost

Every call is costed when it ends, on every kind of call:

- The engine: provider and model, the session's length, and the tokens it used by kind (text and audio, in and out) as the provider reports them. A direct call or host-speech conversation counts what its cloud speech engines were sent (audio seconds, characters); on-device engines cost nothing.
- A cost in US dollars for the engine, from a fixed per-model price table on the host. The chat agent's turns a call runs (hand-offs, or every turn of a direct call) are the chat's own and are not costed, and neither is the start context's catch-up, a small job like any other: they ride on the subscription, and a call's expense is the voice alone. The table is one price map in `wire` (`VOICE_MODEL_PRICES`, from the providers' published pricing pages) for every call model; Settings offers only the Live and Realtime models in it, so a model a person can choose always has a price. If a price is ever missing, the line and the bar say `cost unknown` rather than leaving the figure off or guessing. An engine that reports no token usage, or an ElevenLabs balance that cannot be read, is left off the line rather than announced.

A call's context is kept bounded, so cost per turn does not climb as the call runs (every turn and every pushed answer lands in the provider's conversation, which the provider bills again each turn). Each provider's own mechanism does it, never a summariser of Patch's: the start context (the instructions) stays and the oldest turns roll off.

- Gemini: sliding-window context compression (`contextWindowCompression.slidingWindow`), which takes no number; Google's default trigger and target apply.
- OpenAI: `truncation` of type `retention_ratio`, keeping 0.8 when it truncates and capping a response's input after the instructions at 8,000 tokens. OpenAI requires numbers here; they are constants of the host, not a user setting.
- ElevenLabs: Agents has no context setting and reports no per-turn size, so nothing is trimmed or logged; the call is billed by the minute plus the LLM's own charge.

Where the provider reports it (Gemini's prompt tokens, OpenAI's response input tokens), the host logs the context size each turn.

While the call runs, its bar shows the cost so far beside the length (`On call 0:46 · $0.02`; the phone's call strip and notification the same), plain text. The host prices it incrementally from the provider's usage as it arrives, from the same tables as the call's line, and sends it on the heartbeat (`03-wire-protocol.md`, `audio.heartbeat`) as `cost: {usd, estimate}` (`usd` is `null` when the price is unknown), adding up every provider session the call has run. Gemini and OpenAI report usage each turn, so the figure is exact as far as it has been reported. ElevenLabs reports its charge only after the call, so the bar shows what is known, the call minutes at $0.08, marked an estimate (`≈ $0.02`) because the LLM's credits are not in it. A model not in the price table shows `cost unknown` (`usd: null`) rather than a guess. A direct call's cost is its cloud speech: the host prices each transcription and each spoken piece when it answers it (`costUsd` on the response, `null` when that engine has no price), and the device adds them up; an unpriced request leaves the figure marked an estimate. The chat agent's turns are not costed (above), so a direct call's bar leaves them out.

The summary lands in the chat as one quiet line when the session ends — `Call ended · 0:52 · Gemini Flash · $0.012`, at the moment the call ends, with nothing to wait for (§ Call lines). A call that went on past a provider's session limit (§ A provider's session limit) is one call: its line adds up every provider session it ran, and so does its ledger entry. The host keeps every session's costing on disk and reports this month's and all-time totals per host on `host.host.voiceUsage` — calls, tokens (Gemini and OpenAI, as the providers reported them) and ElevenLabs credits (as ElevenLabs charged them, plus speech at its per-character rate), and the ElevenLabs plan's credits used this period as last read. Settings → Voice calls → Usage shows them summed across every host, in those units rather than dollars.

### Voice tools in the chat

Everything the voice agent does and is given is in the chat. Each tool the voice runs (Patch's own and the MCP servers', on every engine and every surface) is written by the host into the chat's record as a tool call and its result (`chat.tool_call`, `chat.tool_result`), drawn as the one tool box (`14-design-web.md`): the tool in plain words, its source (`Voice` for Patch's own voice tools, the server's name for an MCP tool), the arguments, the result the voice received (collapsed, in full when opened) and the time. A tool that fails shows the failure as its result. A hand-off keeps its own row and is not repeated as a tool box.

When a provider session is set up, the host also writes one collapsed entry, `What it was told`, straight after `Call started`: the instructions the voice was given (which end with the start context) and the list of tools with their descriptions. A call that moves to a new provider session writes it again for that session. It is one mechanism in the host's call (`VoiceAgentCall`), the same for Gemini, OpenAI, ElevenLabs and the local cascade.

### Call lines

A call leaves quiet system lines in its chat, in the same style as the cost line, on every surface and kind of call (the voice agent, hands-free, a call to the Manager, a direct call):

- `Call started`, when the call opens.
- `Call ended · 4:12 · Gemini Flash · $0.012`, when it ends. This is the cost line (§ Call cost) with the word `ended`; there is no second line. When answers are still owed (a hand-off or a message to another chat that has not answered) it ends with `1 job still running`, or `N hand-offs still running`.
- `Switched to a new call`, when the provider's session ended (its limit, an idle close, a dropped transport) and the call went on in a new one (§ A provider's session limit). The device plays the switch-over sound (§ Call sounds).

- `ElevenLabs is out of credits. Switch provider in Settings → Voice calls.`, when a call ends or is refused for a provider that is out of credits (§ A provider that is out of credits), before the `Call ended` line when there is one.

A direct call runs on its device, so the device tells the chat's host when it opens (`patch.voice.direct_call_start`, from `POST /api/voice/direct/start`) and when it ends (`patch.voice.direct_call_end`), and the host writes both lines. A voice agent call that never connected writes `Call ended · it never connected`, not a cost.

### A provider that is out of credits

A voice provider whose account has no credits left refuses the call, its speech or its transcription: ElevenLabs closes the agent session with code 3000 (`The AI agent you are trying to reach is not available`) or answers `quota_exceeded`, OpenAI answers `insufficient_quota`, Gemini answers `RESOURCE_EXHAUSTED`. A refusal that is only a busy minute (a rate limit) is not this. One mapping in the host (`audio/providerLimits.ts`) recognises these for every provider and every use of it, and the result is `audio.error` with the code `voice_provider_limit`, whose `message` is the whole sentence: `<Provider> is out of credits (resets <time> UTC, if known). Switch provider in Settings → Voice calls.` Every surface shows it as is on the call bar, and the chat gets it as a call line (§ Call lines). It ends the call.

The host remembers the provider as out of credits (reported to every surface as `host.host.voiceLimits`), until the reset the provider states (ElevenLabs states it on its plan; the others do not), or fifteen minutes when none is known, after which the provider is tried again. While it is remembered a call that needs the provider is refused before it dials, with the same sentence. The first time a provider becomes out of credits the user gets one notification; it is not repeated while the provider stays out. ElevenLabs' plan, when its key may read it, is also read after a call and when the key is set, and a plan with no credits left counts as the same finding.

Settings → Voice calls shows the active provider's credits state, and Connected services shows each provider's, beside the provider, with its key check when that did not pass (`01-server.md` § Provider keys: a key check's `limited` means the key is scoped away from something Patch uses, not that credits are out). Nothing switches provider on its own: a call that cannot be made says so, and the user chooses another provider.

### A provider's session limit

A provider ends a session at its own limit: ElevenLabs at the call's maximum duration (one hour, § Fixed timings), Gemini Live at its session limit (it sends `goAway`, then closes; the host moves the call at the `goAway`, while the old connection is still up), OpenAI Realtime at its 60 minute limit (an `error` with the code `session_expired`). That ends the provider's session, never the call. The host closes it and opens a new session on the same provider and the same surface, from the chat as it stands (the start context, as a fresh call has) and from what the call carries: the chat it is on now, the hand-offs it still owes and the answers waiting to be spoken. The surface keeps its call bar and its audio socket; it is told with `audio.call_switched`, plays the switch-over sound, and the chat gets its line (§ Call lines). The mechanism is the host's audio server, the same for every provider and surface. A session the provider closes for any other recoverable reason is carried on the same way: Gemini closing an idle session (code 1008, "Session closed due to client inactivity."), Gemini dropping an open session (code 1008, "Requested entity was not found.", seen after 8.5 idle minutes), a transport that dropped or a provider that restarted (close codes 1001, 1006, 1011-1014). One function decides this for every provider. A refusal (a rejected key or model, out of credits, § A provider that is out of credits) ends the call with the loud reason. A new session that cannot be opened ends the call with `voice_session_limit`, and so do three sessions ended within 30 seconds, so a provider that keeps refusing is a failure and never a loop. Never silently. Cost is added across the sessions (§ Call cost).

### Keeping a provider session open

Silence never ends a call, so the host keeps each provider session alive while the call is up and nothing is being sent to it (a muted microphone, or host-side gating that forwards only speech). One timer, every 30 seconds, for every provider. Gemini Live closes a session after about two minutes with nothing from the client, so its beat is 20 ms of digital silence, which Gemini bills at about half an audio token a beat: roughly 60 tokens, a fraction of a cent, per idle hour, and it is not speech so it starts no turn. OpenAI Realtime and ElevenLabs Agents document no idle limit, so their beat is a WebSocket ping, which carries no tokens or credits: nothing per idle hour. The beat is not microphone audio and does not count toward the mic-silent check. Should a provider close an idle session anyway, § A provider's session limit reconnects it.

### Answers after hang-up

A call can end while answers are still owed: a hand-off the chat's agent is still working on, or a message to another chat that has not replied. The answer is written in the chat as ever (the hand-off row, the other chat's reply), and it also reaches the user, so it is never left only in the chat. When it lands the host sends `voice.result {chatId, message, deviceId?}` and the server reaches the user by the rules of `09-notifications.md` § Reaching the user:

- A call on a voice device names the device (`deviceId`): the answer is spoken there (the `speakers` channel, which pushes it when the device is not reachable).
- Otherwise, under `auto-notify` the answer is spoken aloud on the surface the user is at, as a speak-only agent call is (§ Speaking with no session open); under `notify` it is a notification that opens the chat. A snoozed chat stays silent, as for any other notification.

The message is the answer in plain words, shortened if long (the whole answer is in the chat); a failure says what failed.

## Direct calls

A direct call has no voice agent. What the user says is turned into text on the device the call is made from, sent to the chat as the user's turn (tagged `[voice • <surfaceKind>]`), and the chat agent's reply is read aloud on the same device. It opens no audio session to the host, so it is held on its device only: it is not announced to other devices and does not move between them. It is what the call buttons start when the account's call mode is `direct` (§ Two kinds of call), and runs in `call` mode only.

The account has one direct-call setup, used by every device: a speech to text engine and its model, then a text to speech engine, its model, its voice and its sound controls (ElevenLabs: tone, stability, similarity, style, speed; OpenAI: tone, speed). Each step is either On device — each device runs its own engine (`05-surfaces.md` § Speech engines: Parakeet or Android's recogniser; Kokoro or Android's voices) with its own model and voice — or a cloud engine the account has a key for, the same on every device. A cloud engine is reached through the chat's host, which holds the key, so the device never holds one. A cloud engine's models (and its voices) are the provider's own lists, read by the hosts with the key, the same read the voice agent's Settings use (§ The voice agent): Groq's Whisper models, ElevenLabs' and OpenAI's speech models, ElevenLabs' voices; where the provider's API has no list (OpenAI's speech voices, ElevenLabs' Scribe model) the one its documentation names. A list that has not been read, or whose read failed, is empty and says why, in Settings and as the reason a call cannot start; it is never a list built in. The device sends one utterance to be read (`POST /api/voice/direct/transcribe`) or one piece of the reply to be spoken (`POST /api/voice/direct/speak`), and its words become the chat's turn through `POST /api/voice/direct/turn`, which tags them `[voice • <surfaceKind>]` from the device's own credential. The device counts what its cloud engines were sent — each utterance's seconds, each spoken piece's characters — and when the call ends it sends the count with `POST /api/voice/direct/end`; the chat's host prices it and writes the call's line (§ Call cost). A device that reports no engine shows "No speech engine" and cannot make a direct call; a direct call says why rather than starting. Nothing is chosen for the user: until each step is picked, and wherever the device a call is made from cannot run what was picked (On device on a browser, which has no engine of its own; a cloud engine no host holds a key for; a model or voice its provider no longer lists), a direct call says what to change and offers Voice settings as an action, and starts nothing; it never opens Settings by itself, because that would take the user away from the message. A pick is never swapped for something else.

- End of turn. The device cuts the microphone into utterances and decides the user has finished with Smart Turn run on the device itself, on the same rule as dictation mode (§ Dictation mode → Knowing when the speaker has finished). The model is the same pinned `smart_turn.onnx` the host runs, served by the server with the app (`/app/models/smart_turn.onnx`) and checked against its checksum before it loads.
- While the chat's agent works, the call plays the agent-working sound (§ Call sounds) and the bar says `Agent working · 0:42`. Anything the user says meanwhile is sent as a queued message, as typing would be.
- Barge-in. Speech while a reply is being read stops the reading; the rest of that reply is not read.
- A failed engine (it could not load, a cloud request failed) shows on the call bar naming the engine, and the call stays open to retry. It is never answered by another engine.

## Host speech engines

A voice device's direct conversations (`16-voice-device.md`) run speech on the chat's host:

- Speech to text — `voiceConfig.speechToText` (§ Speech to text).
- Agent — the chat's agent, every utterance its turn.
- Text to speech — the account's speech engine (§ Speech engines for everything outside a call), 24 kHz PCM16 output.
- VAD — Silero (`silero_vad.onnx`), for end-of-utterance and barge-in.

The large model files are downloaded per host, on demand, from the app (`02-host.md` § Optional components). Kokoro is ~340 MB including voices; a local Whisper model is ~1.5 GB. `silero_vad.onnx` is ~2 MB and sits inside the host artifact instead (`02-host.md` § Installation), so VAD and barge-in work on every host with nothing downloaded.

A chat's voice agent calls and host-speech conversations run on that chat's own host, so they need the provider's key there, or Kokoro installed there. A surface disables the affordance where a component is missing and names the host and the component; on first use it offers the download or the key prompt in place, in a single prompt naming the size/cost and the host.

**Reaching a non-Manager host's audio WSS.** A surface only ever reaches the server, and a host is never itself internet-reachable (`02-host.md` § Runtime and installation — it only dials out and holds the connection), so `/audio/:sessionId` cannot be proxied straight to one host's port. `POST /api/voice/token` records which host minted the session (the chat's own host, from the server's chat index); `/audio/:sessionId` then carries it over whichever of two paths is available, in priority order:

1. **Direct (optimisation).** If that host has declared `host.host.audioRelayHost` — the address it self-reports the server can reach its own audio WSS at directly — the server dials it and relays every frame both ways verbatim. This is only EVER true by default for a host co-located with the server (loopback), since that is the only address a host can know in advance is reachable; `PATCH_DAEMON_AUDIO_RELAY_HOST` remains available to declare a different one explicitly (e.g. a Tailscale name) as a latency optimisation, but nothing requires it.
2. **Tunnelled over the host link (the default for everyone else, no setup).** Lacking a direct address, the server instead carries every frame of the session over the SAME outbound WS the host already holds to the server — `patch.audio_relay.*` frames multiplexed by `sessionId` (`03-wire-protocol.md` § Audio relay over the host link). The host on the other end bridges those frames to its own LOCAL audio WSS, exactly as a co-located surface would reach it, so the host's audio handling is the same whichever path carried the bytes. This is what makes voice on a host that is not running the Manager (a Mac, say) work with nothing configured: no Tailscale, no manually-set env var, no address to go stale across a self-update.

A session for a host that is offline is refused with `audio.error {code: 'host_unreachable'}` before any audio is accepted, same discipline as `session_not_found`; so is one whose host-side tunnelled bridge fails to connect locally (voice not installed on that host) — the failure always reads as that host's own, never silently running a different host's pipeline.

### Whisper transcription params

The Groq transcription request pins `language=en` and `temperature=0`.

### Latency

On a host-speech conversation or a direct call, time-to-first-audio for a reply is the chat agent's own response latency plus synthesis, roughly ~600ms–1s, because the chat agent's turn is the reply. Two optimisations apply:

- Kokoro kept warm — a host (or a device, for its own on-device Kokoro) that has the Kokoro component installed synthesises a throwaway phrase at startup, and again on a slow timer while it is idle, so the model load never lands on a call's critical path. Warming only at startup is not enough: the weights get paged out while the host does something else, and the first call after a quiet hour then waits out the whole load before it can say anything, which the user experiences as a call that never speaks.
- Warm agent session for the duration of a call (`02-host.md` § Per-turn process / warm sessions) — the agent process is opened when the call starts and kept alive across turns instead of being re-spawned every utterance. Barge-in interrupts the current turn without killing it.

A voice agent call has no separate speech stage to warm — the provider's session is already speech-to-speech — so the voice agent answers at its own speed, and a hand-off never delays it.

The user's words appear in the chat timeline as they speak, on every kind of call. On web and desktop that is an in-progress user message at the end of the call's chat, its text the live partial transcript in italics; on mobile it is the call bar docked above that chat's composer (`15-design-mobile.md` § Voice states). It becomes an ordinary user message when the transcript is final, and is replaced by the persisted message when that arrives, with the `[voice • …]` tag stripped for display. An utterance a hands-free session discarded is removed from the timeline rather than kept. The reply streams into the timeline beneath it like any agent reply.

### Live transcript

Host speech on Whisper and dictation on Whisper only — a voice agent call streams the user's words as the provider transcribes them, and the live dictation engines stream theirs (§ Dictation engines), each sent as `audio.transcript_partial` with no workaround needed.

No Whisper backend streams — each answers one whole clip at a time. An interim transcript is therefore produced by re-transcribing the growing utterance prefix about once a second while the user is still speaking, each answer going out as `audio.transcript_partial` (`03-wire-protocol.md`).

Whether that is worth doing is a per-backend decision, because every pass costs a whole extra transcription request. Groq answers a short clip in well under a second; a model running on the host's own CPU (`local`) is slower per pass, but the session keeps only one partial pass in flight and spaces passes by a second of new audio, so the final queues behind at most one pass. Both offer partials. An unconfigured backend has nothing to ask. A backend that offers no partials emits none at all, and its surfaces show the microphone's input level while the user speaks instead of words.

Two rules keep the interim text from costing the user the transcript that matters:

- A quota reserve. A partial is refused once the requests already made in the rolling minute reach the partial budget, which sits below the provider's per-minute limit. A long sentence can spend its whole allowance on the preview and the final — the request that becomes the user's words — still has slots to run in. A final is never refused to make room for a partial. A refused partial skips that pass only; the next second of speech asks again, so the preview slows down rather than freezing for the rest of the utterance.
- A hallucination filter, on partials only. Whisper answers a short or near-silent prefix with a stock phrase ("Thank you.", "you", subtitle credits) rather than with an empty string, and one of those painted into a user's input reads as words they said. A partial whose whole text is one of those phrases is dropped and the next pass gets the chance instead. A final is never filtered: if the user did say "Thank you.", that is the turn.

The interim text is a guess at a half-finished sentence, not a recognition, and each pass is independent of the last — so it rewrites itself as the user talks and a word can change after it has appeared. Every surface therefore renders it as a preview marked as in progress — the greyed placeholder ink on web/desktop; on mobile, where the words are the main thing on screen while the keyboard is away, full reading ink on an accent tint — and discards it outright the moment the authoritative transcript arrives. It is never left as text the user has to notice is wrong and edit.

Partials reach the composer's dictation preview (§ Dictation into the composer), a sustained session's bar, and a voice note's overlay on web/desktop and mobile. A voice note's authoritative transcript is still committed in one upload rather than streamed (§ End-to-end voice transport); the live words come from the same preview leg dictation uses — an audio session opened alongside the recording, fed from the same microphone, always closed as cancelled — and are dropped when the note is sent or cancelled. If that leg cannot open or breaks, the failure is shown and the note still records and sends.

The standalone voice device (`16-voice-device.md`) runs the same two tiers and the same light/heavy split, on ESP32-S3 hardware — its session lifecycle differs (opened by an on-device wake word rather than a gesture) but the turn semantics below are what it reuses for its wake-triggered conversations; see `16-voice-device.md` § A conversation.

## Surfaces covered here

- Web app — voice button in any chat. WSS audio session to host when active.
- Phone app (Android) — tap-to-talk button. Foreground service while voice is active. WSS audio session to host. Manager-call ringing via ConnectionService.

## Architecture (host speech)

```
phone/web ──audio WSS (PCM16 mic in, PCM16 audio out)──▶ patch host
                                                              │
                                                              ├── streaming Whisper STT
                                                              │     → text per utterance
                                                              │
                                                              ├── text → agent chat (currentChatId)
                                                              │     ← response text (streaming)
                                                              │
                                                              ├── streaming Kokoro TTS
                                                              │     → PCM16 frames
                                                              ▼
                                                          back to surface speaker
```

Cost: ~$3–5/month for Groq Whisper at heavy use, plus the cost of the host running the host + Kokoro.

Latency:

| Stage                                  | Time          |
| -------------------------------------- | ------------- |
| Audio WSS surface → host               | ~50–150 ms    |
| Groq Whisper streaming + EOS           | ~50–100 ms    |
| Agent response (short, no heavy tools) | ~500–800 ms   |
| Kokoro first audio byte                | ~150–200 ms   |
| host → surface speaker                 | ~50–150 ms    |
| Total time-to-first-audio              | ~600 ms – 1 s |

## A call stays on its chat

A call or hands-free session is aimed at the chat it was started on and stays there, whatever the surface goes on to look at. Every surface still emits `chat.focus_change {chatId}` on every navigation (`03-wire-protocol.md`; read by `09-notifications.md` § Chat completion), but the host does not use it to re-target a voice session: navigating to chat B mid-call leaves the call on chat A, and starting a call from another chat while one is live does nothing. The call bar names the chat the call is on.

The voice agent moves the call itself with its switch chat tool, when the user asks to talk to another chat: the call carries on, on the other chat, and the voice agent is given that chat's start context (§ Keeping voice and text as one conversation) as a push. The call bar and the announced call (§ A call can move between devices) name the new chat. An answer still pending from the old chat arrives as before, labelled with its chat, and lands in the old chat's record. A chat on another host is not a switch target; the voice agent is told so.

## A call can move between devices

A `call` session is on one device at a time. When an app surface (phone, web, desktop) opens or closes one, the host announces it to every surface as `voice.call {sessionId, surfaceId, surfaceKind, chatId, active, startedAt}` (`03-wire-protocol.md` § Audio session). A surface that is not on a call itself and sees one live elsewhere shows a call-in-progress strip naming the device and the chat — web and desktop as a slim strip under the focused chat's header (never across the window's top row, where it would sit on the desktop's window controls and the header's buttons), mobile as a pill on the tab layout and above a chat's composer — with Switch here and End buttons. A surface never shows its own call, and the strip goes the moment the host reports the call ended. The server is the record of which calls are live: it keeps each host's `voice.call` changes, replaces them with the host's `voice.calls` snapshot on every link (re)connect, and drops a host's calls when that host goes offline. Every surface gets the whole set as `voice.calls` in its greeting and whenever the set changes that way, and replaces its list with it, so a missed `active: false` cannot leave a strip up for a call that no longer exists. Hands-free sessions are not announced: hands-free is a mode left on, not a call.

Switch here opens a normal call on that chat with `takeOver: true` on `audio.session_start`. Once the new session is established, the host closes every other `call` session on the same chat with the close reason `transferred` and announces them ended before announcing the new one. A session that is refused (missing key, unreachable host) never takes anything over. The surface that was closed with `transferred` ends its call quietly — no "call dropped" error — and its strip then shows where the call went. Sessions on other chats are untouched, and a session opened without `takeOver` never closes another.

End hangs the call up wherever it is held (§ Ending a call): the host ends that session, and the device holding it plays the ended sound and clears its bar.

## A call keeps going in the background

A call carries on whatever the device does around it: on the phone with the screen off, the phone locked or the app in the background, and on web and desktop with the window hidden or minimised or the tab in the background. This holds on every provider and for every kind of call — a voice agent call in either mode, and a direct call. Only the user, the voice agent or a real drop ends it.

So nothing that keeps a call alive waits on code the platform slows down in the background. On the phone the call's session — the audio socket, the microphone streaming up it, the answer to every heartbeat and the playback of the reply — runs in the voice foreground service on its own threads, and the app's JavaScript only drives it and shows it; the line's own timing (the heartbeat's three seconds, the resume backoff, Pause when quiet) is kept by the service too, and the service holds the CPU awake while a call is not paused. On web and desktop the heartbeat is answered the moment it arrives, and the line's timing is kept in a worker, which a hidden tab does not throttle; the desktop app also turns off its windows' background throttling.

## A dropped call comes back

While a voice agent call is open the host sends a heartbeat on the audio socket every second (it does on every app audio session, and every session answers it: § Fixed timings). The line is lost only when the transport says so: the audio connection closes or errors, or the host goes away mid-call (`host_unreachable`) during a server or host restart or a network change. Silence never ends a line. A surface that has heard nothing from the host for about 3 seconds (three missed heartbeats, so one late frame is not shown) shows `Lost contact` and plays the reconnecting sound, and the reconnected sound plays when the host is heard again; it does not close the connection, redial or open a session. The host does the same in reverse: it never closes a connection for silence. There are no timers for judging a line; the host and the server instead log their own event-loop lag (`host event loop stalled`, `server event loop stalled`, with `lagMs`) when it exceeds 250 ms, so the cause of a real stall can be found. The host only ends a call on its own when it moves to another device (`transferred`), when the agent ends it (`ended_by_agent`) or after an error it has already reported, so every other close is a drop.

The host does not end the call when the device's line goes quiet. It keeps the call's session (the provider conversation, open hand-offs and pending pushes) for the resume window (§ Fixed timings), and ends it only when the window runs out or the call is ended (§ Ending a call). While the line is down the voice agent says nothing: what it has for the user waits. This is one mechanism for web, desktop and the phone, and for every provider, in the shared call line and the host's audio server.

Once the connection has closed, the surface plays the reconnecting sound (§ Call sounds), the call bar shows `Lost contact`, and it tries to resume the same session, backing off (1, 2, 4, 8, 15, 20 and then every 30 seconds) for as long as the host holds it, long enough to ride out a release restarting the server and the host. Nothing said while the line was down is kept or sent.

Each attempt's `audio.session_start` carries `resumes`, the session the call was last live on. If the host still holds it, the attempt is put back on that same session: the same provider conversation, no new start context, and the answers still owed are spoken once it is back. The host tells the device with a turn state, and the device plays the reconnected sound. The surface does not reopen a new provider conversation or ask for a new catch-up.

If the call cannot be resumed within the resume window, it ends, like a WhatsApp call that loses its line: the ended sound plays and the call bar is cleared. The device ends it when its own window runs out, and the host answers an attempt naming a session it ended (hung up, moved, the window ran out) by closing it with `ended_by_agent`, which the device treats as the end of the call.

A host restart is the one drop the host cannot hold a session across. A release never causes it: a host does not install an update while it holds a call, and the server does not install its own while any call is relayed through it (`02-host.md` § Self-update holds for calls, `11-deployment.md` § Updates in lockstep). A crash or manual restart can. An attempt that names a session the host has never held (it is a new process) is put on a new session: the host opens it exactly like a first dial, with the chat's start context and no resumption of the old provider conversation, and writes one quiet line in the chat, `Switched to a new call`. The device sees the line come back as it does for any resume and carries on; it does not need to know the session changed. Nothing said before the restart is kept beyond what is in the chat.

A voice device's conversation is one audio connection (`16-voice-device.md`), so it ends when the host or server restarts. The device's control link redials by itself after the restart (jittered, backing off to 30 seconds), and the next wake word opens a new conversation. An update does not cut a device conversation either, since it holds the host's update the same way. Bringing the app to the foreground does not dial. Only the user starts another call.

### Ending a call

Ending a call is a change to the call's state, not a frame on the audio socket, so it works when the audio socket is down, including while the line is reconnecting. The device sends `voice.end_call_request {chatId, sessionId, requestId}` on its normal server channel, with the same hold, retry and redelivery as its other user actions (`03-wire-protocol.md`), and clears its own call bar at once. The server records the end, removes the call from the live calls, tells the host that owns the session, and answers the device with `voice.call_ended`. The host ends the session at once, whether its line is open or held, and announces it ended. A host that still reports the call (it was away when the server sent the end) is told again. Ending a call held by another device (§ A call can move between devices) is the same request.

Ending is immediate on every surface and every kind of call: the device holding the call stops speaking the moment it is ended, dropping whatever it has queued, rather than finishing the sentence it is playing. This is the same for End, a lost line, a failure and an end from another device; the host closes the provider session (which cancels its reply) and any speech stream, and sends nothing more. The host closes the audio socket with the reason `ended` for an end the user asked for, which a device holding the call treats as a clean hang-up that flushes at once. Only the agent's own hang-up (`ended_by_agent`, after its goodbye) lets the queued goodbye play out, and a spoken alert's natural finish is unchanged: its end waits until the queued speech has been heard.

The host logs every end with its reason (`ended`, `ended_by_agent`, `line_lost`, a provider error) on the session's closing lines, so an End is diagnosable from the log.

Closing the browser tab or window (`pagehide`) is a deliberate hang-up, like End: the page sends the same `voice.end_call_request` as a `keepalive` HTTP request (`POST /api/voice/end`), which outlives the page, and the call ends at once. Only a lost network is held for the line to come back.

The voice agent's end-call tool and the chat agent's `patch_end_call` end the session through the same host operation, in the host.

### Call logs

The device a call is on — phone, web or desktop — records, for each call: why audio stopped whenever it did (the connection closed, the host gone, audio focus taken on the phone, an audio device added or removed), the connection's quality (round trip, lost and late heartbeats) and how long each step of each turn took. It sends the log to the host when it reconnects and when the call ends, and the host keeps it with the session's closing log. A line that dropped and is replaced by a fresh dial (the user starting a call again before the old one came back) hands its unsent log to the new line, which sends it with its first acknowledgement; and the host ends the call that device left held at once, rather than after the resume window, since a dial with no `resumes` means the old call is abandoned.

A spoken alert (§ Speaking with no session open) keeps the same kind of log: when the surface was told to speak, when its session opened, the first audio arriving, playback starting and ending, and why the session closed (spoken, timed out, replaced by another alert, an error, the host closing it, or voice not being ready on that surface). It goes to the host just before the surface closes the session, and is also printed on the surface's console, so an alert that never sounded explains itself. To hear one on demand, `patch notify speak-test` (`17-cli.md`) sends a spoken alert to a chosen surface.

## Fixed timings

Every fixed time in a call is either a setting or carries its reason beside it here. Anything a real signal can tell — the host's heartbeat, the provider's own events, the device's audio and headphone events — is taken from that signal, not timed.

Taken from a signal, not timed:

- A gone device. The host never ends an app session for silence. A call's session is held for the resume window when its connection closes without the call having been ended; any other app session ends when its connection closes. Every app session — a call, dictation, a voice note's live words, a spoken alert — answers every heartbeat, which is how the host measures the round trip, not how it judges the device. A voice device's firmware does not answer the heartbeat (`16-voice-device.md`).
- The end of a voice agent's reply: the provider's own end of reply (Gemini's turn complete, OpenAI's response done, ElevenLabs' `agent_response_complete`, which the agent is created to send). The end of its playback on the device is the reply's audio length from its first chunk.
- Hanging up after the voice agent's goodbye: when its reply has ended and the device has played it out, bounded at 15 seconds so a provider that never goes quiet cannot hold open a call the agent asked to end.
- Headphones out and back in, audio focus, the output device going away: the device's own events (§ Pause).

Settings: Send anyway after a pause of (dictation and direct calls, § Dictation mode), Detect when I've finished, and Pause when quiet for (§ Pause).

Fixed, with the reason:

| Time                                  | What                                                                                                                                  | Why it is fixed                                                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 s / 3 s                             | Heartbeat, and nothing heard for this long shows `Lost contact` and plays the reconnecting sound (indication only; the line stays up) | One late frame is not shown; three missed ones are                                                                                                                                                         |
| 1, 2, 4, 8, 15, 20 s, then every 30 s | Attempts to resume a dropped call, until the resume window runs out and the call ends                                                 | Rides out a release restarting the server and host                                                                                                                                                         |
| 2 min                                 | The host holds a call's session after its device's line goes quiet, for the device to resume it                                       | About the span of the resume attempts, so a stall or a release restarting the server is ridden out; a phone gone for good costs the provider two minutes of silence, which ElevenLabs bills at a tiny rate |
| 15 s                                  | A dial the host has not acknowledged has failed                                                                                       | Long enough for a provider's session to open over a slow network                                                                                                                                           |
| 12 s                                  | ElevenLabs agent created, connected and started                                                                                       | Under the 15 s above, so the stage that stalled is named                                                                                                                                                   |
| 8 s                                   | A tunnelled audio session waits for its host's bridge                                                                                 | Under the 15 s above, so `host_unreachable` lands first                                                                                                                                                    |
| 5 min                                 | A voice token, and the server's route for its session                                                                                 | One dial; a token is never reused                                                                                                                                                                          |
| 1 h                                   | ElevenLabs call limit (`max_duration_seconds`); the call goes on in a new conversation (§ A provider's session limit)                 | Left unset, ElevenLabs cuts calls at about 10 minutes; one hour bounds each conversation's spend                                                                                                           |
| 1.8 s                                 | Silence that ends a turn on Gemini (`silenceDurationMs`, and the hands-free gate's end of utterance)                                  | Gemini's default ends the turn on every "um"                                                                                                                                                               |
| 400 ms                                | A spoken hand-off claim waits for its tool call before it counts as false (Gemini)                                                    | The tool call can land just after the turn that spoke the words completes                                                                                                                                  |
| 30 s                                  | Hands-free follow-up window (§ Session modes)                                                                                         | The spec's rule for answering without the address word                                                                                                                                                     |
| 0.4 s / 60 s                          | Hands-free gate: audio kept from before speech; an utterance held with no end                                                         | So the first word is not clipped; so a stuck VAD cannot hold audio for ever                                                                                                                                |
| 0.5 s                                 | Silero VAD hangover before it reports an end of utterance                                                                             | The VAD's own smoothing, so one quiet frame is not an end                                                                                                                                                  |
| 5 s                                   | A microphone delivering only digital silence is reported (§ Provider keys and failures)                                               | Any working microphone delivers a non-zero sample well within that                                                                                                                                         |
| 3 s                                   | An opened microphone on the phone that has sent no frame is reported dead                                                             | The native capture delivers its first frame in well under a second                                                                                                                                         |
| 0.7 s                                 | A pause that asks Smart Turn (§ Dictation mode)                                                                                       | Short enough to answer quickly, long enough not to ask on every gap                                                                                                                                        |
| 0.3 s / 2 min                         | Shortest utterance; longest without a pause (§ Dictation mode)                                                                        | A blip is not speech; an utterance is cut rather than held for ever                                                                                                                                        |
| 2 s                                   | A stock phrase over less speech than this is dropped as invented                                                                      | Speech models invent these from silence and noise                                                                                                                                                          |
| 220 ms                                | A hotkey press shorter than this is a tap (§ 1. Voice note)                                                                           | A chord is struck faster than anyone speaks                                                                                                                                                                |
| 8 s                                   | A heard-but-not-sent utterance stays on the call bar                                                                                  | Feedback, then the bar says what it is waiting for again                                                                                                                                                   |
| 1 s of new audio, 0.5 s first         | Interim transcript passes on Whisper (§ Live transcript); 0.5 s on Parakeet                                                           | Each pass is a whole transcription; Parakeet costs nothing per pass                                                                                                                                        |
| 0.3 s                                 | Deepgram `endpointing` (quiet that ends a dictated phrase)                                                                            | Deepgram's own end of phrase; Patch tidies each phrase after it                                                                                                                                            |
| 0.5 s / 25 s                          | Parakeet streaming: quiet that ends a phrase; a phrase with no pause                                                                  | The same, on the host's own streaming model                                                                                                                                                                |
| 200 ms                                | ElevenLabs Scribe audio is batched into messages this long                                                                            | Scribe refuses audio sent in many tiny messages                                                                                                                                                            |
| 1.25× after 1 s                       | Backlogged audio is paced to Scribe                                                                                                   | Scribe ends a session when audio arrives faster than real time                                                                                                                                             |
| 3 s                                   | Deepgram's `Finalize` and Scribe's commit wait for the last words                                                                     | Deepgram documents that it may not answer when nothing is left to finalise; the words already heard stand                                                                                                  |
| 10 s, 15 s                            | The host's, then the phone's, wait for a streaming recogniser's last words                                                            | Request bound; a recogniser that never finishes is an error the user sees                                                                                                                                  |
| 10 s ×3                               | ElevenLabs live dictation restarts: a stream that dies this soon counts against three                                                 | A stream crosses Scribe's session limit routinely; only one that keeps dying at once fails                                                                                                                 |
| 30 s, 1 s                             | Phone live dictation redials after a server restart, every second, for this long                                                      | A release restart takes seconds; past that it is a failure                                                                                                                                                 |
| 20 s / 120 s / 140 s                  | Groq: one utterance, one long clip, and the clip's whole deadline with retries                                                        | Request bound                                                                                                                                                                                              |
| 30 s                                  | Direct call cloud speech through the host                                                                                             | Request bound; one utterance or one sentence answers in a second or two                                                                                                                                    |
| 10 s                                  | Turn check through the host                                                                                                           | A host too old to answer never does                                                                                                                                                                        |
| 45 s                                  | Dictation finish, web and phone                                                                                                       | Covers the host's own waits for the last tidy-up                                                                                                                                                           |
| 5 s                                   | The phone's microphone confirming it stopped                                                                                          | Request bound                                                                                                                                                                                              |
| 30 s                                  | The start context's catch-up job                                                                                                      | A hung job never leaks a warm session                                                                                                                                                                      |
| 1 s                                   | The host closing: stragglers that never answer the close handshake                                                                    | A vanished phone never answers it                                                                                                                                                                          |

Test stacks only: the mock Kokoro's 80 ms between chunks and the injected transcript's 60 ms between words, so tests can see speaking and live words.

## Turn semantics (host speech)

| Event                 | Direction            | Handling                                                                                            |
| --------------------- | -------------------- | --------------------------------------------------------------------------------------------------- |
| User speech           | surface → host (PCM) | Whisper transcribes streaming; host emits user-turn message to `currentChatId` on end-of-utterance. |
| End-of-utterance      | host-side            | Silero VAD or Whisper EOS heuristics. Surface keeps WSS open.                                       |
| Agent response tokens | agent → host         | Streamed; host splits complete sentences off the growing reply and hands each to Kokoro.            |
| Kokoro audio          | host → surface (PCM) | Streaming, plays via surface speaker.                                                               |

Streaming end-to-end: Kokoro starts speaking on the first sentence boundary while the agent is still generating later tokens. The host accumulates streamed reply text, splits it at sentence boundaries (`.`/`!`/`?` + whitespace, or a newline), strips markdown before synthesis (headings, emphasis, list markers, rules, table pipes, fenced code and decorative emoji are not read aloud), and synthesises sentences in order — one `audio.tts_end` closes the whole reply. A barge-in cancels the in-flight sentence and drops the rest of the queue. If the model backend doesn't stream partial text, the host speaks the full (stripped) reply once the turn completes.

## Permission prompts during voice

If the chat becomes waiting for the user on a permission mid-voice-session, the host emits `chat.permission_request` over the WSS. Surface UI:

- Phone / Web: a banner with Approve / Deny + a "say yes / no" voice prompt. The user's spoken response goes through the same Whisper path; host parses "yes" / "no" and emits `chat.permission_response`.

The permission round-trip is text-only on the wire, but the user can answer it either by tap or by speaking.

## Agent-initiated voice

### Mechanism

- Every chat's agent, and every job, has the call tool `patch_call({ reason })` (`09-notifications.md` § `patch_call`) and decides for itself when to use it. The call is for the calling chat; it does not go through the Manager thread.
- With Agents can call you off (Settings → Voice calls), the tool answers that the user has turned calls off and nothing rings.
- A voice session already open → the reason is pushed into it (§ Which surface it reaches).
- Otherwise it rings every linked device (`09-notifications.md` § `patch_call`), with the agent-calling sound (§ Call sounds). On accept, a voice agent call opens on the calling chat with the reason at the end of its start context, and the voice agent opens with it.
- With Answer automatically in hands-free on, the device answers by itself instead of ringing: other playback pauses, the call opens in `hands-free`, the voice agent says why it called, waits for the answer, then hangs up, and playback resumes. On Android this takes transient audio focus for the call (`AUDIOFOCUS_GAIN_TRANSIENT`, held by the voice service), so the other app pauses rather than ducks and resumes when focus is released. Answering automatically is the phone's, for a user away from a desk: while the user is at a computer (`09-notifications.md` § Presence heuristic) the call rings as usual, because a computer cannot pause another app's playback for it — macOS offers no way to know whether something is playing, and the media key toggles, so it could start music rather than stop it.

Manager initiates a voice call by exercising the same `patch_call` path any chat has.

### The agent ends the call

`patch_end_call({ message?, chatId? })` hangs up the open app call on the calling chat (or `chatId`) so a call the agent started can finish without the user touching a screen. With `message` the agent says it first; the host then closes the audio socket with the reason `ended_by_agent`. Clients treat that reason as a clean hang-up (hang-up sound, bar cleared, no redial, no error), like `transferred`. With no call open it returns `ended: false`. Voice devices are never hung up by it, and subagents do not get it.

### Other chats during a focused-chat voice session

Events from non-focused chats during a voice session are dropped from the audio path. Visual indicators (badges, banner, sidebar) still update. To hear those events spoken, the user switches focus to Manager voice; Manager's queue handling reads them aloud.

## Voice-mode hint to the agent

Patch tags the user-turn message with a `[voice • <surfaceKind>]` (or `[voice • device:<id>]`) prefix before forwarding to the agent, marking the input as spoken. Same metadata pattern as the voice device (`16-voice-device.md`).

Patch adds nothing unseen to the agent's prompt (`principles.md` § No hidden prompt content) — the prefix is metadata-as-data, not a directive. For spoken-friendly replies, the user puts that instruction in the CLAUDE.md of the chat's folder, which the agent reads itself. Absent that, the model's default style stands.

## Concurrency on the host

Multiple voice surfaces can have audio sessions open at the same time (phone + voice device, e.g. partner using kitchen device while user is on phone Manager call). With Groq doing STT remotely, only Kokoro and the AEC pipeline run on the host — the baseline host sizing (`11-deployment.md`) has headroom for ~3 concurrent sessions. Beyond that, size up. With local Whisper the larger sizing handles ~2–3 concurrent.

## Barge-in

The user can interrupt a streaming agent response by speaking. Mechanism (host-side):

- Continue feeding mic audio to Silero-VAD even while Kokoro is streaming TTS to the surface.
- When VAD fires (user is speaking), host stops the Kokoro stream, drops in-flight TTS audio, and routes the new utterance to Whisper.
- Every surface cancels its own speaker's echo before the mic audio leaves it, so the agent's own playback isn't picked up as user speech: the OS on phone, web and desktop, the XMOS chip on a voice device (`16-voice-device.md` § Interrupting a reply). The host runs no echo canceller of its own, and `audio.session_start` carries no flag about it.
- When it fires, the host tells the surface with `audio.barge_in` and the surface stops playing at once, dropping whatever it has buffered. This is the same on every surface and every engine: a provider that interrupts its own reply (OpenAI, Gemini Live, ElevenLabs Agents) sends it when the provider says so, and a host-speech conversation sends it when the host's VAD fires.
- In a host-speech conversation the reply is the agent's own message and is written whole; the interruption is recorded by the user's next utterance, which follows it in the chat. Only a voice agent's reply is a voice message that is cut back to what was heard.

A voice reply is one message in the chat, at the seq it was given when its first word arrived. It is written then and changed in place at that seq as more words come, when the user cuts in, and when the provider corrects it; it is never added a second time and never moves, and a reply that finishes after a later agent message keeps its own place. Every surface draws the chat strictly in seq order. A reply is always finished, whether it ended, was cut, or the call closed or failed first, so a seq is never left empty. The provider's own paragraph breaks are kept, so a reply reads as paragraphs.

When the user interrupts, the message ends at what they heard, with the cut marked by `…`. Where the provider says what was heard, that is the text: ElevenLabs Agents sends it as `agent_response_correction`. OpenAI and Gemini Live say only how long was played, not which words, so the text is cut in proportion to the audio played, at a word boundary. On an OpenAI voice agent call the provider's own record of the reply is truncated at the same point, so the voice agent never believes it said what was never played. Gemini Live and ElevenLabs Agents keep their conversation on the provider's side with no way to cut it, so there the voice agent's own record still holds the whole reply.

## Voice-input modes — four gestures

Voice into a chat happens in one of four ways. They share the host's STT pipeline but differ in user-facing gesture and overlay UI.

### 1. Voice note (single turn) — press-and-hold OR toggle

Sends a single audio utterance as one user turn into a target chat. Two equivalent gestures:

- Press-and-hold the chat row's mic button (sidebar) or the menu-bar global hotkey, speak, release → sends.
- Tap the same control to start a Superwhisper-style toggle session, speak, `⏎` to send (or tap the control again).

Either gesture, `esc` cancels without sending.

The keyboard hotkeys (`⌘;` in a focused chat, `⌃Space` for Manager) carry the same two gestures, with the keydown as the press and the keyup as the release. Which one it was is decided by how long the key was held: a press shorter than the tap threshold is a tap and opens the sustained session; only a longer press commits on release. A chord is struck and released far faster than anyone can speak, so without that threshold every hotkey press would commit a clip no longer than the keypress itself and the only possible outcome would be a failed transcription.

On a brand-new chat (the `+ New chat` composer's mic, before any first message), the mic dictates into the input exactly as in an open chat: the live words appear in the input itself, after whatever was already typed, and the mic (or the dictate chord) pressed again stops it, leaving the transcript in the box. Nothing is sent until the user presses Send. The live leg needs a real chat on the host, so the composer creates the chat in the chosen folder when the mic starts, the same create-then-act path attachments use, and stays on the new-chat screen.

A note started from a composer APPENDS to what is in it; it never replaces it. The text already typed there travels with the note as its prefix, leads the committed turn, and the transcript follows it, joined by a single space — the same join dictation uses (§ Dictation into the composer). It is ONE turn, not two, and the transcript is never sent on its own while the typed half is dropped. An empty composer sends the transcript alone, with no leading space; a clip that transcribes to nothing still delivers the typed text. The turn as injected is what the surface echoes into its timeline, so the persisted copy reconciles against it rather than duplicating.

Because starting the note lifts that text out of the composer, a note that does not deliver has to give it back. On a failed upload, a failed transcription, an `esc`, or a gesture released before the mic ever started, the typed text returns to the target chat's composer — leading anything typed in the meantime — and the failure itself is surfaced. There is no path on which the words are both un-sent and un-returned: losing a half-written message to an error is the failure this whole mechanism exists to prevent.

Overlay on web/desktop is just the transcript — deliberately NOT a call bar. A single bottom-centred line, persistent across alt-tab, showing `…` until the transcript lands. It carries no other chrome:

- No mic glyph or ripple.
- No chat-name / `LISTENING` / `SENDING` label — while the utterance is committing the same line simply dims (`data-sending="true"`).
- No waveform visualiser.
- No `⏎ send · esc cancel` hint (the gesture that started the note is still held/armed; the keys are in `14-design-web.md` § Keyboard).

That one line must still show that the mic is live. A note is uploaded in one go rather than streamed, so no words are recognised until it is committed and an unchanging `…` is indistinguishable from a dead mic. For the note's whole length the line therefore tracks the recorder's input level (`data-level`, bucketed `0`–`4`), so it visibly answers speech. This is the substitute for the waveform, not a waveform: still one line, still no chrome.

A single-turn note must not look like an ongoing session: the timer and mute/end controls belong to mode 2 only, and they live in the top voice bar, not over the page. Frame 2 of `design/web-hi-fi-menubar.html` shows the superseded heavy capsule.

Mobile keeps its controls. With no keyboard there is nowhere else to put send/cancel, so the mobile voice-note overlay retains its send and cancel buttons, and it names its state instead of tracking level: `Recording… 0:05` with a running timer while the mic is live and the words recognised so far beneath it (the same preview leg dictation uses, fed by a second microphone tap; if it cannot open the failure is shown and the note still records and sends), `Transcribing…` while the clip uploads, then the whole transcript of what was heard (`15-design-mobile.md` § Voice states).

The overlay is pure visual feedback; focus stays with the underlying app so the user can keep typing in it.

An in-flight note owns `⏎` and `esc` wherever focus is — including inside a text field. The overlay carries no controls of its own, so those two keys are the only way to commit or drop it; a handler that bails out when the target is an `<input>`/`<textarea>` leaves the note unendable and uncancellable. The new-chat flow makes that the DEFAULT case: it navigates into the chat it just created, whose composer auto-focuses. So while `voiceStore.note` is set, the composer's own bindings stand down — `⏎` commits the note instead of sending the typed text (which is left untouched in the field), `esc` cancels the note ahead of every other `esc` binding.

For the same reason the composer's mic button ends an in-flight note rather than opening a second, overlapping recording — a note started from the sidebar row, the `⌘;` / `⌃Space` hotkey, or the new-chat composer is still running when the chat composer's mic is the one under the user's cursor.

After send, the audio is committed as a user turn (with the `[voice • <surfaceKind>]` prefix per `principles.md` § No hidden prompt content). The agent's reply routes per the channel-aware rule (see `06-threads-manager-speakers.md` § Reply routing) — typically text in the surface where the gesture happened.

### 2. Voice call (persistent, bidirectional) — sustained session

A continuous voice session, like a phone call. The user opens it by:

- Tapping the phone icon on the Manager row in the menu-bar dropdown.
- Tapping the sustained-voice control — the phone icon in the mobile chat-detail top bar (`15-design-mobile.md` § Chat detail), or the Call button in the web/desktop composer (`14-design-web.md` § Main chat panel). On mobile the composer mic is not a call control: it dictates into the composer only (§ Dictation into the composer), and the call is this separate top-bar phone icon.
- Tapping the hands-free control, which opens the same session in `hands-free` (below) — on the Manager from the web sidebar and the phone's Manager card, and on any chat from the phone's chat-detail top bar.
- Accepting an agent-initiated incoming call (see Agent-initiated voice).

The call control starts a call in the account's call mode (§ Two kinds of call). Its menu — right-click on desktop and web, long-press on the phone — offers Call, Hands-free and Voice settings, which opens Settings → Voice calls. The mode never changes during a call; only the call/hands-free switch on a voice agent call moves a session.

The host keeps the WSS audio stream open; the agent speaks via TTS, the user replies, repeated until the user ends the call.

The device plays a sound for each change in the call's state (§ Call sounds), so the user is never left in silence wondering whether the line is live.

A sustained session is NOT a floating capsule. It is a **voice bar**: a strip in flow at the top of the window, present for as long as the session is, in both modes. A capsule was a call UI, and hands-free is not a call — it is a mode left switched on, in which most of what the mic hears is deliberately dropped. Shown as a floating "on call" pill it read as a call that ignored the user.

The bar carries, left to right:

- `ON CALL` / `ON CALL · DIRECT` / `HANDS-FREE` · `<chat>`, naming the mode and the target. The target is the chat's title; a chat that has no title yet reads `New chat`, never its id, and the label does not change while the session is open.
- What the line is doing right now, as one short status: `Connecting…`, `Listening` (call at rest) / `Waiting for you to say “<address word>”` (hands-free at rest), `Hearing you`, `Thinking…`, `Speaking`, `Agent working · 0:42` (a direct call), `Lost contact`, `Paused`, or `<what it heard> — not addressed, so not sent` greyed for 8s, long enough to read, when a hands-free session discarded an utterance. The words themselves are in the chat timeline (§ Latency), not the bar.
- Running session timer (`02:14`).
- A mute-mic button, a mode switch (not on a direct call), a pause button, and an end (red phone) button beside it.

Being in flow, the bar pushes the app down rather than covering the transcript, and it persists across alt-tab. On desktop the bar starts clear of the window controls and is draggable like the title bar it sits in. Its text is high-contrast on its background in every state. Mobile foreground service keeps audio alive when the app backgrounds.

While a session is open on a chat, that chat's call control shows it: lit in the live colour, and pressing it ends the session.

On mobile the session lives inside the chat it is on rather than across the top of the window. The chat's own message stream is the transcript — spoken turns and replies land in it as ordinary messages — and the bar docks above that chat's composer. Away from the chat, a small pill stands in for it (`15-design-mobile.md` § Voice states).

On mobile, until the host has acknowledged the session the line is connecting, not listening, and the bar says so in a neutral colour distinct from the live states. A session not acknowledged within 15 seconds (long enough for the host to open a provider's session over a slow network) has failed: its audio is released and the bar stays up naming the failure, with retry and end. A connection lost after that is a drop (§ A dropped call comes back).

#### Pause

Pause is a soft hang-up. The voice session closes, so nothing is listening and nothing is billed, but the call stays in the UI — the bar (or pill) reads `Paused` with Resume and End — and the paused sound plays. Resume opens a new session on the same chat, with a fresh start context, and plays the connected sound. A call pauses:

- from the pause button;
- when headphones are taken out, resuming when they are put back in — on the phone from Android's audio-device events, which the voice service keeps watching while the call is paused so it can resume from the background; on web and desktop when the output device the call was heard on disappears (and comes back), so a call on built-in speakers never pauses this way;
- after the silence timeout, when it is on: Pause when quiet for (Settings → Voice calls; off by default) pauses a call in which nothing has been said by either side for that long. Resume is then by the button only.

A paused call is not announced as live to other devices, and an agent's call rings rather than speaking into it.

#### Call sounds

The device plays each sound itself; none comes from the provider or costs anything. The sounds are defined once (`packages/web/src/lib/callSoundSynth.ts`): the web and desktop app play them from that definition, and the phone plays the same definitions rendered to files.

| State                                  | Sound                                                  |
| -------------------------------------- | ------------------------------------------------------ |
| Connecting                             | A soft single-note pulse, repeating until connected    |
| Connected                              | A short rising two-note                                |
| Passed to agent                        | A single low tick                                      |
| Reconnecting                           | A muted two-tone, repeating, like a line searching     |
| Reconnected                            | The connected sound                                    |
| Paused                                 | Two soft descending notes                              |
| Ended                                  | A descending three-note                                |
| Agent calling you                      | A rising three-note triplet, repeated while it rings   |
| Agent working (direct calls only)      | Two quiet alternating notes, continuous while it works |
| Switched over (provider session limit) | Two soft notes, a rising fourth                        |
| Failed (the call cannot go on)         | A low falling triple                                   |

#### Session modes

A sustained session runs in one of two modes. Both hold the microphone open for as long as the session lasts; they differ only in what a spoken utterance means. The user switches between them mid-session from the bar; nothing is torn down or reopened, because the transport, the chat and the audio plane are identical.

| Mode         | Your speech                           | Its speech            |
| ------------ | ------------------------------------- | --------------------- |
| `call`       | every utterance is a turn             | every reply is spoken |
| `hands-free` | only an addressed utterance is a turn | every reply is spoken |

`call` is the phone call: a continuous conversation with your attention on it. Like any phone call it carries on when the phone goes in a pocket.

`hands-free` is the line left open — for plastering a wall, for a long drive. It never ends itself on silence, so there is nothing to re-open when the user has something to say an hour later, and it does not treat every noise in the room as a turn. Because the mic is open throughout, it cannot share the device with a podcast; the user who wants one plays it under `auto-notify` instead (`09-notifications.md` § Reaching the user).

An utterance in `hands-free` is addressed when it opens with the address word — tolerating a one-character STT mishearing for address words of 4+ characters, since Whisper regularly returns "Patch" as "Hatch" or "Catch" and an exact match silently drops a deliberately addressed utterance — or when it lands within 30 seconds of Patch last finishing speaking, so answering, and continuing that exchange, needs no address word and no gesture. Everything else the mic hears is discarded at the host after transcription and never reaches a chat, which is what makes it safe to leave a headset mic open in a room with other people in it. The address word defaults to `patch` and is set in Settings.

Barge-in, mute and permission prompts behave identically in both, and both hold audio focus and the mobile foreground service for the session's whole length: the session IS what the device is doing.

This addressed-or-continuing rule — what counts as a turn once a session is open — is the piece the voice device (`16-voice-device.md`) reuses for its own wake-triggered conversations. Its session _lifecycle_ is different: there's no toggle to hold it open on a standalone speaker, so a device session opens on the on-device wake word and closes once the exchange lapses past the continuation window, rather than staying open until the user explicitly ends it. A one-line request and a ten-minute conversation both fit the same rule — the length is whatever the pauses in the conversation say it is, never a fixed timeout.

#### Which surface it reaches

A deliberate interrupt goes to the surface the user is actually at. When a sustained session is open, that session is the answer. When several are, it is the one whose surface most recently showed activity — a heartbeat, a keystroke, an utterance — because that is the host the user is in front of. With no session open at all, what happens is the reach setting's business (`09-notifications.md` § Reaching the user).

#### Speaking with no session open

Under `auto-notify` an interrupt is spoken on a surface that is not in a session at all (`09-notifications.md` § Reaching the user). The surface opens a short audio session for it — role `announcement` (the host's own speech engine, never the voice agent, and not a call), mic never started — plays the synthesised message, and closes. Because no microphone is held, a podcast can play underneath: the surface takes transient-exclusive audio focus for the length of the message, which pauses it, and releases focus when the message ends, at which point it resumes on its own.

There is no reply path. `auto-notify` is monitoring, not conversation: to answer, the user opens a session.

#### Speech engines for everything outside a call

Spoken alerts, read-aloud, house speakers and the replies a direct call reads out are all spoken by one engine the account chooses, `ttsBackend`: Kokoro (on the host), ElevenLabs, OpenAI (`gpt-4o-mini-tts`) or Gemini (its text to speech model). Voice calls are not part of this: they use the voice agent's realtime provider. Every engine sits behind one interface on the host: it streams 24 kHz PCM16 mono, lists its voices, and refuses in the provider's own words, an out-of-credits refusal through the shared mapping (§ A provider that is out of credits) so "<Provider> is out of credits" is said at once. A cloud engine speaks with the account's key for that provider, the same key calls use; an engine that cannot speak says so and nothing is spoken by another instead. Each engine keeps its own voice (`kokoroVoice`, `elevenLabsVoice`, `openaiVoice`, `geminiVoice`), chosen from the list the host read from the provider and reported on `host.host.ttsVoices` (OpenAI's and Gemini's APIs have no voice list, so those are the ones their documentation names). Settings → Voice (web, desktop, Android) picks the engine and the voice; the CLI sets them with `patch settings set tts-backend kokoro|elevenlabs|openai|gemini` and `kokoro-voice`, `elevenlabs-voice`, `openai-voice` or `gemini-voice`.

An announcement session needs only the host's text to speech. The host does not resolve a speech-to-text engine for it, so an account with no Groq key and a host with no Whisper and no Parakeet still speaks. If the host has no voice, turning Auto-notify on shows the readiness invitation (§ Readiness) instead of switching it on.

## Dictation into the composer

The composer's mic, on web/desktop and on mobile, dictates: it puts words into the chat's input for the user to edit and send. It never commits a turn of its own — the composer decides that.

On the Whisper engine (§ Dictation engines), the host's Whisper transcribes both the upload and the preview session. The clip is captured locally and the authoritative transcript comes back from a single upload on the gesture end, so nothing the user said depends on a socket having opened in time and a fast tap-and-release cannot lose the recording. Alongside that capture, and fed from the same microphone rather than a second one, the surface opens an audio session purely to receive the interim transcript (§ Live transcript). That session is always ended as cancelled, so the host never treats a dictation as a note.

Nothing but opening the capture itself sits between the press and the first recorded audio, so the speaker's first word is not lost and a brief gesture still records something. On mobile that means the permission check and the audio-mode switch are resolved when the composer appears rather than on the press, since a hold gesture is only recognised after a hold threshold has already elapsed. On mobile a tap starts a dictation and a second tap ends it; a long-press is dictation mode (§ Dictation mode), not hold-to-talk.

The interim transcript renders in the input as a preview (§ Live transcript), following whatever the user has already typed and updating as they speak. On the gesture end the preview is dropped and the uploaded transcript lands in its place as ordinary editable text.

On web/desktop the input keeps focus throughout but is read-only while the mic is live and while the transcript uploads, because the live words are written into it; it is editable again as soon as they land. A dictation is ended only by the gesture (the mic, the dictate shortcut again, or a release after a hold) and never sends; only the send button or ⏎ does. The dictate shortcut reaches the new-chat screen's composer in the same way. On mobile, starting a dictation dismisses the soft keyboard — there is nothing to type while talking, and the keyboard would take the space the live words need. A listening strip above the input says the mic is live (a pulsing indicator, `Listening`, and the elapsed time), then `Transcribing…` until the words land. The keyboard does not come back on its own when they do; the input stays editable, so a tap on it brings the keyboard back to edit.

While voice is live — a dictation recording or a note in flight — the input shows no placeholder. The preview is drawn in the same box as the input's own placeholder, so on an empty composer the two render on top of each other and the live words are read through `Type a message`. Naming an empty field is pointless while the user is talking into it; the placeholder returns when voice ends.

The preview is the expendable half of that pair. If its session cannot open, or breaks mid-recording, the recording carries on and the transcript still lands — but the failure is surfaced, since a live leg that has quietly stopped working is otherwise indistinguishable from a quiet one. On a backend that offers no partials no preview appears and nothing else about dictation changes.

A dictation that produces no text says which of three things happened: no audio was captured at all, the clip was too short to hold an utterance and was not uploaded, or the clip was transcribed and held no speech. None of the three is silent, because a dictation that appears to do nothing is indistinguishable from a broken microphone.

An in-flight dictation is discarded without transcribing by `esc` on web/desktop, and on mobile by a clear control at the left of the action row, which stands in for the attach buttons while a dictation is in flight.

### Speech to text

There is one speech-to-text setting, `voiceConfig.speechToText` (`patch settings set speech-to-text`). It is what reads speech in a host-speech conversation (§ Host speech engines), what every host transcribes clips and meeting notes with, and what the dictation tidy-up reads each phrase with. It is not the host's `WHISPER_BACKEND`, and there is no separate host setting or `auto`: it is always one named engine. It is shown where it is used: a direct call's Hear me with, and Tidy up each phrase with in Settings → Dictation, which is shown only for the engines tidy-up applies to (the live ones, Deepgram and Built-in) and offers Off and the four engines below; choosing an engine there is choosing it everywhere. It offers `Groq Whisper` (`groq`, the default), `Whisper on host` (`whisper`), `Parakeet on host` (`parakeet`) and `ElevenLabs Scribe` (`elevenlabs`). It is read on every new session, so a change applies to the next call.

Each host resolves the choice itself: `groq` and `elevenlabs` need the account's key for them, `whisper` needs the Whisper component installed (its model present), `parakeet` needs `PARAKEET_MODEL_DIR`. A host that cannot run the chosen engine does not start it and logs why; each session that needs it is refused with `audio.error {whisper_unavailable}` whose message is the readiness sentence naming what is missing — never answered by another engine. The engine starts as soon as the host can run it (a key added, the Whisper component installed). Only sessions that listen need it; a spoken alert does not.

### Dictation engines

Each signed-in device picks where its dictation's words come from (`deviceDictation`, keyed by surface id). Settings → Dictation → Dictate with shows this device's engine first, with only the engines it can run, and every other device in use under Other devices (a device not used for 30 days is left out and offered for removal together) — a phone: `Android speech` · `Deepgram` · `ElevenLabs Scribe` · `Parakeet on host` · `Whisper on host`; the desktop app: `Parakeet on this computer` · `Deepgram` · `ElevenLabs Scribe` · `Parakeet on host` · `Whisper on host`; a browser: the same without Parakeet on this computer — then, for the engines tidy-up applies to, **Tidy up each phrase with** Off or a Speech to text engine. A dictation runs on its device's own engine (`audio.session_start.surfaceId`; a voice-note upload carries `surfaceId` too); a device that has not picked one runs on its kind's engine in `voiceConfig.dictation`, whose default is the phone's own recogniser and the host's Whisper. A stored choice the device cannot run is refused with a sentence naming the fix, never swapped. Meeting transcription is on its own page, Settings → Meetings.

- **`Whisper`** — the host's Whisper, the flow above: a local recording uploaded on the gesture end, with a preview made by re-reading the recording so far. Whisper does not listen continuously, so the preview arrives about once a second at best, slows as the recording grows, and is rationed by the Whisper provider's request limit. It is free on a host running Whisper itself.
  - **Host transcriber `parakeet`** (the speech setting `parakeet`, with `PARAKEET_MODEL_DIR`): the host's Whisper is NVIDIA Parakeet TDT v3 run on the host's own CPU through sherpa-onnx — no network trip, no request limit, no per-minute cost, and it punctuates and capitalises itself. Used for the upload on stop, every tidy-up and the `On this host` engine's per-phrase read. It is an offline model, so as the preview of the `Whisper` engine it re-reads the recording (bounded: sentences settled more than about five seconds behind the live edge are kept as read). A compressed clip (a phone's m4a) is decoded with `ffmpeg`, which the host must have; a missing model, broken install or missing `ffmpeg` is an error, never another engine's answer. The model loads when the host starts.
- **`On this host`** — no key, no network, no per-minute cost. Two models on the host, neither re-reading audio for the live words. A streaming speech model (NVIDIA's cache-aware streaming FastConformer transducer, 480 ms chunks, through sherpa-onnx; `PARAKEET_STREAMING_MODEL_DIR`) takes each chunk of the microphone once and keeps its state, so the words appear as they are spoken — lower-case and unpunctuated, for watching. When the speaker pauses (half a second of quiet after speech, or a phrase of 25 seconds), the phrase just finished is cut from the session's own copy of the audio and read once by the host's accurate transcriber (Parakeet TDT, above) and its text replaces the live words in place while the speaker carries on. On the gesture end the surface asks the host to finish (`audio.dictation_finish`); the host flushes the streaming model, waits for the last phrase's accurate read, and answers with the phrases joined as one `audio.transcript_final`. Stopping therefore waits for one phrase, never for the whole recording, and can never land text worse than the preview the user was looking at; the recording is not uploaded or read a second time, and the tidy-up setting does not apply (every phrase is always read accurately). Measured on the netcup host (16 cores): the streaming model costs about 0.17 of one core per dictation while the speaker talks, the first words show about half a second behind speech, and stop-to-text was about one second for a short phrase. A streaming model that will not load or dies fails the dictation and says so; a failed accurate read is reported once and that phrase keeps its live words. A host with no `PARAKEET_STREAMING_MODEL_DIR` refuses the session, naming it. A host loads both models when it starts. An older client that has not learned this engine cannot read a setting that chooses it, so it is chosen deliberately in Settings and is not the default.
- **`Deepgram`** — with its key in Settings → Keys. The host streams the microphone to Deepgram as it arrives and the words come back as they are spoken, in well under a second. On the gesture end the phone asks the host to finish (`audio.dictation_finish`); the host flushes the stream and answers with the whole dictation as one `audio.transcript_final`. A stream that cannot open or dies mid-dictation fails the dictation and says so; it is never answered by another engine. On web and desktop the live words come from the same stream, and the gesture end asks the host to finish (`audio.dictation_finish`) and lands its `audio.transcript_final` — the tidied text when tidy-up is on; the recording is not uploaded or read a second time. A stream that has failed fails the dictation.
- **`On this host`** — needs `PARAKEET_STREAMING_MODEL_DIR` (a streaming FastConformer transducer, run through sherpa-onnx in worker threads) and a host transcriber, ideally `parakeet`. Nothing leaves the host and nothing re-reads audio for the live words: the streaming model takes each chunk of the microphone once and keeps its state, so words appear as they are spoken (lower-case, unpunctuated). When the speaker pauses (about half a second, or after 25 seconds without one) the phrase just finished is cut from the session's own copy of the audio and read once by the host's accurate transcriber, whose version replaces the live words in place. The final is those accurate reads joined. Stopping (`audio.dictation_finish`, as on Deepgram; the recording is not uploaded) flushes the streaming model and waits only for the last phrase's accurate read, so what lands on stop is never worse than the preview. Measured on the netcup host: about 0.17 of a core per live dictation, first words within about a second and a half of the start, and about a second from stop to the final. A streaming model that will not load or dies fails the dictation and says so (`whisper_unavailable`); a failed accurate read is reported once and that phrase keeps its live words. A host with no streaming model refuses the session with the same code. Tidy up with Whisper is not needed on this engine: the accurate read is always on. A settings value of `host` is unknown to clients older than this change, so choosing it is opt-in per account.
- **`Parakeet on this computer`** (computer only; `dictation.computer: 'local'`) — the same two Parakeet models as `On this host`, run by the desktop app on the computer being dictated into rather than on the chat's host: no network trip, and it settles which machine is meant when the account has a Mac and a Linux host. The app keeps its own copy of the models under its user-data folder, downloaded on demand from Settings → Dictation (the row shows `Not downloaded` with the size and a Download button, then `Downloaded on this computer`). The composer opens no audio session: it passes the microphone's PCM to the app over IPC and the app answers with live words and, on the gesture end, the final — each finished phrase read once by the accurate model, exactly as on the host. A dictation without the models fails naming what is missing and pointing at Settings → Dictation; in a browser the engine says it only runs in the desktop app. A host refuses a session or clip upload that asks for it (`whisper_unavailable` / `transcription_failed`), and Keep dictating is not offered on it. Nothing falls back to another engine.
- **`Built-in`** (phone only) — the phone's speech recogniser makes the words on the phone, fed the same microphone capture Patch is already recording (never a second capture of the microphone). It needs Android 13 or newer and a speech recognition service on the phone, and says so when either is missing. A clip from a phone on this engine — a voice note, a dictation-mode utterance — is read by the host's Whisper.

- **`ElevenLabs`** — Scribe, with the account's ElevenLabs key (Settings → Connected services). Streams exactly as Deepgram does (realtime `scribe_v2_realtime`; the finish commits what Scribe still holds), clips are read by `scribe_v2`, and a failure is `elevenlabs_unavailable`, never another engine. Tidy up does not apply to it. The same key serves the local voice tier: the speech setting `elevenlabs` reads each utterance with Scribe and streams the live words as they are spoken. Scribe's dollar rate is not published per hour, so its usage (audio seconds) is recorded in the voice ledger and its cost is left off the summary line.

On the two live engines, Deepgram and Built-in, the live words are the transcript: nothing is transcribed a second time when the user stops. **Tidy up with Whisper** applies to both: each time the speaker pauses, the phrase just finished is read once by the host's Whisper and Whisper's version replaces it in place while the speaker carries on, so by the time they stop only the last phrase is left to tidy and the finish waits for it for as long as it takes (bounded by Whisper's own request timeout), so stopping never lands text worse than the tidied preview. A failed tidy-up is reported once and the live words for that phrase stand. A phrase's stretch of audio runs to the end of the recording when its last words were still interim at the stop, so Whisper hears them.

A dictation setting saved before the phone and the computer had their own engines is read as follows: `deepgram` stays Deepgram on both, the phone-recogniser switch becomes the phone's Built-in, and the retired `local` / `gemini` / `openai` transcribers become Whisper.

### Dictation mode

The composer mic can be left open. A plain click or tap is ordinary dictation; right-click it on web/desktop, or long-press it on mobile, and a small menu offers **Keep dictating** and **Voice settings**, which opens the Voice page of Settings. Chosen, the mic stays listening: the user keeps talking, and each time they finish what they were saying it is transcribed and sent as its own message, then the mic carries on listening for the next thing. It is dictation, not a call — nothing speaks back and no agent voice is involved — but it can sit open in the background so the user can talk message after message without returning to the composer.

- **Cutting utterances.** The surface listens to its own microphone capture and cuts it into utterances: speech begins on the first loud frame (a little audio from before it is kept so a soft start is not clipped). A blip shorter than about 0.3 seconds is not an utterance and is dropped. An utterance that runs two minutes without a pause is cut there anyway. Silence alone never sends anything. Timing is counted in audio samples, not clock time, so the same audio always cuts the same way.
- **Knowing when the speaker has finished.** A pause is not the end of a thought, so a fixed silence either cuts people off mid-sentence or makes every message wait. With **Detect when I've finished** on (the default), each 0.7-second pause after speech sends the utterance so far to `POST /api/voice/turn-check`; the server relays it to the host (`patch.voice.turn_check_request`), which runs Smart Turn (pipecat-ai/smart-turn v3.2, BSD-2, shipped in the host artifact as `smart_turn.onnx`) on its last eight seconds and answers with the probability the speaker has finished. At 0.5 or more the utterance ends there and is sent; below it the mic keeps listening and the next pause asks again. A verdict that arrives after speech has resumed is ignored, so it can never cut a sentence that carried on. Whatever the model says, a long silence — **Send anyway after a pause of**, 10 seconds by default (2, 3, 5, 8, 10 or 15 s in Settings → Dictation → When to send; any value from 1 to 30 s through `patch settings set dictation-pause`) — ends the utterance. With detection off, that pause alone decides. Both are shared settings, so every surface behaves the same way.
- **Sending.** Each utterance is uploaded and transcribed exactly as a tap-dictation clip is (§ Dictation into the composer), strictly in the order spoken, and its text is sent as a message. Anything already typed in the composer leads the transcript, joined by a single space, as with a voice note. A transcript that is empty sends nothing. If the message cannot be sent, the words are put in the input and the failure shown.
- **Not mistaking noise for speech.** Speech models invent text from silence and steady noise ("Thank you.", "Thanks for watching", "[BLANK_AUDIO]"). A transcript that is only a bracketed sound tag, or only one of a short list of stock phrases over less than two seconds of actual speech, is dropped rather than sent. The same phrase spoken for longer than that is sent.
- **Leaves the scroll alone.** A message sent by dictation mode does not scroll the chat to the bottom, as a message the user sends themselves does (spec/14 § Main chat panel): they may be reading a reply. If they were already following the latest message, it stays followed.
- **Live preview.** While an utterance is being spoken its interim words show greyed in the input, as in tap-dictation (§ Dictation into the composer), so the speaker can see what is being captured; they clear when the utterance ends and the message is sent. A preview failure is shown and never ends the mode.
- **Status and ending.** While it is open the composer shows `Dictating` (on web/desktop `Dictating…`), changing to a sending state while a transcript is pending, and the mic reads as active. Clicking or tapping the mic, `esc` on web/desktop, the clear control on mobile, or leaving the chat ends it and releases the microphone; whatever was said but not yet cut into an utterance is dropped. It cannot be started while a tap-dictation or a voice note is in progress.
- **Failures are shown.** A microphone that cannot open, a failed transcription, a failed turn check (a host without the model, or one too old to answer within ten seconds) and a refused backend each surface as an error and are never silent; none of them ends the mode. A failed turn check leaves that utterance to the long pause.

## Overlay surfaces — placement summary

The same overlay vocabulary applies wherever voice is initiated:

| Initiated from                                       | Overlay                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------- |
| Sidebar row mic button (web)                         | Voice-note overlay                                         |
| Long-press chat row (mobile)                         | Voice-note overlay                                         |
| Menu-bar global hotkey                               | Voice-note overlay (target = Manager)                      |
| Menu-bar dropdown mic icon on Manager row            | Voice-note overlay (target = Manager)                      |
| Menu-bar dropdown phone icon on Manager row          | Voice bar in `call` (target = Manager)                     |
| Chat-header voice control                            | Voice bar in `call` (target = current chat)                |
| Composer mic (mobile or web/desktop chat)            | None — dictation lands in the composer input               |
| Chat-detail phone icon (mobile)                      | Call bar docked in that chat (target = current chat)       |
| Call button with call mode `direct` (any surface)    | Call bar in `call`, direct (target = current chat)         |
| Hands-free control (web sidebar, mobile chat detail) | Voice bar (mobile: call bar) in `hands-free` (Manager)     |
| Long-press the bottom Voice tab (mobile)             | Voice-note overlay (target = Manager)                      |
| Agent-initiated incoming call (Manager)              | Incoming-call banner → on accept, the voice bar / call bar |

## End-to-end voice transport

The host STT/TTS engine above is shared, but the surface→host transport differs by gesture and by surface. Both legs are defined here so the full path is unambiguous.

### Voice note (single utterance)

- Every surface records the clip locally and commits it as ONE upload to `POST /api/voice/note` on the gesture end. The server hands it to the chat's host, which runs Whisper once over the whole clip and injects exactly one user turn tagged `[voice • <surfaceKind>]`; cancelling discards the clip without transcribing it. Nothing is streamed, so no interim transcript exists for a note; the overlay shows input level (web/desktop) or a running timer (mobile) instead (§ 1. Voice note).
- The upload path is chosen over a streamed one because a note must survive the gesture that is hardest to serve: a tap-and-release shorter than a socket takes to open. With the audio buffered locally there is no round trip on the critical path and no way for a fast note to end up empty. A failed record or upload is surfaced to the user, so a dropped note is visible.

### Voice call (sustained)

- All surfaces get a one-shot token from `POST /api/voice/token`, where the server mints it, open the audio WSS, exchange `audio.session_start`, then stream PCM16 both directions (`audio.pcm16` up, `audio.tts_chunk` down) alongside `audio.transcript_*`, `audio.barge_in`, and `audio.session_end`.
- On mobile the PCM transport is native (`expo-av` alone cannot stream PCM): the up leg is `PatchVoiceMic` (an `AudioRecord` PCM16 tap) and the down leg is `PatchVoiceTts` (an `AudioTrack` streaming sink that plays the host's 24 kHz PCM as it arrives, so the user hears the reply — barge-in flushes it). The same two modules carry every backend: a hosted engine's audio arrives as the same 24 kHz PCM on the same socket. If either native module can't init, the call is torn down with a surfaced error. Mobile voice calls also take Android `AUDIOFOCUS_GAIN` (full, not duck) through a native audio-focus module, since `expo-av` only offers ducking.

## Cross-refs

- Voice device (same engine, different hardware): `16-voice-device.md`
- Notification-via-voice channel routing: `09-notifications.md`
- Manager / speakers thread role: `06-threads-manager-speakers.md`
- Focused-session state (`chat_state`): `04-chats-and-folders.md`
- Host sizing for concurrent voice sessions: `11-deployment.md`
