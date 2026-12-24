# Voice devices

A voice device is anything that listens for the user and plays Patch's reply: a smart speaker, a Raspberry Pi with a microphone, an ESP32 board. Patch does all the intelligence. A device streams the user's voice up, plays the audio that comes back, and shows what the session is doing. It never knows which agent answers or where that agent runs.

Patch's side is one endpoint on the server, described here. Device firmware lives outside Patch. The reference device is the Home Assistant Voice Preview Edition running the firmware in [patch-hq/patch-voice-pe](https://github.com/patch-hq/patch-voice-pe), which has its own releases, setup page and updates.

## Setting a device up

In Settings → Voice calls → Voice devices (on the web, the desktop app and the Android app), Add device asks for a name and creates a long-lived device token, shown once. The new device is in the list at once, marked **Waiting for device**, and a Connect step names what it needs: **Open the setup page**, the **Server address** (the server's public address when it has one, else the one the app reached it by; a phone that reaches the server only through the relay has none to give a device and says so) and the **Token**, each with Copy, then **Done**. It turns **Online** when it connects, and **Offline** when it is not connected. The device is given two things: the server's address and that token. The device keeps them and needs nothing else, so it works on any network. A screen is added the same way from Settings → Devices → Screens (`POST /api/devices` with `kind: "voice-device"` or `"screen"`).

The token is a surface credential of kind `voice-device` (or `screen`) with no expiry. A screen's token is also accepted by the account's own API and socket (it lists chats, calls and dictates as a surface of the account); a voice device's reaches only its own endpoints. Revoking the device in its list ends it: the server refuses the token from then on and closes its open connection and calls at once. A device that connects again replaces its earlier connection, which is closed with code 4409 (`replaced`); a screen takes that as final and stays closed, so two copies of one screen never fight over it.

## Connection model

```
device ──control WSS──▶ server /device/control      (persistent)
       ──audio WSS────▶ server /audio/<sessionId>   (per conversation)
                          │
                          └── relayed to the host that owns the target chat
```

The device opens both connections to the server, over TLS. On a wake the server opens the session itself: it picks the target chat, checks that an online host owns it, mints the voice token and records which host the session belongs to. The audio WSS is then relayed to that host exactly as app voice sessions are (`07-voice-app.md`, `03-wire-protocol.md` § Audio relay over the host link). Speech recognition and speech run on that host.

Every device's wake-word conversations go to the Manager. If no online host owns it, the server answers the wake with an `error` frame saying so and opens nothing.

## Control WSS

`wss://<server>/device/control`, with `Authorization: Bearer <device token>`. JSON frames.

```
device → server
  { type: "hello", deviceId, fwVersion, muted }   first frame; deviceId must be the token's own
  { type: "wake_detected" }                       start a conversation
  { type: "session_end", reason }                 "vad-timeout" | "user-button" | "agent-finished"
  { type: "mute_changed", muted }
  { type: "diag_result", requestId, ok, output, audio?, more }   § Diagnostics

server → device
  { type: "session_start", sessionId, voiceToken, accountId, chatId,
                           conversational, followupMs? }
  { type: "error", message }
  { type: "diag", requestId, command, audio?, more? }             § Diagnostics
```

A bad or revoked token, or a `hello` naming a different device, closes the socket with code 4401. A server that failed while checking the token closes it 4401 `auth error` instead, which is not a refusal: the device keeps its token and dials again.

`followupMs` is how long the device stays open for a follow-up after a reply, in milliseconds. Patch decides it (5000); a device that gets none uses its own default.

## Audio WSS

`wss://<server>/audio/<sessionId>`, one socket per session: a second is refused (`07-voice-app.md` § Reaching a non-Manager host's audio WSS). The first frame is `audio.session_start` with the `voiceToken`, `accountId`, `chatId` from `session_start`, `surfaceKind: "device"`, the device's `deviceId` and `role: "voice-device-conv"`. After that:

- Device → Patch: binary PCM16 mono at 16 kHz, about 20 ms per frame.
- Patch → device: binary PCM16 mono at 48 kHz (the reply), and JSON events:
  - `audio.state` with `state` one of `listening`, `transcribing`, `thinking`, `speaking`
  - `audio.transcript_final` once the user's words are in (`addressed: false` when Patch decided they weren't for it)
  - `audio.tts_chunk` when reply audio starts, `audio.tts_end` when it is complete
  - `audio.barge_in` when the user has spoken over the reply (below)
  - `audio.error`. A frame carrying a field Patch no longer accepts (a device on an older protocol) is answered with `audio.error` code `client_too_old` and a close with code 4426, `client too old, update`; the device shows a distinct LED state and checks for a firmware update at once.

Patch normalises reply audio to near full scale, whichever engine made it, and paces it: every engine makes speech faster than it plays, and the device's buffer holds about three seconds and drops what overflows it, so the host sends reply audio in 40 ms frames no more than 1.5 s ahead of playback, with `audio.tts_chunk` and `audio.tts_end` in order with the audio they describe. How loud it plays and how it is shown are the device's business. Interruption is not: see below.

## Interrupting a reply

The device keeps streaming its microphone for the whole of a reply. It relies on the XMOS audio chip's echo cancellation to remove its own voice from the mic, and sends the mic turned down while it plays (the device's own setting, so the user is still heard over it). Patch runs no echo cancelling of its own.

