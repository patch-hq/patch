# CLI

The `patch` command-line tool is the canonical primitive surface to patch. This
file owns the whole command-line surface: every `patch` invocation the product
has is listed here, and other files reference it rather than restating it.
Everything a host reports is readable through it, and every host setting a
graphical surface can change is settable through it (§ Completeness). Three
properties:

1. One API per resource owner. Who a command acts as is § Auth. Anything it may do on its own host it may do on any host of the account, through the server. A host's settings, folders and live work are the host's; chat records, the chat index, settings, accounts, jobs, webhooks, message hooks, runs, surfaces and activity are the server's. Web UI, MCP tools and CLI are all clients of those same APIs — the CLI adds no surface of its own.
2. Primitives only for agents. Agent-facing commands are direct CRUD on resources. The agent composes investigations using the primitives. `patch doctor` and the TUI (`13-design-terminal.md`) are user-facing; agents drive the CLI via `--json` subcommands.
3. Driven by agents. Most CLI usage comes from inside chats — a `patch-cli` skill on the host teaches the agent how to drive the CLI (§ Skill). The skill is the contract; humans use the same surface sparingly.

## Commands

Resource-grouped. `<id>` accepts the full ULID or a unique prefix.

Every `hosts` subcommand that acts on one host takes `--host H`, which defaults
to the host the command is invoked on (§ Hosts and the CLI). The exception is
`hosts remove`, which requires `--host`, so an irreversible revocation is never
aimed at a host by default. Voice devices are not a host matter: they are added
in Settings and connect to the server (`16-voice-device.md`).

