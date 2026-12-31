# Surfaces

Client UIs that attach to chats. All surfaces speak the wire protocol (`03-wire-protocol.md`) over WebSocket to the server.

Per-surface detailed design lives in dedicated docs:

- `13-design-terminal.md` — the `patch` CLI (thin wrapper over the agent, Happy-style)
- `14-design-web.md` — web app SPA at `/app`
- `15-design-mobile.md` — Android-native (Expo/RN).

This doc covers shared surface concerns: loading, chat status, capability-gated actions, presence, editor, QR linking, lifecycle.

## Terminal (`patch` CLI)

Portable Node binary. Runs on any host the user has — it talks over WebSocket to the server, which routes to the host that owns the chat. Run on a host itself, it also reaches that host over the local socket (`17-cli.md` § Hosts and the CLI).

The commands are listed once, in `17-cli.md` § Commands: chats, hosts, jobs,
hooks, threads, surfaces, auth, the local host service, logs and diagnostics.
Host management works from any host, with each `hosts` subcommand defaulting
to the host the CLI is running on.

The TUI renders the wire event stream inline — messages, tool calls, tool results, permission prompts. Same UX feel as `claude` native; we just render events from a remote source.

## Web app

Static SPA served by the server (subpath `/app`).

- Chat list grouped by (host, folder) — projects emerge from folders, and a folder is only a project on the host it lives on, so the same path on two hosts stays two groups.
- Chat view with live message stream, files (CodeMirror — `14-design-web.md` § Files), voice button.
- Chat search by ID prefix.
- Job management UI: create/edit/delete jobs (see `08-triggers-and-jobs.md`).
- Presence heartbeat while tab is foregrounded.

## Phone app