Patch decides that the user is speaking over the reply, the same way it does for an app: the voice agent's own detection on OpenAI, Gemini Live and ElevenLabs Agents, and the host's VAD in a host-speech conversation (`07-voice-app.md` § Barge-in). It then sends `audio.barge_in`. The device stops playing at once, drops everything it has buffered, shows listening and keeps the session open: the user's words are already on their way up, and nothing reconnects. The chat records the cut as `07-voice-app.md` § Barge-in describes.

The wake word and the button also interrupt a reply, since the device hears them itself: it ends the session and opens a fresh one straight away to listen.

## Diagnostics

The account owner can run a diagnostic command on a connected voice device without touching it: `POST /api/devices/:id/diag` with `{ command }`. The server sends `diag` on the device's control socket and answers with what the device sends back: `{ ok, output }`, and for a capture `audio` (`format: "pcm_s16le"`, `sampleRate: 16000`, `base64`). An unknown or refused command is `422` with the device's words, a device that is not connected `409 device_offline`, one that does not answer in time (the measurement the command asks for plus 20 seconds) `504 device_timeout`. Only the account's own app surfaces may call it; a screen's or a device's token is refused, since it reaches the device's microphone.

The commands are the device's USB console lines, minus those that change what it is set up with (a new server, token or Wi-Fi stays on the cable). The reference firmware's:

- `info`: firmware, mute, volume, link, and the microphone settings below.
- `logs [bytes]`: the end of the device's own log.
- `miclevel [ms] [wake|uplink]`: the microphone's level (RMS and peak in dBFS, clipped samples) as the wake word or the uplink takes it, and any wakes in that time. `capture` is the same and also returns the audio (15 s at most).
- `wakes [reset]`: wake-word detections and the highest probability since the last reset.
- `wakemode count|session`: in `count` a wake is counted and opens nothing, for a study; it returns to `session` by itself after 30 minutes.
- `wakecutoff <1-255>`, `micch wake|uplink <0|1>`, `micshift wake|uplink <12-20>`, `xmos <ch0> <ch1>`: the wake word's threshold, which of the XMOS chip's two processed channels each consumer takes, its gain (a shift of 16 is unity, each step less +6 dB) and the chip's pipeline stages. These last until the device restarts; the shipped defaults are the firmware's.
- `inject [wake|uplink|both] [gain_db] [capture]`: mix a clip sent with the command (`audio` in the request, base64 PCM16 16 kHz mono, 15 s at most; the server sends it to the device in chunks of `diag` frames carrying `audio` and `more`) into the microphone as the wake word and/or the uplink take it, on top of what the microphone hears; it reports any wakes, and with `capture` returns the uplink meanwhile. It is how a conversation or a mic study is run with nobody near the device.
- `wake`: as if the wake word were heard (a real conversation with the Manager). `update-check`: look for new firmware now.

## Firmware updates

A device checks the firmware's latest release every six hours and installs anything newer; that stays as the backstop. The server also follows the release feed itself (every ten minutes). When a new release is published it sends the `update-check` diagnostic to every connected voice device, so they look at once. The first time a server looks it only records the current release and nudges nothing. A device that is offline gets the release from its own check when it is next on. A device installs only when no conversation is open: while one is, it retries every minute, and while it installs it ignores the wake word and button, since the install ends in a restart. The device's firmware version (from its `hello`) is shown in Settings → Voice devices while it is connected.

## A conversation

1. The device hears its wake word (or a button) and sends `wake_detected`.
2. It opens the audio WSS from `session_start` and streams the microphone.
3. Patch transcribes each utterance, posts it into the target chat tagged `[voice • device:<deviceId>]`, and speaks the reply.
4. Whenever the session is quiet (Patch reports `listening` after a reply, after words that were not for Patch, after a turn that said nothing, or when the session first opens) the device waits `followupMs` once the last of any reply has played. Patch's state is what says whether the user is speaking: every engine reports `transcribing` as soon as the user starts, which stops the wait, and `thinking` or `speaking` keep it stopped; the next `listening` starts it afresh. The device does not judge speech from its own microphone, so a slow answer or a noisy room never reopens it. If the wait runs out, the device sends `session_end` and goes back to waiting for its wake word. A session never stays open listening for want of a reply.

   Words said while Patch is still thinking are the next part of the turn, not an interruption: they cut nothing the device can hear, so Patch sends no `audio.barge_in` or `audio.tts_end` for them and never reports `listening` in between.

