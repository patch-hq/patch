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
is off. Agents use the same path through the `patch_device_log` tool.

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
Privacy screen lists every field above.