```
patch                                     # interactive picker: recent folders grouped by host, this host first
patch --folder <path> [--host H] [--model M] [--no-status]   # start a chat there and render it inline (13-design-terminal.md)

patch hosts list                          # every registered host: name, status, version, components
patch hosts get [--host H]                # one host (platform, backends and their versions, components, permission mode)
patch hosts add                           # server-minted join code plus the server's one-line install command; needs a person's app (§ Auth)
patch hosts rename <name> [--host H]
patch hosts folders [--host H]            # that host's project-folder registry
patch hosts folders add <path> [--host H]
patch hosts folders remove <path> [--host H]
patch hosts backends [--host H]           # each backend's version and that host's view of the shared accounts
patch hosts models [--host H]             # that host's model catalogue across its backends
patch hosts install <component> [--host H]  # install an optional component (e.g. kokoro)
patch hosts uninstall <component> [--host H]
patch hosts update [--host H]             # apply an available host update
patch hosts claude-settings [--host H]                    # that host's Claude Code settings.json text and memory entries
patch hosts claude-settings set <file> [--host H]         # replace that host's settings.json from a file
patch hosts memory remove <project> <file> [--host H]     # delete one Claude Code memory entry
patch hosts remove --host H [--yes]       # revoke a host (confirmed; names its chat count). The Manager's home is refused while another host remains: move the home first. Not available from a host (revocation is not relayable): it fails with a pointer to Settings → Hosts → Remove

patch settings                            # every shared setting, and each host's applied version (01-server.md § Settings)
patch settings set <key> <value>          # change a shared setting (all but Agent access, 10-auth.md § Agent access), e.g. permission-mode, question-expiry, default-model, manager-voice-prompt, voice-match-threshold, hands-free-follow-up (0|10|30|60 seconds, default 30), speech-to-text (groq|whisper|parakeet|elevenlabs), dictation-tidy (on|off), tts-backend (kokoro|elevenlabs|openai|gemini), kokoro-voice, elevenlabs-voice, openai-voice, gemini-voice timezone
patch voice [profiles]                    # the people voice devices recognise (16-voice-device.md § Who is speaking)
patch voice recent                        # the voices the devices heard lately, newest first, with who each was taken for
patch voice enrol <name> <recentId>... [--access owner|household|guest] [--prompt T]   # fold heard voices into a person's voiceprint; creates the person if new
patch voice remove <name> [--yes]         # forget a person (confirmed)
patch settings provider [<provider>]          # each provider's own settings (session retention and the like): value and where it comes from
patch settings provider-set <provider> <key> <value>  # a number (days, MB), or on/off; written on every host (10-auth.md § Settings)
patch accounts [<backend>]                # the shared backend accounts, in order; auto-off accounts last, unnumbered; a Bedrock row adds host, profile, region and the month's estimated spend
patch accounts add <backend> [--token T | --api-key K] [--label L]   # read from stdin when not given
patch accounts add-bedrock --host H --profile P --region R --cap USD --label L [--prefix auto|us|eu|apac|jp|au|global] [--auto]   # a Claude on Amazon Bedrock account; the host checks the profile first (10-auth.md § Signing in)
patch accounts set <backend> <accountId> [--auto on|off] [--label L] [--cap USD] [--region R] [--prefix X]   # --auto on any account; cap, region and prefix on a Bedrock one
patch accounts sign-in <backend>                   # sign in through the server: prints the address and code to open on any device (10-auth.md § Signing in)
patch accounts connect <backend> <accountId> [--token T]   # read from stdin when not given
patch accounts disconnect <backend> <accountId> [--yes]   # confirmed; takes it out of every host's sequence
patch accounts remove <backend> <accountId> [--yes]       # confirmed; takes it off every host
patch accounts order <backend> <accountId>...
patch accounts strategy <backend> <strategy>          # priority, round-robin, soonest-reset or least-used
patch accounts acp                                     # ACP agents' accounts: agent, label, last four, state
patch accounts acp sign-in <agent> [--api-key K] [--account A] [--label L]  # an API key, prompted for when not given (10-auth.md § Signing in)
patch accounts acp order <agent> <accountId>...       # one agent's accounts, first to last
patch accounts acp strategy <strategy>                # how a turn picks among each agent's accounts
patch accounts acp remove <agent> <accountId> [--yes]  # confirmed
patch keys                                # provider keys: source and last four
patch keys set <keyId> [value]            # read from stdin when not given
patch keys revoke <keyId> [--yes]         # confirmed

patch chats list                          # list active chats
patch chats get <id>                      # show one chat (state, last activity)
patch chats spawn <folder> [--host H] [--model M] [--prompt P]  # start a chat there and print its id; --model defaults to the host's last-used; --hidden starts it in Hidden (host socket only)
patch chats send-to <id> <message>        # deliver a user-turn into chat
patch chats permission-mode <id> <mode>   # set the chat's permission mode
patch chats history <id> [--limit N]      # print the chat's transcript, read from the server
patch chats attach <id>                   # reattach to a live chat's TUI
patch chats resume [<id>]                 # reopen the most recent chat's TUI, or the one named
patch chats stop <id>                     # stop a chat
patch chats resume-now <id>              # re-send a paused turn now instead of waiting for the reset, or say nothing was waiting on its main branch
patch chats continue <id>                 # continue a failed turn (12-error-and-offline.md § Continue)
patch chats account <id> [<accountId>]    # lock the chat to an account; no account returns it to Automatic (10-auth.md § Choosing an account)
patch chats archive <id>                  # archive a chat (UI hides; its record stays on the server)
patch chats hide <id> [--show]   # move a chat to Hidden, or back with --show (04-chats-and-folders.md § Hidden)
patch chats set-model <id> <model>       # change an existing chat's model, from its next turn (spec/04 § Model); answers with what the chat's host did, or that the change is kept for a host that is away
patch chats rename <id> [<name>]          # rename a chat; no name clears it back to the derived label
patch chats move <id> --host H --folder F   # start a linked chat on host H in folder F, with the drafted first message to edit and send (04-chats-and-folders.md § Moving to another host)

patch activity [--since S] [--until U] [--messages-cursor C] [--sessions] [--sessions-cursor C] [--limit N]
                                           # the user's own messages, read from the server's chat records (06-threads-manager-speakers.md § Cross-chat toolset); always REST — there is no per-host local view. --since/--until take ISO-8601 or ms-epoch; default is the last 24h. `--sessions` also returns the chat dwell sessions (chats open on a focused, visible surface); the default output is messages only.

patch jobs list                           # list all jobs
patch jobs get <id>
patch jobs create <file.json>             # job definition from JSON
patch jobs create --cron <expr> --action script \
  --host-id <id> --folder <path> --command <cmd>   # a tick with no chat
patch jobs create --cron <expr> --script <cmd>       # same, one-liner: folder = cwd, host = this machine
patch jobs update <id> <file.json>
patch jobs delete <id> [--yes]            # confirmed
patch jobs enable <id> | disable <id>
patch jobs run <id>                       # fire the job's action once, now (08-triggers-and-jobs.md § Manual run)
patch jobs test-gate <id | file.json>     # run a job's check once, no run recorded, no action; a file holds a job or a bare gate. Exit 0 run, 10 skip, 20 broken, 1 the command itself failed (also a server too old to test checks); --json is one document {result, reason?, exitCode, stdout}
patch jobs runs <id>                      # tail runs.jsonl for a job
patch jobs hooks <id>                     # tail webhooks.jsonl (webhook jobs only)

patch hooks list                          # list webhook URLs by trigger
patch hooks tail [--id <id>]              # follow inbound webhooks live

patch apps list                          # connected apps (01-server.md § App items); from a chat, or refused with needs_person
patch apps connect <name> [--update-url <url>] [--sends-as-user] [--starts-chats] [--uses-a2a]   # prints the app's key, shown only this once
patch apps remove <id> [--yes]           # confirmed; ends its key and forgets its items

patch message-hooks list                  # list user-message hooks (20-hooks.md); every write below needs a person's app (§ Auth)
patch message-hooks get <id>
patch message-hooks create <file.json>    # hook definition from JSON
patch message-hooks update <id> <file.json>
patch message-hooks delete <id> [--yes]   # confirmed
patch message-hooks enable <id> | disable <id>

patch threads list                        # the special threads (Manager, Speakers)
patch threads send-to <name> <message>    # = chats send-to but by thread name
patch threads finished                    # what is waiting for the Manager and the last delivery (06 § Finished chats)
patch threads send-finished               # deliver now: nothing waiting / already in flight / sent N / refused: <reason> (exit 1)

patch surfaces list                       # connected devices/sessions, with build (OTA/JS) and, if Settings allows, app (installed native version)
patch surfaces ping <id>                  # heartbeat probe
patch surfaces revoke <id> [--yes]        # revoke a linked surface (confirmed)
patch notify speak-test <text> (--surface <id> | --kind desktop|mobile) [--chat <id>]   # speak one alert aloud on exactly that surface, as Auto-notify would (09-notifications.md § Reaching the user)

patch auth bootstrap                      # make the account and get this CLI's credential; run on the server's machine with PATCH_LOCAL_SECRET="$(patch-server local-secret)", and PATCH_SERVER_HOME when its folder is not the usual one
patch auth login                          # sign this terminal in: approved in a signed-in app, then the code it shows

patch host start | stop | status | list | clean   # the local host service, on this host

patch logs [--host H]                     # tail a host's log

patch doctor                              # server reachability, per-host status, pending
                                          # webhook/cron backlog, failed-chat count
```

