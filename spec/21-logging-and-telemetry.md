# Logging and telemetry

Three separate things, each with its own switch. A normal install records a
small local log and sends nothing.

## Default: local only

Nothing leaves the device. The phone keeps `exitLog` and `updaterLog` (MMKV)
and a recent-problems log: errors and failures only (call failed, mic silent,
dictation failed, update failed), the last 200 entries, with no message content
and no device names. Settings → About → Logs shows it and offers copy, clear
and Share with a bug report; the user picks where a share goes. The existing
"Share crash reports" switch (`telemetryEnabled`, off by default, sends to the
user's own paired server) is unchanged.

## Developer logging

Shared setting `developerLogging`, absent = off, set with
`patch settings set developer-logging on`. It is in no Settings screen on any
surface. When on, every surface and the host log everything; a failure to
write or ship a log is reported in the host log and on the device's Settings
line, never dropped silently.

| Where         | What                                                                                                                                                                                                      | Rotation                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Phone         | Native Kotlin logger, JSON lines in app storage, used by MicCapture, VoiceAudioService, TelecomCall, PatchCallSounds and by JS (voice, calls, dictation, link, updates, navigation). logcat output stays. | 5 files × 4 MB                                                                   |
| Web / desktop | `ui.log` with mic device, levels, routes, VAD, turn checks                                                                                                                                                | 5 files × 10 MB                                                                  |
| Host          | `daemon.log` holds the meaningful lines; `access.log` holds the routine request lines                                                                                                                     | `daemon.log` 10 MB × 7 generations, the older six gzipped; `access.log` 5 MB × 1 |

Every line carries `chatId` and `callId` where it has them, so one call is
traced across phone, host and server with one grep.

`patch logs pull --device <name> [--since 2h]` asks a paired phone or desktop
to upload its developer log for that window to the host it is talking to, saved
under `~/.patch/logs/devices/<device>/`. It is refused while `developerLogging`
is off. This CLI is the only way agents read a developer log; there is no
Patch tool for it. A chat needs Let agents reach other chats, folders and
computers for it.

## Report a problem

How a stranger tells the maintainer something is wrong, after VS Code's Help →
Report Issue. It opens a GitHub issue that the reporter files themselves, from
their own GitHub account; Patch never files it for them and sends nothing until
they open it.

Where: Settings → Report a problem on web, desktop and phone, and Help →
Report a problem… in the desktop menu. Settings → Bug reports links to it; its
automatic filing (server errors and crashes, filed by the server's own token)
is separate and unchanged.

The screen has a title, "What happened", and an Include list with a tick box
per item, each with Preview:

- App and system versions: the Patch version of the server, each host and
  every linked phone, desktop app and browser the server has heard from since
  it started (and the installed app's version on the phone and desktop), and
  the OS of the device reporting. The desktop app connects as a web surface;
  reporting an installed app version is what makes it the Desktop. The server knows no other
  device's OS. In the issue and the zip, devices are named by kind and number
  ("Android phone 2", "Desktop", "Host"), never by their own names; the
  reporter's screen shows their own names beside the kind.
- One developer log per connected phone and desktop, for the window chosen in
  "Logs from the last" (1, 2, 6 or 24 hours; default 2). These need developer
  logging; while it is off the rows are disabled and the screen gives the CLI
  command, which stays the only way to turn it on. A device that is not
  connected is listed and disabled.
- The host log (`daemon.log`) of each host for the same window. It is always
  available while the host is online.

Ticking a log collects it straight away, so Preview is ready; a device that
fails or does not answer shows why on its row and is unticked. Versions start
ticked; logs start unticked. The server collects every item
(`GET /api/problem-report` lists them, `POST /api/problem-report/log` collects
one), using the same pull as `patch logs pull`. A person is asked before an agent collects one here,
as for any other log (`10-auth.md` § Callers). Each log is scrubbed: fields
that carry names or content (hostname, chat name, text, prompt, folder and the
like) are dropped, as are keys that are not field names; a line that is not
JSON goes only if it is a timestamped desktop `ui.log` line or a stack frame,
otherwise only an error's name stays; chat, call and other ids become short pseudonyms salted per
report, so one call can still be followed across files but not linked to
another report; the account's own host and device names, local hostnames, any
hostname under the domain of the server's public address, paths
below the home folder, emails, URLs, IP addresses and credentials are removed.
Preview shows exactly the scrubbed text that will be sent, with Leave out. Each
log is capped at its newest 4 MB.

Open on GitHub:

1. Builds the issue text: the description, a versions table when ticked, and
   a Logs line naming the zip and the files in it.
2. When any log is ticked, saves `patch-report-<date>.zip` holding one file per
   log (`desktop.log`, `android-phone.log`, `host.log`). Desktop saves to
   Downloads (Show the zip reveals it); a browser downloads it; the phone saves
   it into the folder the reporter picks, and nothing opens if they cancel.
3. Opens `https://github.com/<repo>/issues/new?title=…&body=…` in the browser.
   `<repo>` is the server's issue repository (`PATCH_ISSUE_REPO`, default
   `patch-hq/patch`). A body too long for a link goes on the clipboard instead,
   and the issue asks for it to be pasted.

The screen then says to drag the zip into the issue (on the phone: pick it
with GitHub's add-files button), with Show the zip (desktop), Open the issue
again and Done. A new-issue link cannot carry files, so attaching the
zip is the reporter's one manual step.

Rules: the screen says the issue is public. Nothing is collected until the
reporter opens the screen and ticks an item; nothing leaves the account until
they open the issue; chat text, prompts and transcripts are never items.

## Telemetry

One switch, Settings → Privacy → "Send anonymous usage stats". Off by default,
independent of crash reports and developer logging. The collector URL is
config. The client batches daily and at most hourly.

Allowed fields, and nothing else (a schema test fails the build if an event
gains another):

- app version; platform; OS major version
- counts: calls started, completed, failed by stage; dictations started,
  failed; updates applied, failed; crashes
- duration buckets: time to first reply, call length
- engine names, e.g. "groq whisper"
- the day (no time of day)
- install id: random per install, resettable from the Privacy screen, never
  linked to an account

Never sent: chat text, transcripts, audio, names, device or Bluetooth device
names, emails, hostnames, stored IPs, exact timestamps, account ids.

The collector is in this repo, keeps 90 days and stores aggregates only. The
Privacy screen lists every field above. Anyone can reach it, so it bounds what a
caller can make it hold: connections and how long one may take, batches a minute
(per address and in all), impossible counts and days still to come (refused),
new installs a day (refused past the number), and the versions, platforms and
engines a day names (further ones add up as `other`). The numbers are in
`packages/collector/src/limits.ts`.