- Android: native via Expo/React Native (matches Happy's stack for easy code reuse).
- Push notifications via Expo's push API (see `09-notifications.md`).
- Voice button per chat, Manager voice.

## Loading

Surfaces read only from the server's record (`01-server.md`). Opening a chat never waits on its host, and a host being offline never stops a chat from being read.

- Device copy. Each device keeps a local copy of its recent and active chats: the chat list entries, each chat's status, and the entries it has shown for the chats it follows. On launch the chat list and those chats render from this copy before any network call, then catch up. The copy is a read-only copy of what the server sent: what the server sends replaces it, so a chat deleted or renamed elsewhere does not survive from it. Each time the device loads the chat list from the server, it drops the entries it holds for every chat not in that list (deleted, archived or hidden elsewhere), keeping only the chats it has open; opening one of those again fetches it from the server. The copy is also bounded in size (500 chats on the phone, the 40 most recently opened in a browser). Unsent input is not part of it (`12-error-and-offline.md` § Guaranteed input delivery). A credential the server refuses ends the session: the device forgets the credential and its copies of the server's data (chat list copy, cached transcripts, feed position), keeps what the person has not sent (`12-error-and-offline.md` § Whose data it is), and the page reloads clean, so nothing the signed-out session held, such as a half-loaded chat list or an error raised before signing in, shows after the next sign-in; the sign-in screen still says why.
- Update feed. One feed per account tells the device what changed anywhere: chat list entries, statuses, and new entries for the chats it follows (`03-wire-protocol.md` § Account feed). The device copy is kept current from it. A device follows the chat it has open, its most recent chats and every chat in its copy, and tells the server each time that set changes. A chat that comes into the list while the device is connected — new, or unarchived on another device — counts as recent at once (a browser follows the 30 latest such arrivals besides the chats it holds; the phone its 30 most recently changed chats), so its entries arrive live without its being opened. A list entry the server's index sends (it carries its feed position) naming a chat active puts that chat in the list even if the device's copy of the list never had it; an entry without one (a host's replay) never adds a chat.
- Positions. A surface holds a position in each chat it shows. It asks the server for what is new since that position and for older pages before its earliest one. Live entries and history are one stream: reconnecting continues from the position, so nothing a device has shown is lost and nothing arrives twice.
- Opening a chat lands on its last screen, rendered from the device copy where it holds one and otherwise fetched from the server. Older entries load page by page as the reader scrolls up. Large tool output loads when its row is expanded.
- The chat list comes from the server's chat index, page by page (`01-server.md`). Sections the device does not hold, such as Archived, load when opened.
- Never empty while loading. A chat or list that has not yet heard from the server shows that it is loading, never an empty state, a finished state or a stale status presented as current. An empty state appears only once the server has said there is nothing. A load that has nothing to show for 8 seconds says "Still loading" with Retry, and one that failed says so with Retry (`12-error-and-offline.md` § Loading).
- Targets. The chat list and followed chats render from the device copy with no network wait; any chat's last screen renders within one second of opening; nothing a device has shown is lost on reconnect. These are required checks (`19-testing.md`).

## Chat status

The server decides each chat's status; the statuses and their allowed transitions are listed in `12-error-and-offline.md` § Chat status. A surface displays the status the server sends and stores it with its copy of the chat. It never derives a status from transcript events, connection state, timers or its own sends, and never shows an assumed one before the server's arrives. Snoozed, archived, pinned and read are user flags, drawn beside the status and never mixed into it.

- Read is the account's one mark per chat, `readSeq`: the highest agent-message seq read. The server sets it from its own newest agent message, never from what a surface has loaded, when any surface reads or unreads a chat (`POST /api/chats/read`, `/unread`, by id or query) and when a notification is logged for the chat. It travels on the chat's `chat.state` and every chat row, so every surface, a put-away phone included (by data push), shows the same unread. A chat is unread when its newest agent message is past its mark. The first start marks every chat read.
- Failed carries Continue and Retry on its newest turn (`12-error-and-offline.md` § A turn that did not finish).
- Waiting for sign-in carries a Sign in action, which works from every surface, including the device-code flow (`10-auth.md` § Signing in).
- Paused until a reset names the reset time and the behaviour the user chose for limits (`10-auth.md` § Limits).
- Failed shows its reason.
- The words are one shared helper (`@patch/wire` `chatStatusLabel`), used by the web, the phone and the CLI: `<host> is offline` and `Failed`, and `Not sent` (a held message that expired). A chat list row shows the label in place of its preview and the state's icon in place of the unread dot: a state outranks unread. A chat that is updating keeps only its spinning icon, with no label; an offline one reads `<host> is offline`. A row never explains delivery. A chat shows whether its host is away from its own status only; host presence says which hosts are connected and never what a chat is doing.

## Capabilities and provider switches

Actions that depend on the provider follow the chat's provider capabilities (`02-host.md` § Provider adapters). Edit, rewind and branch controls appear only on chats whose provider supports them natively; on any other chat they are absent, not disabled. A chat whose provider session is gone stays readable and shows that it cannot continue with the model's memory.

A provider switch, and a move to another host, starts a new chat linked to the old one (`04-chats-and-folders.md` § Provider switches, § Moving to another host). Surfaces show the linked chats as one continuing thread: the new chat opens with a divider naming the chat it continues and both models or hosts, the earlier chat ends with a divider naming the chat that continues it, and each divider opens the other chat. The new chat's first message is the visible carried-over context. The chat list shows the thread once, as its newest chat.

## Moving the server

Settings → Server shows where the server lives and a Move server action. The backend contract is `03-wire-protocol.md` § Moving the server; the flow it supports:

- Move server reads `GET /api/server-move/preflight`. An ineligible server shows its `reason` in place of the action. Eligible targets are the online hosts that can take it, each named; a machine without a host yet goes through Add host, and the new host's appearance in the list starts a normal move to it.
- At or above `largeCopyBytes` the screen shows the size before confirming and sends `confirmLargeCopy: true`.
- The progress screen draws `steps` in order with the record's `copy` bar and `hosts` count, from `server.move.progress` and `auth.ok.serverMove`. Cancel is offered while `cancellable`, and the screen says why it stops being offered once the old server has handed over.
- The connection drops while the server stops and again when it hands over. The screen keeps its last record, reconnects and reads `GET /api/server-move`; on a relayed server the same address now reaches the new machine, and the screen finishes there, with the new server's record, when every host is back (`state: done`). A `failed` or `cancelled` record is shown with its `reason` until confirmed.
- On a Mac whose own server moved away, the desktop app turns its server agent off and reconnects through the relay on its own (`11-deployment.md` § Moving the server).

## Speech engines

Every app surface reports the speech engines it can run for a direct call (`07-voice-app.md` § Direct calls) when it connects and whenever that changes: for speech to text and for text to speech, each engine with where it runs (on the device, or a cloud provider), its models and, for text to speech, its voices. On-device engines are those installed on the device (on a Mac, Parakeet and Kokoro; on a phone, Android's own recogniser and voices); cloud engines are those the account has a key for, with the models and voices the hosts read from the provider (`host.host.voiceCatalog`), or, when that list could not be read, an empty list and why. The server keeps each surface's last report, so Settings shows every linked device's engines, including a device that is offline. A surface that has never reported shows as such, not as having none.

## Handover

One rule: **a surface only changes screen while the user is not looking at it.** Picking up the phone finds it already on the chat the user was reading on the computer, drawn from what it already loaded; nothing ever moves under a hand. The server keeps one account-wide view position: the page the user is on and, in a chat, the message at the top of the viewport (absent when at the latest). Pages that exist on every surface are covered — a chat, jobs, a job, pads, a pad and settings; anything else (new chat, lifecycle screens) reports nothing.

**Reporting.** A surface sends `view_position.set {page, id?, seq?}` only when the position the user chose changes: a different page, or the scroll settling on a different message (~800 ms after it stops). Nothing is sent on a timer, for a re-render, for a resend of the same place, or for scroll the user did not do (a streaming reply growing the chat at the latest message stays "latest"). Only a surface in use reports: one the user has touched since it launched or came to the front. On leaving it (window blurred or hidden, app backgrounded) a surface sends its final position once if it differs from what it last sent.

**Server.** A set identical (page, id, seq) to the current position is ignored: no new stamp, no broadcast, no push. A real change is stamped with the sender's surface id and name and a receipt time, persisted (`<dataDir>/view-position.json`, atomic write; a corrupt file is logged and read as empty), broadcast as `view_position.updated`, and sent to every phone except the sender as a silent data push (`kind: view_position`, no title or body, nothing shown) once it has held for 3 s — moving through several chats costs one push, and each push carries the whole position so the newest one replaces any undelivered earlier one. A connecting surface is sent the current position right after `auth.ok`. Every decision is logged at info (`view-position:` set, ignored as unchanged, pushed to N phones).

**Adopting.** A surface adopts another surface's position only when (a) it is newer than anything this surface applied or authored, and (b) it arrived while the user was not using this surface — the phone backgrounded or locked, the desktop or browser window hidden or unfocused. It is then applied at once, in the background: the phone navigates and loads that chat's latest messages, so the screen is ready before it is seen. A position that arrives while the user is using the surface is never applied and never shown; the surface they are holding is the one in charge. A surface's own echo is ignored, except the first position of a fresh launch, which reopens the chat and place it closed on. That launch snapshot is for a launch without a destination: a window opened at an address that names a page (a deep link, a reload) or from a tapped notification stays on it.

- **The phone** receives positions by the silent push, handled by a background notification task that runs whether the app is backgrounded or not running. A push dated more than five minutes ahead of the phone's clock is refused, since the newest wins and it would shut out the real ones. The task stores the position (MMKV), and — when the app is alive in the background — navigates and prefetches the chat. A cold start reads the stored position before the first screen is drawn and opens straight onto it; it never draws one screen and then moves.
- **Missed move.** If the phone comes to the front and the socket then delivers a position that is newer than anything it applied, from another surface, and arrived after the user's last input here (the push never came — no signal, the task did not run), the phone does not move. It shows a small "Continue from <surface name>" chip with a 5 s countdown: tap goes there, swiping it away or letting it run out drops that position for good.
- **Web and desktop** adopt only while their window is hidden or unfocused; on coming back they are already there. A position arriving while focused is dropped. On the desktop the position lands in the group/tab layout the way any navigation does (spec/14 § Groups): a chat some group already shows has that group focused, otherwise the focused group switches to it; a page replaces the active tab. The tab layout itself is never sent.
- Adopting a chat opens it at `seq` through the same jump-to-message path as a search hit, or at the latest when `seq` is absent.

**Seeing why.** Settings → Account → Handover on the phone lists the last 30 handover decisions — received (push or socket) from which surface, applied, offered as a chip, or dropped, and why — and the number of handover pushes received today. The server log has the matching lines.

**Off switch.** Settings → Account → "Open where I left off on other devices" (shared setting `syncPosition`, default on) turns the whole handover off: no surface reports, none adopts, the server sends no pushes. Until a surface has loaded the setting it does neither (no assumed default); turning it on mid-session takes effect without a relaunch.

The phone reads where it is from the navigation container's own `state`/`ready` events (`useCurrentRoute`), never from expo-router's `usePathname`/`useGlobalSearchParams`/`useRootNavigationState` under the navigator: those re-sync the router store during render, and with the tab group's nested navigator that loops forever (the JS thread at 100% on every tab screen until the app runs out of memory).

## List view

How the chat list is shown is one choice for the account, so every surface opens on the same view: the filter (All, Unread, Ready, Working, Waiting on you, Failed), the grouping (Project, Status, Tasks) and the order of chats and of projects. The server keeps it (`<dataDir>/list-view.json`, atomic write; a corrupt file is logged and read as the default). A surface sends `list_view.set` with only what the user changed; the server merges it and answers every surface, the sender included, with the whole view as `list_view.updated`, and sends it to a connecting surface right after `auth.ok`. Each surface keeps the last view on the device, so a cold start offline opens on it, along with any change the server has not yet answered; a held change is sent once the link is back, and a server view that does not carry it yet is not applied over it. Unlike the handover, the view applies at once wherever it lands: changing it is a deliberate choice, not where the user happens to be looking. Batch is not part of it: it is the start picker of the surface it was opened on. The phone does not order by sort; it keeps the desktop's choice untouched.

## Desktop notifier

Optional small process on Mac/Linux that subscribes to `notify` events with `channel: desktop` and shows OS-native notifications. Pure surface — connects to the server like any other client, doesn't host chats.

On macOS, a notification carrying `actions` (`09-notifications.md` § Notification actions) renders its Reply field and/or action buttons using the OS notification's own reply/action support. Tapping an action or submitting a reply hands the decision to the main Patch app — the desktop shell has no WS connection of its own to answer with, and the app does, including its guaranteed-delivery retry. A delivered action updates the notification to "Sent"; one that can't be delivered updates it to "Not sent — tap to retry", keeping the typed text, and tapping it again retries the same thing. Windows/Linux show the plain toast with no actions, since the OS has no equivalent affordance.

## Menu-bar (system tray) surface

A small native menu-bar item on macOS (system-tray equivalent on Linux/Windows). Always-on, lives even when the full app is closed. Reference mock: `design/web-hi-fi-menubar.html`. Two interactions:

- Click the icon → 360px dropdown panel with: a Manager row (with phone + mic affordances for voice call / voice note), a compact list of the most-recent active chats with status badges, and a single text input that fires as a user turn into Manager.
- Global hotkey (default: `⌃ Space`, user-configurable) → opens the voice-note overlay (see `07-voice-app.md` § Overlay surfaces) targeting Manager. Press-and-hold for hold-to-talk; tap once for toggle (Superwhisper-style).

The menu-bar surface is read-mostly and write-narrow — typing and voice are both scoped to Manager. Reading transcripts of other chats requires opening the full app (clicking a row in the dropdown launches it focused on that chat).

The menu-bar process is itself a surface — it speaks the wire protocol like any other client and emits `surface.heartbeat` while open. When the dropdown is closed but the icon is still visible, no heartbeat fires (the icon is OS chrome, not focus). Voice-note overlay session counts as foregrounded.

The mobile equivalent is OS-level (persistent foreground notification + launcher long-press shortcuts) — see `15-design-mobile.md` § Mobile equivalent of the menu bar.

### Desktop packaging (Electron)

The macOS desktop app (`@patch/desktop`) wraps the web app in an Electron shell, plus the menu-bar surface above.

The app is a window onto Patch, and it carries its own screens (`11-deployment.md` § Desktop web bundle): the window loads the web UI straight from a copy on this computer, under its own fixed address `patch://app/` (nothing listens on a port, so the page's origin and the sign-in stored under it never change), and the page asks the connected server directly, and only, for data. The app serves its screens under the same Content-Security-Policy the server sends with the web app (`appCsp` in the wire), which here also names the connected server's origin for requests and sockets, pictures, media and frames, since the page's own origin is the app's. The first launch on that address carries the sign-in over from the origin the window used before, so nobody is signed out (`11-deployment.md` § Desktop web bundle). It downloads newer screens in the background as one complete, verified version and shows nothing while it does; once a version has fully arrived it runs it on Restart, or by itself when the app is idle and the account updates automatically. A server that cannot be reached leaves the app open on the data it holds, with the server-unreachable state. On its own Mac it installs and manages a
server and a host, each a separate OS service with its own lifetime, and shows
that host's status alongside every other host. See `11-deployment.md` and
`02-host.md` § Desktop app and the local host.

Only one desktop process may own a user profile. Launching another copy exits
that copy and shows the existing window, restoring it if minimised. The saved
sign-in survives duplicate launches and restarts.

#### Links from other apps

The Mac app answers for `patch://` links. `patch://new-chat?text=<url-encoded text>` opens a new
chat with the text in the composer, unsent, and `patch://chats/<id>` opens that chat, starting
Patch first when it is not running. Any app or web page can send a link, so no other page opens
this way: anything else is refused in a dialog naming it.

#### Window placement

The main window reopens where it was left: same position, same size and on the
same display, after any restart, updates included. Placement is saved when the
window moves, resizes, hides or the app quits, and restored on launch. A window
that was maximised or full-screen comes back that way.

The only fallback is a display that no longer exists: the window then opens at
the default size, centred on the primary display. On a display that is still
attached but has changed resolution, the saved size is shrunk and the position
moved just enough to fit its work area. A missing or unreadable saved
placement is the first-run state and gets the default; it is not an error.

#### Window chrome

The shell's document windows — the main window and every window from
`14-design-web.md` § New windows — have no native title bar. The app runs to
the window's top edge. The window controls stay: the bar behind them is hidden
rather than the whole frame removed, so close, minimise and zoom still work.
Dropping the frame outright would leave no way to close a window at all, since
the shell's own close gesture only hides the main window.

This is a macOS behaviour. On a platform whose window controls do not survive
hiding the bar, the windows keep their native frame.

Two things follow for the SPA, which the shell tells whether its window has a
title bar:

- The window controls float over the app's top-left with nothing behind them,
  so the top row keeps a strip clear for them: the sidebar brand row while the
  sidebar is up, and the sidebar expand control plus the chat header while it
  is collapsed — which is also how a chat opened in its own window starts. A single tab
  detached into its own window has the tab bar as its top row, which clears them
  the same way, as does the top-left pane's tab bar in a window whose sidebar
  is hidden (a chat opened in its own window inherits the opener's tabs and panes, so it can
  show one). They
  are pinned to that row's own centre-line, so the brand wordmark immediately
  right of them reads as part of the same row rather than staggered under it.
- With no title bar there is nothing left to drag the window by, so the sidebar
  brand row and the chat header are drag regions. Their controls, the folder
  crumb and the chat title opt back out, since a drag region does not pass
  clicks through to what is inside it. So does the sidebar expand control,
  which overlaps the chat header. The window folds these regions together in
  document order, each overriding what came before regardless of stacking, so
  an opted-out control that overlaps a drag region comes after it in the
  document.

The signed-out screen also keeps a full-width draggable strip at the top,
clear of its sign-in fields. A missing credential must never leave a window
immovable. Browser pages do not reserve this desktop strip.

The menu-bar popover and the voice overlay are separate: they have no title bar
and no window controls to begin with, so they reserve no strip.

Packaging invariants that must hold:

- The start-up that opens the window, tray and hotkeys always runs in a packaged app, and is gated so a test harness that imports the main module opens nothing.
- The tray template icon ships inside the packaged app; without it the tray fails on every launch.
- The app icon is a green rounded square with a cream italic "p", the web favicon's mark drawn square.
- A build that carries no update config (a local unpacked build) skips the updater without an unhandled error.
- A local unsigned build is re-signed ad hoc so Apple Silicon launches it from Finder; release builds sign with the project's signing identity (`11-deployment.md` § Desktop code signing).

#### Desktop first run

No server address is built into the app. A launch with no remembered connection opens a short setup, one question per step, each with one obvious primary action.

On a Mac, a first run opened from anywhere but Applications (Downloads, the disk image, a quarantined download macOS runs from a temporary copy) first asks "Move Patch to Applications?" on the same window, with Move and Not now. Move puts the app in /Applications, quits, and opens the moved copy, which goes on to the setup; a move that fails says why and the question stands. Not now goes on to the setup from where the app is. Every answer is stored where Settings stores it and can be changed there later; nothing is kept in a store of the setup's own.

1. Welcome to Patch, the shell's own window, because there is no server to load anything from until it is answered: two choices with icons, `Set up Patch` (Start fresh on this device) and `Add to my Patch` (I already use Patch on another device). `Set up Patch` first asks Where should your server live?: `This computer` or `Another device`, no sub-lines, with Back. Then Name this device, one field prefilled with the computer's name, the same on both paths and passed to the server as this device's name and to its host. Closing the window unanswered quits. The answer is remembered (`connection.json` in the app's data directory, 0600, sealed with the app's credential on that server, `10-auth.md` § On the desktop) and not asked again; App menu → Switch Server… forgets it and asks on the next launch. Every screen is one card centred in the window (logo, title, content, a hairline, Back on the left and the way forward on the right), with no helper text.
   - Set up Patch goes to the full-window Setting up Patch screen: the logo, a progress bar, and four steps (Start Patch, Create your account, Set up this device, Connect), each marked as the shell reports it. The work behind it never blocks the window: copying the release and the host builds runs asynchronously, so the window stays responsive throughout.
   - Another device goes to Name this device, then the Add to my Patch form titled Install on that computer. 1 Run this on it: the install command for the server (one constant in the page, no code in it) with a Copy button. 2 Paste the code it prints: it starts as the paste field, with the six boxes behind the same toggle. It submits as Add to my Patch does, so a host is always installed here and the Keep running step is asked; progress and failure are those of Add to my Patch. Nothing waits for the other computer, and there is no installing screen.
   - Add to my Patch is numbered. 1 On a device already using Patch, open Settings → Linked devices → Link a device. 2 Type the code it shows: eight characters in boxes (`XXX–XXXXX`), pasted whole or typed, with characters Patch never uses (0, O, 1, I, L) ignored; Connect is enabled at eight. The code resolves through the relay's slot directory (`10-auth.md` § Surface linking), so it works from any network and for a server with a public address as well as a relayed one, with no discovery on the local network and no step asking anyone to compare codes. `Paste a full pairing code instead` swaps the boxes for a field taking the `patch-pair://` code a server prints (`patch-server pair`) or another device shows, under the same numbered instructions. Joining always also installs a host on this computer under the name given, so there is no choice to make: agents can run here. Progress is the same screen with three steps (Add to your Patch, Set up this device, Connect).
   - A step that fails is marked on the progress screen and says in words why and what to do, never a bare code or schema message, and Try again returns to the form it came from (the name, or the code) with what was typed still in it. Older releases are served, never refused, so a pairing the server refuses as a malformed request is a bug: the step says it couldn't join and to update Patch on this computer, with the rejected fields behind `Details` rather than the server's bare "invalid body". A wrong, expired or used code, or one that no Patch is showing, says so; so does a relay or server that cannot be reached (what happened and what to check, never a bare `fetch failed`). What a machine or installer reported (a failed host install's output) is always behind `Details`, under a sentence in plain words. A code is single-use: when pairing worked and the host install after it failed, Try again keeps the credential that pairing gave and retries only the install, so it never spends the code twice or leaves a linked device nobody uses.
2. Connect a provider: one card per provider, titled by the company (Anthropic, OpenAI), every card the same shape. The sign-in buttons name what you sign into (`Sign in with Claude`, `Sign in with ChatGPT`) beside `Add API key` (`10-auth.md` § Naming), with no line spelling out which plans or keys work (`10-auth.md` § Backend credentials), and its sign-in (`10-auth.md` § Signing in). A sign-in that hands the user to a browser carries no paragraph. For Claude it shows a field labelled `Paste the code` with `Connect`, and `Open claude.ai again` (claude.ai lands signed-out people on its dashboard after sign-in, so pressing it gets them the code); for a ChatGPT device code, the code beside `Copy code` and the sign-in link. `Add API key` asks for the key under a title naming it (`Add an Anthropic API key`), with no sentence about cost. Continue is enabled once any account is connected. `Later` is a bordered button beside it; it moves on and says nothing about what that costs. While a host is installing Claude Code or Codex (`02-host.md` § Agent backends) the card says so briefly (`Installing Claude Code…`), says `Claude Code installed` for a few seconds when it has finished, and a failed install shows the installer's own reason.
3. The permission mode new chats start in (`02-host.md` § Permission mode), each mode named with a few words on what it does, said of the agent and never of one provider, since none may be connected. Bypass permissions carries its warning in its few words, drawn in the danger colour: it never asks and can delete or overwrite anything.
4. Default model: the shared default model (`01-server.md` § Settings), from the host's catalogue, by its short name only. No hand-written one-liners and no `Recommended` tag: the default, the newest Sonnet or else the top of the list, is simply preselected. Asked only once a provider is connected: with none there is nothing to choose between. It offers only the connected providers' models, so with only ChatGPT connected it lists OpenAI's. The first list is the newest model of each Claude family and the first four of any other provider; `More models` reveals the rest. A default on a provider that isn't connected is moved to the newest model that is, so what is shown chosen is what new chats use; the jobs' and the Manager's default models move to the chosen one too when theirs is on a provider that isn't connected. The list is never held in a box of its own: it extends the page, which scrolls, so every model and Continue can be reached. A catalogue that fails to load says so in a sentence, with the host's code behind Details (`12-error-and-offline.md` § Principles).
5. Notifications, only where the shell can ask the system: `When a chat finishes or needs you.` with `Later` and `Turn on`. Once asked (in this run or an earlier one, so going Back does not ask again) the step reads `Set up` with a tick, and Continue.
6. Phone, in two parts so the two codes are never on screen together to be scanned the wrong way round. `Get the phone app`: the app download's QR beside `Scan with your phone's camera, or` and a `Download for Android` button (the direct APK link), with `Later` and `I have the app`. Then `Pair your phone`: the pairing QR for this server (§ QR-code linking) beside two numbered steps (`Open Patch on your phone`, `Point it at this code`) and `Waiting for your phone`, which turns to `Phone paired` and a Done button once the phone appears among the account's devices; `Later` ends the run. Back from the pairing code returns to the download.

Every one of these steps is one card centred in the window: the logo top left and the progress dots top right, the title, the content, then a hairline above the footer, with Back on the left and the way forward on the right (`spec/plans/2026-12-01-onboarding-redesign.md` § Design principles). Padding is 32/36px, 20px between blocks, and no text under 14px. On a phone-width window the card fills the screen without its border. The steps are listed in one place in `WelcomeRoute` (`welcomeSlots`), so a step is added by naming it there.

The shell opens the app's own pages with `?machine=local` when this computer runs the server and `?machine=joined` when it joined an existing Patch. On This computer, the pages open with Where should agents run? (§ Adding a computer or server) before the AI step, and the progress bar counts it. Steps 2 to 6 are pages of the app itself, opened on the server step 1 chose, with Back on every step but the first of them. Their progress bar has one mark per step that page asks, so it counts four to six; step 1 draws none. Finishing, or leaving the phone for later, opens a new chat ready to type into.

- Set up Patch. The app installs a Patch server and a host on this computer, each as its own OS service (`11-deployment.md`), and nothing else has to be installed. The server is the release the app carries, listening on a loopback port chosen once and kept; its data lives in its one server folder (`11-deployment.md`). The app makes the account, and sets this computer up as a machine with the host build the app carries, served from that server's own download channel like any other (`11-deployment.md` § Host installation). The server holds a relay channel (`10-auth.md` § Relay) so a phone can join it by QR from anywhere. Choosing Set up Patch again after Switch Server… picks the same account up. This app takes no updates from a server it runs itself; a newer app is installed over it.
- Add to my Patch. A typed code for a relayed server pairs through the relay and loads the web app from a loopback listener on this computer that carries every request and WebSocket through the encrypted session (`10-auth.md` § Relay), so the page cannot tell; a typed code for a server with a public address pairs with it directly, as a full code naming its address does. A full code naming a server's address pairs with it directly and loads its web app; one naming a relay pairs as a typed code does. The app's updates come from the feed the connected server publishes.

The page asks the shell for the credential over the channel in § Calls from a page into the app, which keeps it (`10-auth.md` § On the desktop). The address never carries one: any link in a message can set an address, so a credential found there would let that link replace the sign-in.

#### Adding a computer or server

Where should agents run? lists this device, marked Always, and below it a dashed Add a computer or server row (Optional) with Continue. It appears only on This computer, where the server is this app's own. Adding is optional and nothing else on the step is.

Add shows two numbered parts. 1, Run this on it: the whole command, wrapped (never cut to one line), at 14px or more and readable at phone width, with a Copy button that answers `Copied`, or `Couldn’t copy — select the text` with the command selected when the browser has no clipboard (plain http on a LAN address) or refuses it; and "Works once, for 15 minutes". 2, It appears here: a wait, "Waiting for it to connect". The command is the server's (`10-auth.md` § Host registration): it carries a single-use code and is the only authorisation, so there is no pasting a code back and no approve step. When the other machine runs it, the list row shows the stages the installer reports (`11-deployment.md` § Host installation): Connected, Download Patch with its size in MB, Start agents. Continue in background returns to the list, which goes on showing the machine installing; when it is done the machine is on the list, Connected. A command that has expired, or that the server no longer knows (it restarted), is its own state: a message and `Get a new command`, with no stages and no spinner. A failed install reads `Failed` on its row with a sentence in plain words, the installer's own output behind `Details`, and `Try again` (a new command); `Continue in background` is only offered while something is installing. A poll that fails is retried with backoff and only a sustained failure is said, in words (`Lost contact with Patch`). Nothing on the step says or assumes the other machine is always on. The account stays on this device, so a machine added this way, like a phone, reaches Patch only while this device is on.

Settings → Hosts → Add shows this same command and these same stages (`14-design-web.md` § Settings).

#### Open Patch at login

When this computer runs Patch, the agents and the phone's connection depend on its server and host services, not on the app. Closing the window leaves the app running in the menu bar (the tray, off macOS), and neither closing nor quitting the app stops the server or the host. Quit Patch in the tray menu closes the app and its menu-bar item only; agents on this computer keep running and the phone can still reach it. The server's own login item is always registered, so the server and host come back at login whether or not the app does.

Open Patch at login is one switch, in Settings → Account under This device, in the desktop app only. It is off by default and its state is read from the operating system, never kept as a preference. Opened at login, the app starts in the menu bar with no window. On Linux this is a desktop autostart entry for the AppImage; a run not started from its AppImage has no file to start at login. On a Mac the login item opens the app from where it runs: macOS records the path an item was registered from, so when the app has moved since, the item is registered again from the new place on turning it on. A Mac app running from its disk image or a quarantined download has no path that lasts until the next login. Where the app cannot register itself the switch is not shown.

Keeping a Mac host awake is the host's own setting: Settings → Hosts → the host → Keep awake when plugged in (`keepAwakeOnAc` on `host.settings`, reported back on `host.host`, on by default). Off, the host stops holding sleep off between turns; a running turn still holds the Mac awake.

#### Calls from a page into the app

A page reaches the computer only through the channels the app's main process answers, and every one of them is registered in one place (`packages/desktop/src/ipc-registry.ts`) with a rule naming who may call it. A channel cannot be registered without a rule, and nothing else in the app listens for a page's calls.

There are two rules. `app` is the top frame of a window the app opened to show its own screens (the main window, a chat or sidebar window, the menu-bar popover, the voice overlay), while that frame is on the app's own origin. `setup` is the top frame of the first-run window, while it shows the setup page the app carries. Every channel is `app` except the three `patch:setup:*` channels. A window is unknown until the code that opens it says which rule it comes under, so a web tab, an agent's browser tab, a frame inside a page, a window showing anything but its own page (the connection diagnostics page included) and any window added later can call nothing. A caller that needs channels of its own gets a new named rule; `app` is not widened.

A refused call is never silent: a request is rejected with an error naming the channel, a one-way message is dropped, a synchronous read is answered `null`, and each is logged with the channel and the caller's address.

A call from the app's own page is not proof the person asked for it, since a script running in that page can make it too. So no call runs native code on the page's word alone:

- **Open file** hands the operating system only a document that cannot run code: raster images, audio, video, PDF, plain text, Markdown, CSV and the macro-free Office formats (`docx`, `xlsx`, `pptx`). The list is `packages/desktop/src/open-policy.ts`, and it judges the real file a link points at. Everything else, including SVG, HTML, macro-capable Office files, folders and app bundles, is shown in the file manager instead.
- **Installing or restarting this computer's host** first asks in a dialog the main process owns, in its own words. Cancel does nothing. The first-run window installs on the person's click there and asks no second time.

#### Runtime invariants

The shell's runtime invariants — window singleton ownership, the menu-bar
heartbeat gate, and readiness-gated main-to-renderer IPC — are recorded with their
failure modes in `docs/desktop-packaging.md`.

## Editor (inside web + phone surfaces)

- CodeMirror 6 — the editor, bundled with the web app and, in a WebView, with the phone app (`14-design-web.md` § Files, `15-design-mobile.md` § Files).
- Scope: view and edit any text file on a host by absolute path, with the change against git `HEAD` shown inline. Saves are automatic and go through the host file service.

## Presence

Every connected surface emits `surface.heartbeat` every 10s while foregrounded. Timeout 30s. Server tracks per-account "is any surface active right now?" used by notification routing.

Foregrounded = tab visible (web), app in foreground (phone), desktop notifier running (desktop). When all surfaces are backgrounded/absent for 30s, push-to-phone becomes the active notification channel. See `09-notifications.md`.

### What counts as a chat being "open" (`patch_activity`)

The account-wide presence above answers "is the user at a surface at all?" — a
separate, PER-CHAT question is "was this particular chat open?", which
`patch_activity` (`06-threads-manager-speakers.md` § Cross-chat toolset, with
`includeSessions`) answers from two existing signals, combined:

- Focused: the surface's last `chat.focus_change` (`03-wire-protocol.md`)
  named this chat.
- Visible: the surface is foregrounded — its last `surface.foregrounded` /
  `surface.backgrounded` said so.

A chat is "open" only while BOTH hold on the same surface. Focused-but-backgrounded
(switched tabs without navigating away) and visible-but-unfocused (the chat list,
with no chat selected) don't count — a chat sitting unread in a background tab
is not time spent looking at it. The server (not any one host) records every
surface's `chat.focus_change` / `surface.foregrounded` / `surface.backgrounded`
transition for this purpose, because it is the only place that sees every
surface regardless of which host each chat happens to live on. Two surfaces open on the same chat at once are two separate
open periods, not one — both really happened.

## QR-code linking

A linked surface shows a single-use pairing nonce as a QR and a short code; the new surface takes it and receives a server-issued credential bound to the account. Any linked surface can link another. See `10-auth.md` § Surface linking (QR flow).

### Canonical QR payload

Every surface-pairing QR — wherever it is generated (web Link a device, the phone's Link a device, or `patch-server pair`) — encodes the same payload: a `patch-pair://` URI. Adding a host uses the separate daemon-registration nonce (`10-auth.md` § Host registration), which a QR and a short code render identically and which the installer submits.

```
patch-pair://<host>?nonce=<nonce>[&s=http]
patch-pair://?nonce=<nonce>&relay=<wss url>&ch=<channel>&pk=<server key>
```

- The first names a server reached directly. `<host>` is the server's origin without its scheme (`patch.example.com`, `192.168.1.20:3000`); the scheme is https unless `s=http` says otherwise. The second names a server reached through a relay: `relay` is the relay's address, `ch` the channel and `pk` the server's public key, which the scanner pins (`10-auth.md` § Relay). A code names exactly one of the two.
- The server makes the code (`POST /api/auth/pair/start` answers with it): its public address when it has one, else its relay. A surface that draws a QR uses that code; failing that, the way it itself reaches the server.
- `<nonce>` is the single-use pairing nonce, percent-encoded.

The nonce is the only secret the code carries. The scanning (new) surface has no server of its own: the code is how it learns where to go, and it keeps that as its route once pairing has worked. It generates its own device keypair locally and sends only its public key to `/api/auth/pair/complete`. A scanner MUST reject any payload that is not a `patch-pair://` URI carrying a `nonce` and a server or a relay (no JSON, no bare token, no other scheme) and surface the error rather than silently retrying. This one format is binding on all generators and all scanners; divergence is a bug.

The phone's pairing screen also accepts the code pasted as text, so a device with no server yet and no camera access can still pair. A pasted code is validated exactly as a scanned one.

## Cross-refs

- Wire events each surface emits/receives: `03-wire-protocol.md`
- Notification rules: `09-notifications.md`
- Auth/trust: `10-auth.md`
- Voice button behaviour: `07-voice-app.md`