All commands accept `--json` to emit machine-readable output (default is human-readable). Agents always pass `--json`. A refused request body (`invalid body`) is printed with the server's issues, one `field.path: message` line each.

## Scope

The CLI exposes single-resource CRUD only. Bulk and aggregate operations are done by scripting over the primitives. User-facing alerts go through `patch_notify` (an agent tool); the CLI handles host state ops.

Transcript- and editor-shaped gestures — forking a message, starting a side
thread, switching tracks, snoozing, pinning, reordering a queued turn, answering
a permission prompt, saving a file from the editor pane — belong to the surfaces
that render them (`03-wire-protocol.md` § Surface events). The CLI reads a
transcript (`chats history`) and attaches to one (`chats attach`), where a
permission prompt appears and is answered inline, but only for an agent's own ordinary request (a command, a file change, opening a site, a connected tool, a plan), and only to allow it once or deny it. Trusting a folder, the screen, any level of Allow, and any request the server does not recognise are a person's app's to answer (`10-auth.md` § Callers).

## Completeness

The `hosts` family covers the host-scoped controls of `03-wire-protocol.md` §
Host events one for one — rename, permission-mode default, component install
and remove, host update, folder registry add and remove,
backend connect and disconnect (`10-auth.md` § Backend credentials), model
catalogue — together with registration (`10-auth.md` § Host registration) and
removal (`10-auth.md` § Revocation), which are server routes rather than wire
frames. A host-scoped control added to the wire arrives with its command here in
the same change, so no host setting is reachable from one surface and not
another. The pairing holds both ways: each command here has a frame or a server
route behind it, and each frame has a command.

The `chats` family carries a chat's own permission mode, the counterpart to the
default `settings set permission-mode` sets (`02-host.md` § Permission mode).

Beyond the transcript- and editor-shaped gestures § Scope leaves to the surfaces
that render them, the single control the CLI does not carry is registering an
Android push token, which only the device holding that token can perform
(`09-notifications.md`).

## Skill

The `patch-cli` skill ships inside the host artifact and the host writes it into
the host user's own agent skills directory — `~/.claude/skills/patch-cli/` — on install
and on every self-update, so the skill on a host always matches the host on it.
It contains `SKILL.md` describing each command, common patterns, and how to interpret
the JSON output. Same skill any human would read in `patch --help`.

Every chat on that host has it, whatever folder the chat runs in, because a user-level
skill is available to the agent everywhere (`02-host.md` § Runtime and installation).
That covers the special threads, which run in the host's own state directory
rather than in a project (`06-threads-manager-speakers.md` § Where special
threads run). It's how an agent learns patch's surface area.

## Hosts and the CLI