The target chat is persistent, so everything said by voice is there in text afterwards.

## Answering engines

A device has no setting of its own: it is answered the way the account's calls are (`callMode`, `07-voice-app.md` § Two kinds of call). With the voice agent it runs the account's voice agent; with the chat's agent it is answered directly, with speech on the chat's host: speech to text is the account's speech-to-text engine and the reply is read with the account's speech engine (`07-voice-app.md` § Speech engines for everything outside a call). The device is unaffected by the choice: it streams the same audio either way.

The voice agent (OpenAI, Gemini, ElevenLabs) answers the device itself and passes real work to the Manager, so a reply does not wait for a Manager turn. OpenAI is the fastest of the three for a device: its session is ready in about a second, where ElevenLabs creates an agent per conversation and Gemini waits seconds for the end of speech.

## Who is speaking

A voice profile is a person Patch recognises by voice (`voiceProfiles` in the shared settings, at most 20): a name, an access level, a prompt of their own, and a voiceprint. A voiceprint is the mean speaker embedding of the person's samples: 256 numbers from WeSpeaker's ResNet34 model, run by sherpa-onnx on the host, which sit close together for the same voice. A match needs a cosine similarity of at least `voiceMatchThreshold` and a lead of 0.05 over the next profile; otherwise the speaker is not recognised. Settings offers it as three levels, Relaxed (0.65), Normal (0.75, the default) and Strict (0.85), with an **Advanced** disclosure showing the exact cut-off as a percentage that can be set from 50% to 99%. The default leans strict because a wrong match hands a stranger someone else's access, where a missed one only treats a person as a guest until they speak again. Measured on synthetic voices, which sit closer together than real people: the same voice scores 0.92 or more across sentences, different voices up to 0.83. Recent voices show each one's score and who it matched (or No match), so the level can be chosen from what the devices actually hear.

| Access                   | The voice                                          | The agent and tools                                                                                                                          |
| ------------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner                    | Has the chat's start context, look back and pushes | Every tool; hand-offs go through, headed `[Spoken by <name>, the account's owner.]` when recognised; a spoken yes or no answers a permission |
| Household                | No chat history                                    | Hand-offs, asking where one stands (without the chat's last message), timers and hang up                                                     |
| Guest, or not recognised | No chat history                                    | Timers and hang up                                                                                                                           |

Each person has a prompt of their own, edited in Settings → Voice calls → Who is speaking as Default or Custom like the other prompts. Blank is the default for their access level: a short neutral line naming them (owner, household) or the guest prompt (guest). The guest prompt is itself a prompt (`voice.guest`, Default or Custom there too); it is what the voice is told about anyone it does not recognise. The voice's instructions are put together in this order: the voice instructions, the speaking-aloud prompt, what the speaker's access allows (fixed by the host, whatever the prompt says), the speaker's prompt, the tone, then the start context. The speaker's prompt is the voice's alone: a hand-off to the agent names the person and their access, not the prompt. On a call from an app the speaker is the person signed in, the account's owner, so the owner profile's prompt follows the voice instructions on every provider; with no owner profile nothing is added. The same tools are available whoever speaks, as their access level allows.

**The rule.** Anyone near a voice device or a screen can speak into it, so on one a speaker is a guest unless recognised by voice, or unless the owner has turned on **Trust everyone who speaks to it** for that device. The switch is per device (`voiceTrustedDevices` in the shared settings, by surface id), off by default, offered while the device is being set up and on its row afterwards (Settings → Voice calls → Voice devices, and Settings → Devices → Screens, on the web, the desktop app and the Android app). Trust makes an unrecognised voice the owner; someone recognised still has their own access. A person on their own phone or computer is signed in as the account's owner and is never a guest. A device set up before this rule is not trusted: until a voice is enrolled or the switch is turned on, it takes timers and nothing else, and says why when asked for more.

**Which sessions are shared.** A voice device's, and a screen's calls and hands-free. A screen calls as an app does, so the server marks its voice token (`shared`, for a host on protocol 21 or later). A screen's dictation is not judged: whoever touches the screen starts it, reads the words and sends them. On the app surfaces the server cannot tell a screen apart from a person's own for a host older than that, which judges nobody. A one-way call also sends with no press, so it is made only on a screen that trusts everyone (§ Screens).

**One verdict.** The host judges who is speaking in one place for every engine, and what a speaker may not have is refused there in code, not left to the prompt: tool calls, a waiting permission, the chat's context and pushes. A turn passed to the agent carries the verdict (`speaker` on its `voice-device` or `voice-app` source) and says it in the tag the agent reads: `[voice • device:<id> • speaker: <name>, <access>]`, `speaker: not identified, trusted device` or `speaker: not identified, guest`. Where the chat's agent answers the device itself (call mode Direct), a guest's words are not passed on at all: the device says it does not know who is speaking and how the owner can change that. A tool call arrives after its reply was asked for, so it is judged by the lower of the access of whoever the reply was asked for and of whoever spoke last. A limit: a stranger’s words stay in the conversation the voice hears, so they can still influence a later reply the owner asks for. Access is judged by who asked, not by whose words swayed the model.

**Recognising speakers** applies when the account has at least one profile with a voiceprint, the host has the speaker model (the `speaker` component, `02-host.md` § Optional components), and the device runs on OpenAI or is answered by the chat's agent directly. A screen's OpenAI call is relayed through its host rather than opened by the screen, so the host hears who is speaking. On OpenAI:

- The session starts treating the speaker as not recognised.
- One reply at a time: a reply asked for while another is still going (a hand-off's answer being spoken) follows it.
- The provider's VAD no longer answers by itself. When an utterance ends, the host cuts it from its own copy of the microphone, takes its voiceprint (on a worker thread, 70–200 ms), settles who it was, updates the session's instructions and tools if the speaker changed, and only then asks for the reply.
- An utterance under a second ("yes", "thanks") is too short to tell. The conversation stays where it was, but on a device that is not trusted those words act for nobody: no hand-off and no permission answer. If a voiceprint cannot be taken, nobody is recognised.
- What the speaker said is written into the chat as `<name>: <words>`, or `Unrecognised voice: <words>`.

On Gemini, ElevenLabs and the Local agent the profiles are not applied, so a shared device acts for its speakers only when trusted; the host logs so for each session and Settings shows the match setting as `Not used with <engine>` in place of the levels.

Every utterance on a device (with or without profiles) leaves its voiceprint and words in the host's recent voices, the last 20 in memory, so the user can enrol a person from what a device actually heard. Settings → Voice calls → Who is speaking adds people, sets their access and notes, and builds a voiceprint from either a sample recorded in the browser (8 s) or a recent voice ("This is Eleanor"); the Android app adds people and sets their access and prompts, and records on the computer. Each sample is folded into the running mean (`addVoiceSample`). The voiceprints are computed on the Manager's home host (`03-wire-protocol.md` § Voiceprints).

## Announcements

`patch_speak` and `patch_notify(channel: 'speakers')` are spoken on a connected device (`09-notifications.md` § speakers). The server opens a session on the chosen device for the calling chat, with `conversational: false`, and asks that chat's host to speak the message as soon as the device joins. The device then behaves as after any reply: it stays open for the follow-up window. With no device reachable, the notify is pushed instead. `patch_call` rings the app surfaces only, never a voice device.

## Timers and alarms

The voice has `set_timer`, `list_timers`, `update_timer` (pause, resume, add or take off time, set the time left, rename) and `cancel_timer`; every chat's agent has the same four as Patch MCP tools (`patch_set_timer`, `patch_list_timers`, `patch_update_timer`, `patch_cancel_timer`, `06-threads-manager-speakers.md` § Cross-chat tools), governed by the Timers group's Agent switch (`07-voice-app.md` § Voice tools). The state is Patch's, held on the server (`timers.json` in its data directory), not in the voice session or the chat: a conversation ends seconds after "set a timer", and the timer outlives it and a server restart. There is one implementation: a host's voice tool and agent tool both ask the server over the host link (`timers.request` / `timers.response`, actions `set`, `update`, `cancel`, `list`), and the apps' controls ask the same store over `POST /api/timers`. The answer is a sentence: the voice says it, the agent reads it, an app shows a refusal as an error.

- A timer is `seconds` from now; an alarm is a wall-clock time (London local for the voice; an ISO time with its offset for an agent). Each has an optional label and remembers the device that set it, if one did.
- `update` takes any of `paused` (true pauses, false resumes), `addSeconds`, `setSeconds` and a new `label`. A paused timer holds its time (`leftMs`) and does not go off; it is kept across a restart still paused. A timer that is ringing cannot be updated (cancel it); an alarm is for a clock time, so it can only be renamed.
- "How are my timers" is `list_timers`, which only reads. Naming a timer by label or id picks it; an ambiguous name is reported back, never guessed.
- Every connected device gets a `timers` control frame on connect and after each change: the timers with `endsAt` (and `serverNow`, so the device can convert to its own clock), `leftMs` while paused, and whether it set each (`own`). The device draws the ring from it: the countdown and its colours for its own timers, and the alarm sound when one is `ringing`.
- A ringing timer sounds on the device that set it, or on every connected device when the setter is offline. The device sends `timer_stopped` when the user stops it (button or voice); nobody stopping it silences it after ten minutes.
- Apps and displays receive `timers.changed` on the surface socket with every live timer (`running`, `paused` or `ringing`), in the greeting and after each change. The web app (and so the desktop app) and the Android app show them in a bar under the top of the shell, each counting down from `endsAt`, with pause, resume and cancel; a ringing one reads Done with a Stop control. The web and desktop app also sound an alarm until it is stopped while their window is visible. A hidden desktop window cannot be trusted to run the page's timers, so then the desktop shell's main process rings it instead: the page hands it every change in the timers (`timersChanged`), and it raises a native notification with the timer sound and a Stop button, again every ten seconds while the timer keeps ringing, and takes it and its sound down when the timer stops. Stop goes back to the page, which cancels the timer. A visible window is rung by the page and a hidden one by the shell, never both, and the Notifications master switch silences the native ring. A phone holds no live connection when put away, so when a timer goes off the server also pushes it to every phone (`data.kind = 'timer'`). A phone that rings timers natively rings it until it is stopped, and the server tells it when the timer stops ringing anywhere (`timer_ended`); an older phone shows it once on the timer channel (`09-notifications.md` § Notification sounds). Either way the phone takes that notification down once the timer stops ringing, wherever it was stopped.

## Screens

A screen is a display that shows what Patch puts on it, and where it has a microphone and its own connection (a tablet, a browser) is also somewhere to talk to Patch: list the chats, call the Manager or a chat, and dictate into one. A spare monitor or a TV is display only. It is a device like a voice device (same registry, same control WSS, same revocation), of surface kind `screen`, and it runs Patch's display page, `/app/screen.html`. The page is opened at an address that carries the token in its fragment (`screenAddress`). Anyone can send someone a link, so the page does not keep a token it does not already hold until the person at the screen confirms (`Set up this screen?`, or `Replace the screen set up here?` when one is already set up); declining leaves the screen as it was. A token for the screen already set up here is not asked about and not kept: the Patch app opens its display with the token it was first given, while the page's own copy has since been bound to the device (spec/10 § Renewal), and the page's copy wins. It takes the token out of the address at once, keeps a confirmed one in local storage and connects to `/device/control` with the token as a second WebSocket subprotocol after `patch.device` (a browser cannot set the `Authorization` header). It sends `hello` like any device. It is never offered a wake, a session or an announcement (a screen that sends `wake_detected` is told so).

**What a screen is told.** On connect and after each change, `screen` (its pages in the order they were shown, `focus`, the page shown last, and its glance cards) and `timers` (every timer, and a ringing one rings on every screen, not only on the device that set it). It sends `screen_dismissed` when the user closes a page and `timer_stopped` when they stop or close a timer; "+1 min", Pause and "+2 min" go to `POST /api/timers` with the same token (an alarm that is ringing cannot be changed, so "+2 min" stops it and sets a new one with its name).

**What Patch keeps.** The server keeps each screen's pages (`screens.json`, written atomically; a corrupt file stops the server), so a screen that reloads, loses its network or outlives a restart comes back showing the same. A page is a title (its tab, 60 characters), HTML (1,000,000 characters at most), and whether it is `fullscreen`; a screen shows at most 8. A page shown to an offline screen is kept for when it returns, and the answer says so.

**Tools.** Every chat's agent and the voice have four tools (the Screens group; Voice and Agent switches, `07-voice-app.md` § Voice tools): `list_screens` (each screen, whether it is online and what it shows), `show_on_screen` (screen, title, html, fullscreen; returns the page id), `update_screen` (screen, page, then any of title, html, fullscreen) and `remove_from_screen` (screen, page). On the agent's MCP server they are `patch_list_screens`, `patch_show_on_screen`, `patch_update_screen` and `patch_remove_from_screen`. Like the timer tools, they ask the server over the host link (`screens.request` / `screens.response`) and the answer is a sentence. A screen is named by its name or id, a page by its title or id; with one screen or one page the name can be left out, and an ambiguous one is reported back, never guessed.

**Layouts** (the page draws them; the agent never does). Buttons are icons, named for screen readers by the words used here; one keeps its word where the icon alone would be unclear:

- Nothing showing and no timer (idle): the time very large in Fraunces with the full date, the glance cards under it, a quiet pill with a phone and `Patch` that calls the Manager, and a `Chats` tab on the right edge carrying the count of chats that are working or waiting on the user.
- Nothing showing and one timer: the timer fills the screen (its name, a ring with the time left and "of 10 min", +1 min, Pause or Resume, Cancel). With several timers and no page the clock stays, smaller, with the timers in a row under the date; tapping one opens it. A call under way with a chat that is not showing is in that row too.
- A page showing: its tab (and any others) in the top row, each closable, a chats button with the count at the right, and the active page in a plain box with the rest of the screen. The chats button goes back to the chat last open. The chat list offers the call to Patch, except while a call or one-way call is under way. A `fullscreen` page has no tabs or frame, only a small close button, and each timer is a bubble over it that can be dragged anywhere and closed. A page newly brought to the front comes forward over an open chat.
- The bar: on everything but the clock, the alarm and a `fullscreen` page, the timers sit in the top row between the name of what is showing and its button, soonest first (in portrait, a slim row of their own sharing the width). Tapping one opens it with its controls and Back. A call or one-way call on a chat that is not showing is in the bar too, and tapping it goes back to that chat.
- A timer ringing: the alarm screen, a bell inside a pulsing ring, the timer's name large under it, Snooze (a clock and `5 min`) and Stop, and a tone until it is stopped (a browser keeps a page silent until it has been touched, and the screen says so).
- Chats (the edge tab): the chats in three groups, **Waiting on you** first (a failed chat is here too) as cards with Open, then **Working**, then a compact list of every idle chat, most recent first, each with its real state and the age of its last activity. `Clock` returns.
- One chat (Open, or a row): its name, `Working` while it is, a button to the page behind it when one is showing, and its thread in large text (each run of tool calls is one line). The thread scrolls, loading what came before as the reader nears the top; it keeps to the newest line until scrolled up, and **Latest** returns. Beside the thread in landscape and at its foot in portrait, each with its icon, **Call**, **One-way call** and **Dictate**.
- A one-way call: the user talks and the chat answers in text, with nothing spoken. The microphone stays open; two seconds after the last new word, what was said goes to the chat as a message, and the next words are already being recorded. **Mute** and **End**. It runs on the dictation engine, and ends itself after ten minutes with nothing said. It sends with no press, so it needs a screen that trusts everyone (§ Who is speaking): on any other the microphone does not open, and the screen says why. The screen marks each of these messages as heard rather than sent; the server refuses one from a screen it does not trust, and records on the others that a trusted device heard it.
- Dictating: the live words as the account's dictation engine for this device hears them, a timer, **Cancel** and **Send**. Send waits for the final words, then sends them to that chat as a message. Nothing is sent but by Send; Cancel drops it. An engine the page cannot run (Parakeet on this computer) is refused by name.
- On a call to the chat that is open, the thread stays, with the words being heard, the cost, the timer, **Mute** and **End** at its foot. A call with no chat or page open has the whole screen: the live transcript is the hero (the chat's streaming turns, the reply growing as it is spoken, then the words being heard), under a thin header with who, the cost and the timer, and **Mute** and **End**. A call dropped and redialling says so in the header.

**Day and night.** Light from 07:00 to 19:00 and dark from 19:00 to 07:00 by the screen's own clock. `?theme=day` or `?theme=night` forces one. In the Android app the app's own colour scheme follows the same hours while the display is up, so the status and navigation bars match the page; leaving the display gives the scheme back to the OS.

**The page box.** The page is the agent's own HTML in a sandboxed frame (the one sandbox all agent content gets, `14-design-web.md` § Viewing files): it runs its own script, but in an opaque origin, so it cannot reach the display's token or Patch. The display page is served with its own Content-Security-Policy, which the frame inherits: scripts and styles inline, images and media from anywhere, requests over `https:`. Timers and the clock are drawn by Patch over the page, so a page never draws them.

**What a page remembers.** Whatever the user ticks, picks or types on a page (its checkboxes, radios, selects and text fields) is kept without the page or its agent doing anything. The display puts a small script ahead of the page that names each control by its label, sends every change as `screen_state` (16,000 characters at most) and sets the controls again whenever the page is drawn, firing `change` so the page's own script follows. Only what the user touched is kept, so an update can still change the rest. The server keeps it per page (`screen-states.json`; an unreadable file is logged and starts empty) and hands it back in the `screen` frame's `states`, so ticks survive an update, a reload or a restart. `list_screens` tells an agent what the user has set on each page and when. A tick wakes no chat. A page that keeps things itself in `localStorage` gets one from the same script, its values held beside the ticks.

**An artifact on a screen.** An artifact a chat published (`14-design-web.md` § Artifacts) is a card in that chat's thread on the display. Tapping it opens the artifact in the page box under the usual top row, from its own URL, so it is the same page with the same saved state as on the phone or computer; Back returns to the chat, and publishing it again redraws it. The chat's page button opens the artifact it published last. A Pad is not listed: it is edited in the app. A page an agent puts up with `show_on_screen` is a separate copy with its own state.

## Glance cards

A glance card is a small note an agent or a scheduled job puts on idle screens: a weekly job that knows bin day leaves "Bins out tonight" on Thursday evening and the user dismisses it. It is one of the Screens tools, not a second mechanism: the cards are kept in the same store as the pages (`screens.json`, same atomic write), told to screens over the same control socket and drawn by the same display page.

A card is `text` (120 characters), an optional `detail` (a short line under it, 300 characters), an optional `until` (when the server drops it) and optionally the screens it is for (default every screen). It belongs to the account, not to a screen: dismissing it anywhere (tapping it on a screen, the cross in an app, `dismiss_card`) removes it everywhere. At most 20 are held.

**Tools.** The Screens group (and so its Voice and Agent switches) also holds `show_card` (text, detail, until, screens; returns the card id), `list_cards` and `dismiss_card` (card, by id or text; empty picks the only one). On the agent's MCP server they are `patch_show_card`, `patch_list_cards` and `patch_dismiss_card`, so every chat's agent has them, including the chat a job spawns: a job that knows it is bin day ends its run with `patch_show_card({ text: "Bins out tonight", until: "<Thursday 22:00 with offset>" })`. On the voice, `until` is London local like an alarm; for an agent it carries its UTC offset. The request is the same `screens.request` as the page tools (`show_card`, `list_cards`, `dismiss_card`).

**Expiry is the server's.** It wakes at the next `until`, drops what has passed and tells everyone, so a card disappears from every screen and app by itself even when no page is open; a card that expired while the server was down is dropped on start. Neither the display nor the apps time a card out.

**What a screen and an app are told.** The `screen` frame carries `cards` (those for every screen and those aimed at that screen) beside the pages; a screen sends `card_dismissed` when a card is tapped. Apps receive `cards.changed` with every card in the greeting and after each change, and dismiss with `DELETE /api/cards/:id`.

**Drawing.** On the idle layout the cards sit under the clock and weekday, each a small rounded card with a dot, the text and any detail; tapping one dismisses it. With a page showing (not full screen) the same cards are a thin strip under the page box. A timer filling the screen, the alarm, the chats and a full-screen page show no cards. The web and desktop app and the Android app show them as a line of text with a cross under the timers bar.

**On Android.** The Patch app can make a device a screen: Settings → Devices → Screens → Use this device as a screen adds it as a screen, keeps its token and from then on opens full-screen onto the display page (which asks once, on the device, before it takes the token) in a WebView (the device stays awake and follows the sensor between portrait and landscape, while the rest of the app stays portrait; Back asks before leaving; the app's own timer bar is not shown, and neither are the call strip, the call-in-progress pill or Continue from: a screen takes no part in handing a call or a position between devices). The page runs the same account layer as the app under the screen's own token (the chat list and transcripts, calls, dictation), so a call or dictation that needs a key or an engine says what is missing in the same words. The WebView is given the microphone. A call the page holds is told to the app (`patch.screen.call`, posted from the page; `@patch/wire/screen-call`), which puts up the same call notification and microphone foreground service a call on the phone has, for the call's whole life, paused included; the notification's buttons go back to the page, a tap on it brings the display forward without leaving it, and the display going away with a call on it ends the call through the server. The WebView's message channel is open to every frame in it, the agent's pages included, so the app gives the display page a random key when the display opens, set in the page's own frame only before its scripts run; the page takes it off the window and puts it in every report, and the app drops a report without it and says so. It needs the direct route to the server, since a WebView cannot use a relay. On a computer the same page opens in a browser or a window from Settings → Devices → Screens.

## TV

A TV running Google TV or Android TV is a device like a screen: same registry, same control WSS, same revocation, surface kind `tv`. It is also a screen, so everything under Screens and Glance cards works on it (a page shown on it fills it, a ringing timer rings on it) and `list_screens` lists it. What makes it a TV is the **Patch TV app** (`apps/tv`, a native Android TV app, package `dev.patchhq.tv`), which holds the control socket in a foreground service so the TV is reachable while another app is on screen, runs commands, and keeps the bedtime.

**Display.** The app draws the display page (`/app/screen.html`) in a WebView. The page opens no socket there: the app hands it each `screen` and `timers` frame and takes the page's own frames (a closed tab, a stopped timer) back, so the TV has one connection. The page's frames and the TV's token travel over a channel the app gives to the top document at the server's origin and to no other frame (`PatchTvChannel`, a WebView message listener; the token is the app's reply to the page's request), so a page an agent wrote, which is drawn in a sandboxed frame, can reach neither. A TV whose WebView cannot do that says it must be updated. The display page still accepts the interface of a TV app from before the channel (`PatchTv`) until the release after 22 Dec 2026, when it is removed. A page or a ringing timer brings the app to the front; the first frame after connecting only says what is already there.

**Tools.** One group, TV (Voice and Agent switches, `07-voice-app.md` § Voice tools): `tv_status` (the app on screen, playing or paused, the title when known), `tv_open` (an app by name, or a link; a YouTube link opens straight in the YouTube app), `tv_control` (play, pause, seek in seconds, volume 0 to 100, standby, wake), `tv_show` (a note drawn large, or a page; it is a Screens page, taken off with `remove_from_screen`) and `tv_limits` (read or change the bedtime). On an agent's server they are `patch_tv_status`, `patch_tv_open`, `patch_tv_control`, `patch_tv_show` and `patch_tv_limits`. They travel as `tv_*` actions of the same `screens.request`; the server sends the TV a `tv_command` and answers with the TV's `tv_result`, a sentence, or a refusal that says why (the TV is offline, no app has that name, nothing is playing that can be controlled).

**Bedtime.** The controls are for one person at night and nothing else: no daily limit, no per-app limit. Bedtime is a start (default 22:00) and an end (default 07:00), read in the account's time zone, held by the server (`tv.json`, atomic) and sent to the TV (`tv_config`, with the PIN as a salted PBKDF2 hash, never the PIN) on connect and after each change. The TV keeps it itself from the last config, so it holds with no network: at the start, with the TV on, it goes to standby; if it is woken until the end, a full-screen lock asks for the PIN. A night is named for the evening it began, so 02:00 belongs to the night that began at 22:00 the day before. Five wrong PINs lock the keypad for 30 seconds. The right PIN lifts the lock for that night and is told to the server (`tv_unlocked`), which keeps it. With no PIN set the lock says so and cannot be opened.

**Patch obeys the lock.** During bedtime, unless the PIN was entered on the TV that night, `tv_open` and `tv_control` play and wake are refused with the reason ("It is bedtime on the TV (22:00 to 08:00), and the PIN has not been entered on the TV tonight, so I will not do that. Someone has to enter the PIN on the TV first."). Pause, standby, volume, status and showing a note are not.

**What it needs, granted once over network ADB** (no factory reset, no device owner):

- Usage access (`GET_USAGE_STATS`): to see which app is on screen for `tv_status`.
- Display over other apps (`SYSTEM_ALERT_WINDOW`): to draw the lock over every app, and to bring a page or an alarm to the front.
- An accessibility service (`LockAccessibility`): to swallow Back and the other keys while the lock is up and draw the lock again when another window takes the screen, and to put the TV to standby (the lock-screen action, the way an app that is not the device owner can).
- Notification access (`MediaListener`, which is what "media session access" is called on Android): to read and control the playing app's media session (title, state, play, pause, seek).
- Install unknown apps (`REQUEST_INSTALL_PACKAGES`): to update itself.
- Ordinary permissions, nothing to grant: network, foreground service, run at boot, wake lock, and seeing the launchable apps (to open one by name).

**Setting one up.** Settings → Devices → TV → Add TV (web, desktop and Android) names the TV and shows, once, the commands that install the app (named as its own installer), grant the permissions above and give it the server's address and its token (`tvSetupCommands`). The app is downloaded from `/api/download/patch-tv.apk`. On the TV, once: open Settings → System → About and press the build number seven times for developer options; then Developer options → turn on USB debugging or network debugging (whichever the TCL offers); note the TV's address from Settings → Network; accept the computer's key when the TV asks; run the commands from a computer on the same network. Any app on the TV can start the setup screen, so a TV that is already set up changes its server or token only when someone agrees on the TV: it shows the server's address (scheme, host and port), with Cancel holding the focus and other apps' overlays hidden, and refuses while the bedtime lock is up. An unencrypted (`http://`) address is asked about the same way even on a first setup, saying that others on the network can read the traffic and pose as the server; a first setup over `https://` needs nothing on the TV. An update can only replace the Patch TV app itself. The PIN is set in the same section (4 to 8 digits, write-only), and so are the bedtime start and end.

**Updates.** CI builds `patch-tv-<version>.apk` signed with the phone's release key, and `tv-latest.json` (`version`, `versionCode`, `file`), which the server mirrors and serves beside `android-latest.json`. The app checks at start and every six hours, downloads what has a higher `versionCode` and installs it; Android may ask once on the TV to approve (press Update), and the app restarts itself. The last result is kept in the app's status.

## Cross-refs

- App-surface voice, the voice agent and direct calls: `07-voice-app.md`
- The Manager: `06-threads-manager-speakers.md`
- Audio relay over the host link: `03-wire-protocol.md`
- Surface credentials and revocation: `10-auth.md`
- Voiceprints over the host link: `03-wire-protocol.md` § Voiceprints