The CLI's default host is the host it is invoked on, so `patch chats spawn
./x` runs there. Addressing another host is explicit via `--host`, and routes
through the server rather than the local socket.

A command aimed at this host reaches its host over that host's local
socket, which carries one endpoint per host-scoped control for that reason
(`02-host.md` § Control IPC). Three commands go to the server even when they
name this host, because the server owns what they change rather than the
host: `hosts add`, `hosts rename` and `hosts remove`.

Every list of chats the CLI prints — `patch list`, `chats list`,
`threads list` and the terminal chat browser — is the server's account-wide
list, with the server's status for each chat (`12-error-and-offline.md` §
Chat status). The status is printed in the words the web and phone use (`Mac is offline`,
`Waiting`, `Not sent`; `05-surfaces.md` § Chat status), never as the raw state. Over the local socket the host fetches it from the server
(`/internal/chats`) and answers nothing from its own view; with no server
link the command fails rather than showing this host's chats alone. Run by an
agent, a list asks the person (`10-auth.md` § Callers); an id or name is looked
for among the chat's own first. A command
run inside a chat names that chat; one run in a terminal needs none. The
socket's `/chats/unreadable` lists only the chats this host could not load,
for `patch doctor`.

A command marked confirmed asks on the terminal first. With no terminal to ask on it changes nothing
and exits non-zero, unless `--yes` was given.

A key, token or secret is left out of the command to be typed or piped in, since other users of the
computer can read a command and the shell keeps it. One given in the command still works, with a warning.

What is printed for a person, and everything the terminal app shows, has its hidden and control
characters marked (`‹U+001B›`): names, messages and tool output may be an agent's, and a terminal
would obey them.

`--host` accepts a host name or a `hostId` prefix. An ambiguous or unknown
value is an error listing the candidates.

## Auth

Local — the CLI talks to the local host over a Unix socket at `~/.patch/host.sock`, presenting the host's local key as a `Bearer` like every other caller of that socket. It reads that key from `~/.patch/local.key`, where the host that minted it keeps it (`02-host.md` § Control IPC). Run from a chat's shell, where the host has set `PATCH_CHAT_BEARER`, it presents that token instead and calls as the chat, and a command that needs a person waits for the answer on its card. A chat's command never uses the sign-in kept on the computer either: `patch logs --server` with the host's own server goes through the host, another server is refused, and the terminal app, which needs a sign-in of its own, does not connect. A command that finds a chat's process started it but has no such token, or that was given an empty one (`02-host.md` § Control IPC), refuses to run, whatever keys are kept beside it. One in a job's script or gate calls as whoever wrote it (`08-triggers-and-jobs.md` § Whose command it is). The `0600` socket carries the same-user boundary; the key is defence in depth over it.

What each may do is `10-auth.md` § Callers:

- As the host, everything on the account's chats, jobs, folders and hosts, with nothing asked, and none of the changes that need a credential: settings, accounts, provider keys, message hooks, adding or renaming hosts. The server's message is printed and the exit is non-zero.
- With a surface credential of its own (`patch auth bootstrap`, or a sign-in approved from an app), those too. The credential is a file, so it is not an app a person drives: it cannot answer an agent's request, change Agent access or undo a chat's level, or let in another app once the account has had one. `patch auth pair` is then refused, saying to sign in on the new device and approve it from an app.
- As a chat, what that chat's agent may do.

`patch-server pair` is the server's own command, run on its machine. It pairs the account's first app, with the same limit after that. `patch-server pair --recover` is for a person who can use none of their apps: it takes every device and computer off the account and changes the account's keys, then pairs one app. It needs the machine's administrator, so it may ask for a password (`10-auth.md` § Local credentials).

The credential file holds the address of the server that issued it beside the token, and the token goes to no other: a command aimed elsewhere, by `--server`, `PATCH_SERVER_URL` or the config, is refused until `patch auth login` there. No other file is asked whose it is, so changing the config cannot send it anywhere. One from an older CLI, which kept the address in a file of its own or not at all, belongs to that address or else to the configured server, and is written the new way when it is first used. `patch auth bootstrap --server` signs in to the address it was given, and says so when the CLI is set up for another. A redirect is an error, never followed: a request carries what is for that server alone. Signing in over plain `http://` to another machine prints a warning.

Remote use goes through the same HTTP API the web app uses, with the same QR-paired token (see `10-auth.md`). The `patch --server <url>` flag flips to HTTP mode. `--server` names the server; `--host` names a host (§ Hosts and the CLI).

A CLI sign-in is not a person's app (`10-auth.md` § Callers), however it was made: its credential is a file an agent on the machine can read. What it sends to a chat is marked as a machine's, not the person's. `hosts add` and every `message-hooks` write (create, update, delete, enable, disable) are refused to it as they are to a host, with the server's `needs_person` message and a non-zero exit; they are done in the app (Settings → Hosts, Settings → Hooks). Linking a device, approving a sign-in and moving the server have no command. The other commands, `hosts remove` and `surfaces revoke` among them, work with it.

## Cross-refs

- Job CRUD details: `08-triggers-and-jobs.md`
- MCP tool surface (subset of CLI): `06-threads-manager-speakers.md`
- Host API: `02-host.md`
- Auth for remote use: `10-auth.md`
