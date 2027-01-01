# Host

One native background process per host, running as the user who owns
that host. It runs agent sessions and owns the filesystem they work in.

## Runtime and installation

The host runs with the access of the user it runs as: the whole filesystem,
every installed tool, services on loopback, the host's package manager,
`docker`, `systemctl`, `launchctl` and `cron`. A chat on a host can do what that
user can do from their own shell.

It runs under the user's account and `HOME`, so the agent reads that user's own
configuration — their skills, plugins, MCP servers, settings and `CLAUDE.md` —
and a chat behaves the way that agent behaves in their terminal.

The OS service manager owns its lifecycle: launchd on macOS, a systemd user unit
on Linux, with restart-on-failure and start-at-boot. It runs through logout,
surface disconnects, and any app on the same host closing.

It is a native process rather than a container. A container would have to mount
the host back into itself to reach the files it works on, keeping a private
network namespace that hides services on loopback, a private PID namespace that
hides host processes, a foreign uid that misowns written files, and a duplicate
toolchain. On macOS and Windows the container runs inside a Linux VM that cannot
see the user's host at all, so there the arrangement cannot work.

The host dials out to the server over WSS and holds that connection, so a host
works from behind NAT with no public address, open port or DNS entry.

### Installation

The host ships as an installable binary artifact per OS/arch, which installs on
a host that has only an OS on it.

```
patch-host-<version>-<os>-<arch>/
  node               pinned Node runtime
  host.mjs         the bundled host
  native/            platform-native addons (onnxruntime for VAD)
  silero_vad.onnx    the VAD model (~2 MB), the one model weight in the artifact
  install            registers the service, then runs first-run setup
```

`silero_vad.onnx` is in the artifact because it is ~2 MB and everything
end-of-utterance and barge-in depends on it, so it works on every host with
nothing downloaded (`07-voice-app.md`). The large weights stay out
(§ Optional components).

Two install routes:

1. `curl … | PATCH_JOIN_CODE='<code>' sh` on any host with a shell. The code is
   the single-use one in the command a surface shows (`10-auth.md` § Host
   registration). The installer redeems it against the server's address, or
   through the server's relay when the code names one, in which case it records
   the relay beside the host's settings and the host starts a loopback listener
   (§ Local listeners) on a port chosen once that carries its requests and socket to the server
   (`PATCH_RELAY_URL`, `PATCH_RELAY_CHANNEL`, `PATCH_RELAY_SERVER_KEY` and
   `PATCH_RELAY_BRIDGE_PORT` in its service; half of them set is an error). It
   reports its stages to the server and says each failure in words.
2. From a surface: Settings → Hosts offers the same command for another
   host, and the desktop app installs the host onto the Mac it runs on
   (§ Desktop app and the local host).

First run is self-contained: the installer registers the service, provisions a
provider (§ Provider adapters), then asks for the pairing code the user takes
from a linked surface's Add host, and submits it with the host's public key
(`10-auth.md` § Host registration).

The install also writes the `patch-cli` skill that ships in the artifact into the
host user's own agent skills directory, and rewrites it on every self-update, so
every chat on the host can drive the CLI and the skill matches the host it
describes (`17-cli.md` § Skill).

The host self-updates. It checks the server for a newer build on boot and every
two minutes, and installs a newer build as soon as it sees one: it downloads it and
restarts itself under the service manager. Nothing waits for the host to be idle,
since its work outlives the restart (§ Host restarts). A host
behind the current version shows an update control in Settings → Updates. The shared setting
`autoUpdateHosts` (default on) governs this: off, a host neither installs on its own schedule nor is told
to by the server when it connects, and stays put until Update (one host) or Update all is pressed. A
host whose server greeting it cannot read, or that the server refuses as too old (close 4426,
which names no version), still updates, as soon as it is refused: it never gets a greeting to
learn what the server runs, and the refusal says it is behind. A build that was put back is
not tried again at each refusal, only when a newer one is published or Update is pressed. A failed
update leaves the running version in place and reports the failure to surfaces.
An install never waits for running work, and no surface offers to force one: a
restart ends none of it (§ Host restarts), so the host updates whenever it likes.
The one exception is a voice call, which a restart would cut: the install waits
for the last call to end (§ Self-update holds for calls).
The only thing that defers an update is a build whose artifact for this
host is still being built.

### Judging a new host

A newly installed build is kept only once it has said it is ready. One thing judges it: the
new build's own program file, before the rest of the host loads, so a build that dies while
loading is still judged. The server is never consulted, and nothing polls.

- Before it switches `current`, the installer writes the attempt into the update record:
  `from` (what `current` named), `to`, and `starts: 0`. It does so for every install over a
  different existing version, whoever ran it. `from` and `to` are plain version names and
  `from` must be a folder that exists under `versions/`; no name from the server is ever used.
- Each start of the new build adds one to `starts`. The start after the third one that never
  became ready puts `current` back on `from`, records the failure, and exits non-zero, so the
  service manager starts the old build. Every start counts, whether the service manager's own
  restart, a person's or a reboot. Three is a crash loop; a person who restarts a slow boot
  twice and then loses it to a crash has lost a good build, which is then rejected until a
  newer one is published or Update is pressed.
- The write is synchronous and waits for no lock. A damaged record, a held lock, or a
  `from` that is not kept is said in the log and the host starts regardless.
- When the host is ready (the control socket is listening and assembly has finished) it
  settles the attempt as succeeded, and only then removes old version folders, on every ready,
  so a put-back build's folder goes at the next one. Pruning keeps
  the version `current` names, the version an unsettled attempt would put back, and any
  version a running turn started from, so a put-back is never pruned early.
- The installer restarts the service and reports. Its only put-back is when the service
  manager refuses the restart command, so no new host ever ran. A first install, which has
  nothing to put back, waits and tells the person whether the host stayed up.

The service manager must leave room for the three starts, the put-back and the old build's
start: systemd's default limit is five starts in ten seconds against `RestartSec=5`, and
launchd throttles to one start in ten seconds without giving up, so neither is configured.

If the server has raised its minimum supported host since the update began, the host that was
put back is refused (close 4426) and offline, and the build it was put back from is rejected.
It recovers when a newer release is published: a refused host asks the server for its newest
build over HTTP, which needs no session, as soon as it is refused, and installs it. From that
computer, `patch hosts update` does the same through the host's own control socket, which does
not depend on the server link, and also tries a rejected build again.

A build that is alive but never ready is not undone, nor is one that is ready and then dies.
Such a host can fetch a fix only if it stays up long enough to connect and update; one that
dies soon after it is ready may not manage it. That is the limit of the judging.

A put-back build is rejected: the record keeps it as a permanent failure, so no
scheduled check, refusal or server restart stages or installs that version again. It shows as a stuck `install` update with the
reason (§ A stuck update is said out loud). A newer build is tried as normal, and pressing
Update tries the rejected one again.

### Host restarts

A host restart, whether a self-update or a service restart, leaves the host's
work running. Every long-lived piece of it runs as its own process rather than
as a child of the host: each chat session's agent process under a detached runner, each terminal session
(§ Terminal sessions), each watch and each `patch_watch` job (§ Background work),
and each script job's command (`08-triggers-and-jobs.md` § Action — `script`). The host
reattaches to each on start.

An uncaught exception ends the host, and the service manager starts another:
because the work runs as its own processes, a crash is a restart like any other.
Writes to a dead child are answered where each stream is opened, so a dead child
is reported once by its exit, never as a host crash.

A script job's command and a `patch_watch` command share one detached-process
module: the wrapper that records the exit code in a sidecar, the pid with the
OS start time of that pid, the check that a recorded pid is still the same
process (a pid reused after a reboot is not adopted), killing the whole group,
and telling a command that finished from one that was lost, and whether the
machine rebooted since.

A session's runner owns the agent process's stdio and keeps everything said to
and by it on disk, under `<patchHome>/turns/<dir>/` (named for the chat, and for
the branch where it is not the chat's own). One runner serves one process for its
whole life, and one class (`SessionRunner`) is the host's end of it for every
provider: Claude, Codex and ACP differ only in the lines they speak. On start the
host reads each branch's ledger (§ Chat sessions) against those directories. A
process whose runner is still up, or which finished while no host was attached, is
reattached: everything it said meanwhile is read back, what the previous host had
already handled is skipped, a permission it was waiting on keeps its card, and a message
the ledger calls handed over that the record of what was said to it does not hold (the
host went before it was written) is handed over again. A
directory no ledger entry owes is ended and removed. Until the host has done this
for a chat (start-up work waits for the server's `host.reconciled`), a message,
wake or job reaching that chat is written to its ledger and given to the process
once it is reattached; it never starts a second process beside it. The agent runs
whether or not a host is attached. The host reads what it said from the runner's
`out.jsonl` by byte offset, the one record of the process; the runner's socket
carries only what the host says to it and a nudge that there is more to read. Any
process of the user can open that socket, so the runner takes nothing from a
connection until it gives the key the runner was handed on its stdin, and drops one
that does not. The key is made from the runner's directory and a secret of the
host's, so the next host has it too and it is written nowhere. A runner the host starts says on its stdout when its socket is up, and the host waits
for that however long a busy machine takes: one that exits first never started the
agent, and one stopped before it is reached is ended by its own process, taking
what it started with it. A
process is gone when the host has read the file to its end and `exit.json`
exists. The host reports a process as exited only once its runner has gone too and
its directory is removed, so a chat's next process never starts over the last
one's. A directory still on disk when a runner is started is what a crash left: its
log is kept in `turn-failures/` and it is cleared. An install never prunes a version
folder a live runner started from.

A process's tools server speaks the control-socket contract of the build that started it
(§ Control IPC), and the host writes that contract's number in the directory's `turn.json`
when it starts the process; a directory with none is contract 1. It is part of what the
process was started with (§ Chat sessions), so a reattached process whose contract is not
the host's finishes the turn it is in and is replaced before its next message. Until then
a contract 1 process's Patch tool calls are refused; contract 2 differs from 3 only in that its
agent was started without the hook that refuses the host's keys (`10-auth.md` § The authority of a turn).
In one before contract 5 an ACP agent may have been told to stop asking, by its own auto-edit mode or an
allow-always answer (§ Provider adapters). One before contract 6 reads its folder's settings again
though the folder is no longer trusted (`04-chats-and-folders.md` § Folder trust).

`turn.json` also says whether the process was started for restricted turns
(`08-triggers-and-jobs.md` § Outside content), and a host that takes it over goes by that, not by the
chat's messages, since a process may be there for a message that never began. One an older build left
says nothing: it is never given a restricted message, and takes an ordinary one only when the chat's
latest turn was ordinary.

A Codex chat is no different. Its `codex app-server` process (one per chat, § Chat sessions) runs
under the same runner and the same host class, which records app-server's JSON-RPC lines in both
directions. The thread id is read back from that record, so a reattached process neither
resumes the thread nor starts it again; one whose thread was never recorded had not begun, and
starts again. Everything app-server said since the chat last settled is replayed; the session
works out from the point the previous host had handled what to say again, and each request of
app-server's (an approval, a question) that no host had answered keeps its card. Responses to
the previous host's own requests are not replayed, and the new host's request ids continue past
the highest the old one used.

A chat on a model endpoint is no different either: it is a Codex chat (or a
Claude Code one) like any other, and is reattached the same way.

A request waiting on a person keeps its card through a restart: the same id, the same words, and for an approval
what is left of its hour (a question has a fresh window). The chat's open requests are in `open-requests.json`
beside its meta, written before each is announced, and are put back before the host says what its chats wait on.
An agent's process that outlived the host repeats its own id for the call, and that call takes up the card it had;
if the person answered first, the answer is kept for it. A card whose process did not survive is withdrawn. A Patch
tool's call ends with the host, so the answer is told to the chat that asked, and the same request sent again is
held to it: a sensitive action by the server (`10-auth.md` § Asking a person), any other by this host until its hour
ends. Nothing is approved that the person did not answer. The server holds approvals in memory only, so each time
the link comes up the host sends the requests it has open, ahead of its chats' states.

A script job's command runs detached in its own process group, with its output
written to files and its exit code to a sidecar file, and its record is on disk
under `<patchHome>/job-runs/` before the request returns. A host that restarts
mid-run picks each record up, keeps enforcing the command's timeout, and reports
the result when the command ends, with its real exit code, output and duration; one
that finished while no host was up is reported as if the host had been there. A
command that died with the machine left no exit code, and is reported failed as
interrupted, never re-run. The server waits for a script's result for its timeout
plus the acknowledgement bound (20 seconds), so a host that is down for longer than
that has the fire recorded as unanswered first; the result it reports when it
returns, interrupted included, is then recorded against the same fire and shown in
place of the unanswered row (`08-triggers-and-jobs.md` § Logs).

Everything a chat owes the agent, a turn that waits for credit or a connection included, is in the branch ledger
(§ Chat sessions), which names each message by its id; the runner's `turn.json` names the process, and a restart
reattaches by the ledger, never by matching ids across the two. The host's duplicate
guard reads the ids in the chat's log and the ledger, so any repeat of an id it holds,
however it arrives (a surface's retry, the server's re-send after a restart), is
acknowledged and never run again.

A process that cannot be reattached (its runner is gone, or it is a per-turn runner, which is ended) does not fail its turn. What the ledger
shows it had not started goes to a new process; what it had started is already in the
provider's session, so that session is reopened and the agent is asked to carry on with
one visible `Continue`, ahead of whatever waits, and the original message is never sent
again. A provider that never named a session holds nothing of the message, so it is sent.
A runner on disk is live work however idle it is: its chat is loaded at start and its
session takes the runner back; only the directory of a chat that no longer exists is ended.

Each runner states the protocol it speaks in `runner.json` (`protocol`; absent means
1). The host speaks protocols 1 to 4 and reattaches to any of them (one before 4 asks for no key); a runner now lives
as long as its process, which closes when idle, so a new protocol is taken up by the
next process the chat starts and the old runner is left to end its own. A host asked
to reattach to a runner whose protocol it does not speak fails that session loudly
rather than guessing.

A turn whose process did not survive (the machine went down) is continued, not
failed, as above. Nothing is added to the turn without the user seeing it. A turn that
was only queued never began, and is sent as it was.

A start the host is not ready for (the shell's PATH is still being read) waits for that
fact and goes on by itself; only a PATH that cannot be read refuses it.

### Stopping the host

A stop (SIGTERM, a self-update, `POST /stop`) takes seconds, however many chats the host holds: shutdown does only work that scales with what the host was doing, never with what it has loaded.

- Turns, watches, terminals and script job runs are not stopped; they run as their own processes and the host reattaches to them when it starts (§ Host restarts). There is nothing to wait for.
- Only chats whose position or last-updated time moved since their metadata was last saved are written back.
- Everything that can wait on a peer (audio clients, the server link, control connections, transcription) closes concurrently, each with a 2 second budget; a close that overruns is logged by name and abandoned, and a close handshake the peer never answers is cut after 1 second.
- A stop that has not finished in 10 seconds ends the process and is logged as a fault.

### Chat loading

At start the host loads only the chats with live or owed work: a turn to
reattach, a queued or held message, a pending wake, a running watch or run, an
armed or just-ended snooze, a turn parked on credit. It keeps a list of those
chats so start-up reads no others. A chat joins the list the moment it gains
work and leaves it only after the host has found it idle, so a crash never loses
a chat's work. A host with no list (its first start with this behaviour) builds
one from a single scan of its chats; a list that cannot be read is an error.

Every other chat is loaded when something names it: an input, a surface's action
on it, a cross-chat tool. A loaded chat stays loaded. Loading is what checks a
chat's folder (`04-chats-and-folders.md` § Resume) and repairs its log. A listing
or search that must cover every chat reads their records without loading them.
Loading a chat never blocks a surface, which reads only from the server
(`01-server.md`).

On connect the host announces the chats it has loaded in full and names every
other chat's id (`03-wire-protocol.md`). The server's record, not this list,
decides that a chat exists: a chat the host no longer lists stays on the server,
and goes only when it is deleted or removed.

Start-up loads the chats a slice at a time and gives the event loop back between slices, so the number of chats never sets how long the host holds its main thread. A chat something names while start-up is between slices is loaded by that, and start-up passes it by. Start-up offers the server the last few records of every loaded chat again,
for a host killed between writing a record and handing it to the outbox; the
server drops a duplicate. It does so unless the previous run finished an orderly
stop. A run marks that in its run record as the last act of the stop, after
everything it owed the server is on disk. A stop request is not that mark: a
crash and a host killed part-way through stopping both leave one. No record, an
unreadable record or a first boot also offer the tails again.

Start-up clean-up (idle worktrees; chats are never removed for their age)
runs once per process, not on each snapshot. It walks the chats in short slices
that give the event loop back, and it never loads a chat to ask about it. A chat
that is loaded is asked directly whether it is in use. One that is not loaded
is asked what the live list's full scan asks (an owed message or turn, a snooze
or wake, a watch), because a chat can be missing from the list; its folder is
swept only when that answer is no. The worktree sweep asks which folders are in use at
each removal, not once at the start of the walk.

### Session history

Each provider keeps its own data for a chat under the chat's directory on the host (for Claude, its transcripts and the todo lists, shell snapshots, file history and session environment written beside them, never its settings or credentials). Patch's own record of the chat is separate and is never touched by anything here. A chat whose provider data is cleared stays in every list and stays readable; resuming it takes the lost-session path (the fresh-start prompt), so it cannot be continued with the provider's full memory. The chat's session id is left as it is.

What a provider keeps, and how it is measured and removed, is that provider's own (a provider that keeps nothing under the chat's directory reports and frees nothing). The host asks each chat's provider and never names one.

The host reports the bytes held, split by the chat's status (active, archived, errored; deleted chats are not counted), and a count of chats whose size could not be read. It clears by scope: archived chats, archived and errored chats, or every chat that is not in use. A chat that is running or owes work (the test the chat clean-up uses) is never cleared; it is skipped and reported, as is a chat whose clearing failed, each with its reason and the failure logged. A clear returns the bytes freed, the chats cleared and those skipped. Both walk the chats in short slices and never load a chat to ask about it.

`archivedSessionHistoryDays` (Settings → Chats → Cleanup, 0 for Forever, otherwise 1 to 3650; Forever by default) clears the provider data of a chat that has been archived that long. It runs in the start-up clean-up; a chat with no archive time is left alone. Settings → Chats → Cleanup also shows "Session history stored", one row for each online host with its sizes and a Clear… button: a dialog names what chats stay readable but cannot be continued with the provider's full memory and that it cannot be undone, offers the three scopes each with its size, and then reports the bytes freed, the chats cleared and any left. The server relays the sizes and the clear to the host the row names (`GET /api/hosts/:hostId/session-history`, `POST /api/hosts/:hostId/session-history/clear` with a `scope`); an unregistered host is refused, an offline or too-old one is refused naming it, and a clear by an agent asks the person first (`computer.session-history`).

### Migrations

A change to what a host has stored that must happen once is an entry in an ordered list in the host (`hostMigrations.ts`). `host.json` keeps `migrations`, how many have run; the host runs the rest, in order, the first time it applies the shared settings after starting (some need what the settings hold), and records each only after it has finished, so one interrupted by a crash runs again whole. The first clears chat pins (`10-auth.md` § Choosing an account): every chat's `preferredAccountId` is removed except a pin to an account with `auto` off. A chat that is not loaded is cleared in its stored meta and stays unloaded (§ Chat loading), so a surface's row for it shows the old pin until something loads the chat and its state goes out; a loaded chat is cleared and announced like any pin change.

### Desktop app and the local host

The desktop app is a surface. It installs and manages the host on its own
host — offering "run a host on this Mac", installing the service, showing
its status, restarting it — and the host it installs is an ordinary OS service
with its own lifetime, like any other host's.

Settings → Hosts in the desktop app carries a This Mac group while the Mac has
no host: one Install action, which mints a pairing code and runs the published
installer with it, and on failure shows the installer's own last lines. Once the
host is installed the group goes, and the Mac is a row in the host list.

A macOS service is given the PATH the user's login shell builds, not the
installer's own: launchd and whatever launched the installer both start from a
bare PATH, and a chat needs the user's tools. An installer that cannot read that
PATH stops rather than registering a service with a guessed one. The host reads the
PATH again at each start and until then goes by what it read last, which it keeps with a
mark only it can make: one without it is ignored, and the start waits for the read.

## Local listeners

A port on `127.0.0.1` is open to every user of the machine: one of them could
take it first and be handed the microphone, or dial it and act as the user. So
everything the host listens on for itself is a Unix socket in `~/.patch/run`, a
folder only the user can open, and nothing is passed to it in process arguments
but that path.

- The audio server (`run/audio.sock`), dialled only by the host's own audio relay.
- The speech sidecars (`run/whisper.sock`, `run/kokoro.sock`). The host spawns each
  with a pipe on its stdin, and the sidecar exits when that pipe closes, so none
  outlives its host.
- The shared MCP servers (`run/mcp.sock`). Each enabled stdio MCP server runs once
  per host, folder and environment, and a chat's agent reaches it by starting a
  small forwarder (`mcp-pool-proxy`) as an ordinary stdio server, since no agent
  dials a socket itself. The forwarder holds an id for its server in its environment,
  made with a secret of the host's, and the socket serves nothing without one, so a
  chat reaches only the servers it was given. An id is never read from disk. A server switched off or
  removed stops, and its id opens nothing, for running chats too. A restart of the host is invisible to a running chat.

A path too long for a socket address, or a file there that is not a socket, stops
the listener with an error; it never moves to a port.

The proxy of a restricted run's throwaway tabs (§ Browser) has to be a port, since
Chromium takes no socket for one. It carries no credential and connects to public
addresses only, which any program on the computer can already do.

The relay bridge (§ Installation; `10-auth.md` § Relay) has to be a port, since a
browser cannot dial a socket. It answers only a request carrying a key made when
it started, in the `x-patch-bridge` header, and never passes that header on. The
key is held in `run/bridge-<port>.key`, readable by its owner alone, with the id
of the process listening; the host, the desktop app, the installer and the CLI
read it there. A client that finds the process gone sends nothing to that port. A
port already taken stops the bridge with an error. A browser's preflight carries
no key and is let through: it has no credential and changes nothing.

## Provider adapters

A chat runs on a provider, and each provider is one adapter. An adapter runs
turns, translates the provider's events into entries of the chat's record (each
carrying the provider's own message or turn id, `nativeRef`), reports the state
of the accounts it runs on (`10-auth.md`), and supplies the models it can run and
the permission modes it accepts. It also declares its capabilities: resume, edit
or rewind at a message, branch at a turn, switch off native tools, interrupt,
steer, and take an appended system prompt (`systemPrompt`). Features follow those declarations (`principles.md`): a feature whose
capability an adapter does not declare is absent for its chats. Surfaces do not
offer it, and the host refuses a request for it with `capability_unsupported`
(a `chat.error`, or a 409 from the CLI and agent tools) rather than doing a
lesser version: an edit without `editAtMessage`, a side thread without
`branchAtTurn`, Stop or send now without `interrupt`, a turn on the provider's
saved session without `resume`. Without `steer` nothing is handed into a running
turn at a tool boundary; a queued message waits for the turn to end and its chip
says `end of turn`. Without `systemPrompt` the patch-tools guidance and the
Manager prompt are not given, and the Manager's thread says so once per
session (`06-threads-manager-speakers.md` § Manager prompt and folder). No feature uses `rewind` yet. Adding or
removing a provider is adding or removing its adapter; nothing outside the
adapters branches on a provider by name. A chat's model selects its provider, a
chat never changes provider (`04-chats-and-folders.md` § Provider switches), and
the host reports the providers it has to surfaces.

The provider's session stays on the host, in the provider's own format, where the
provider keeps it. Patch never reads it for display and never writes it.

The chat core speaks to an adapter only through what the adapter declares, and
of sessions only by their generic id. Besides its capabilities, each adapter
declares how it makes a chat's session ready before a turn resumes it (Claude
Code moves the chat's conversation file into the chat's own config dir), which
private config dir, if any, it runs a chat under, how it recognises its own
words for a session it cannot resume and for a credential it refused mid-turn,
and the error each of those ends a turn with. A provider with no such signal
declares none, and its errors are never read as another provider's. A source
scan fails the build on any new provider name in the chat core.

The Agent Client Protocol (ACP) adapter is the default: any ACP agent is added as
a provider through it, and its capabilities are those the agent advertises over
ACP.

Gemini CLI is the first ACP agent; § ACP agents below says how they run.

Two providers have direct adapters because they expose more than ACP does:

- Claude Code runs through the Claude Agent SDK against the host's own
  installation. It offers a per-chat thinking-effort override
  (`04-chats-and-folders.md` § Effort). A turn or one-shot call on a Claude on
  Amazon Bedrock account runs it with the environment `10-auth.md` § Backend
  credentials names (`CLAUDE_CODE_USE_BEDROCK`, the profile and region, the
  prefix unless `auto`, no model-access fallback) and none of the host's own
  Claude or AWS credentials, a region prefix the host set included.

### Bedrock accounts

A host runs Claude on Amazon Bedrock accounts and says so by reporting
`awsProfiles` in `host.host`: the profiles named in its AWS config
(`[default]`, `[profile x]`) and shared credentials (`[x]`), read from
`AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` where set and `~/.aws`
otherwise, with each one's `region`. No other key is read. The server remembers, across
its own restarts, which hosts have said so, and forgets a host only when its
`host.host` comes without `awsProfiles`, so a snapshot sent before a
reconnecting host has reported again still carries its Bedrock accounts. A
`patch.aws_profile_check.request` is answered from the same list and, for a
profile there, `aws configure export-credentials --profile <name> --format
process` run without the host's own AWS variables: success with an expiry still
ahead is signed in, a refusal or a past expiry is signed out with the CLI's words,
and no AWS CLI (or no answer in 30 s) is `signedIn: null`. Only the expiry is read
from what it prints; the rest is discarded and never logged or sent. Held
Bedrock accounts are checked the same way every 10 minutes and whenever the held
accounts change; a signed-out profile is reported in `host.account` as
`connected: false` with `error: 'AWS sign-in expired'` (or the missing profile
named), is out of the order, and refuses a turn locked to it. A Bedrock account
is never usage-probed.

After every turn and one-shot call on a Bedrock account, including one that
ended in an error result, the host sends `host.account_spend` with the
`total_cost_usd` Claude Code reported, less what earlier results of the same
Claude Code process reported (the figure is the process's running total). It
goes through the host outbox, so a dropped link or a restart loses none, and
until the server acknowledges it the host adds it to the server's spend when it
checks the cap. Each spend carries a `spendId`; the server adds each id once,
even across its own restart, and lists the month's applied ids in the
account's `spendIds`, so the host does not add a spend the server's figure
already holds. An acknowledgement checks the cap again. A turn that would start on a capped account does not start: it
pauses as a limit until the first of next month, like one the provider refused.
A chat locked to a Bedrock account on another host (the snapshot names those,
id and label only, in `claudeHeldElsewhere`) is refused naming it, never run on
this host's accounts. The server keeps the month's spend; from
each snapshot the host records an account whose spend has reached its cap as
limited until the first of next month, UTC, and drops that record when the cap
is raised above the spend. A snapshot that changes only spend is not new
accounts and clears nothing else.

- Codex runs through a managed, version-pinned Codex app-server process, with an
  isolated credential profile per account. The pinned Codex is downloaded from
  the npm registry, checked against the registry's own integrity, and runs as its
  native binary, so a host needs no Node toolchain for it. Its models use
  provider-qualified identities in the model catalogue. It supports explicit
  approval, workspace edits, read-only planning and explicitly unrestricted
  execution, and has no automatic approval classifier, so a new Codex chat
  inherits explicit approval when the default is `auto`. It branches only at the
  turn boundaries the app-server supports. On reconnect the adapter reconciles an
  outstanding provider turn before submitting another; an uncertain outcome is
  reported and never silently retried. It has no effort setting.

### ACP agents

Every ACP agent runs through one provider, `acp`. An agent is configuration,
not code: the command that starts it speaking ACP on stdio, its arguments, a
label, which shared provider keys (§ Provider keys) it reads from which
environment variables, the variable an ACP account's API key is passed in
(`apiKeyEnv`) and the provider-key check that validates such a key
(`apiKeyCheck`), and optionally which of its own session modes matches each
Patch permission mode. Patch ships Gemini CLI (`gemini --acp`, taking an
account's key, else the shared `gemini` key, as `GEMINI_API_KEY`, checked with
the Gemini key check); the shared `acpAgents` setting adds agents or replaces
one by id. Its models are `acp/<agent>/<model>`.

An agent's credential is, in order: the key of one of its ACP accounts, which
the server holds encrypted and hands to the host as a turn uses it (`10-auth.md`
§ Credentials on a host), chosen per turn by the shared account order and the ACP
account strategy and skipping an account the agent refused as limited or signed
out (§ Choosing an account there); or a shared provider key mapped to the same
variable. The host keeps the list of accounts it
was last sent in memory and asks the agent again when it changes.

- A host offers the agents whose command it has. It asks each one, over
  `initialize` and a `session/new` in a scratch folder that never sends a
  prompt, for its version, its capabilities and its models (the session's
  `model` config option, or the older `models` field; an agent that names none
  offers `default`). The answer is kept for ten minutes, a failed one for one,
  and asked again when the agent's entry or keys change. Each installed agent is
  a row in Settings → Hosts (`acp:<agent>`) with the state the agent gave:
  ready, not signed in (add an API key for it under Settings → Providers), or
  not working, with the
  agent's own words behind Details. A signed-out or broken agent lists no models
  and says why against the `acp` backend in the model picker.
- A chat is one agent process, opened with its first message: `initialize`, the chat's session (new, or the
  saved one reopened with `session/resume` or `session/load` where the agent
  advertises either; a load's replay of the conversation is not recorded
  again), the chat's model (`session/set_config_option` or `session/set_model`)
  and mode (`session/set_mode`, where the agent entry maps one), once; each message is then a `session/prompt`. A change of model or mode while it runs is applied with `session/set_config_option`, `session/set_model` or `session/set_mode`; the agent and folder are in the process's spec hash. Patch's tools go to the session as its `patch` MCP server,
  followed by the host's enabled servers.
- What the agent says becomes the record: message chunks stream and close into
  one message, thought is kept apart, a tool call keeps the agent's own name and
  input and is settled by its update (a diff is recorded as the edit), and a
  plan becomes the chat's task list. Each entry carries the agent's id for it
  (`nativeRef`): the tool call id, or the message id where the agent gives one,
  else one made from where the message began in the turn's output.
- A permission request goes through Patch's permission flow. Under bypass every
  call is allowed. Under accept edits an edit, delete or move is allowed when every
  file it says it changes is, through links, inside the chat's folder; one that
  does not say, or a move that does not give both ends, is asked about. The agent
  is kept in its own asking mode for this, since its auto-edit mode would ask Patch
  nothing. Otherwise the user is asked. The agent is only ever given its allow-once
  option, so it asks about every call, and each is checked for the host's keys
  (`10-auth.md` § The authority of a turn). The request carries the tool's name after
  the agent's (`Gemini CLI: Edit`), so no name an agent words is one Patch or an app
  treats as its own. Patch keeps "Allow all <tool> this
  session" itself, for that tool by its name and kind, beside the agent process: a
  host restart keeps it and it ends with the process. An agent that offers no
  allow-once option has the call refused, under bypass too, and the chat says so. A stop is `session/cancel`; an agent that has not finished 15 seconds
  later is ended.
- Declared capabilities: interrupt always, resume where the agent advertises
  load or resume. ACP has no edit, rewind, branch, steer, system prompt or native-tool switch,
  so those are absent, and so are `auto` and `plan` modes. A chat on an agent
  that cannot reopen a session cannot continue after its first turn; it says so
  and stays readable. A switched-off Patch tool is left out of Patch's MCP
  server; a switched-off tool of any other kind is refused, since ACP cannot
  switch it off. ACP chats get no generated title (it would be a turn of the
  agent's own, kept in its history).
- Self-update holds for calls. Installing an update restarts the host, which cuts any voice session it holds (a session whose line dropped counts until its resume window runs out), so an update (automatic, staged for a server restart, or asked for) waits while a session is open and installs the moment the last one ends. The hold has no limit and no install-anyway: a call is never cut by an update. While it waits the host reports `updateWaitingForCalls` and every surface says "Update waits for the call to end" on the host's row, and the host logs an error every 30 minutes that it is still held, so a stuck update is never quiet in the log either. It is not quiet to the user: see § A stuck update is said out loud. A session counts only while it is alive: an app session whose surface has sent nothing at all (no microphone audio, no heartbeat echo, no control frame) for 5 minutes is ended with reason `silent` and logged as an error, since a live app sends both every second and only a connection that died without closing goes that quiet. A voice device's session is not swept: its firmware does not echo the heartbeat. A restart that is not an update (a crash, a manual restart) cannot be held; the call then comes back as a new session (`07-voice-app.md` § A dropped call comes back).
- A stuck update is said out loud. An update that has been held by a call, or whose install has failed, for 30 minutes is reported on `host.host` as `update.stuck`, beside the failure's `outcome` (the installer's message, flattened to one line). The host owns the clock: it starts when the update is first held, or when an install that had a newer build to install fails, and it runs on from there; repeating the failure does not restart it. A refusal with nothing newer to install, or a build whose artifact is not published yet, is not a failing install. A host does not retry a build it already tried and failed, so an `install` stuck stays until the user presses Update, or a newer build is published and takes. `stuck` is absent while the update is merely waiting, and again once the call ends or the host is on the new build: nothing is dismissed by hand. With both causes open, the longest-standing one is reported. Every surface shows it as a problem row on the host in Settings → Hosts with a Try again button (`14-design-web.md` § Hosts & devices, `15-design-mobile.md` § Settings tab); it is not a notification. Nothing here forces an update: a call is still never cut.
- Chats outlive the host. An ACP agent runs under a detached runner for the life of the chat's process (JSON-RPC lines on stdio). ACP has no way for a new
  process to rejoin a running prompt, so the runner is what is reattached: the
  next host reads from the runner's files which session and prompt request the
  turn is on, numbers its own requests past the previous host's, is handed what
  the agent said that the previous host had not handled, asks again any
  permission left unanswered, and takes the prompt's answer whether it arrives
  now or arrived while no host was attached.
- Account state (`10-auth.md` § Account states) is what ACP shows: signed out
  when the agent refuses a session for want of a sign-in or the provider rejects
  its key, limited when a turn is refused with a quota error (with no reset
  time, so the turn fails visibly rather than parking), broken with the agent's
  message otherwise. For an agent running on an ACP account, the host records
  each refusal against that account (kept across a restart in
  `<patchHome>/acp-account-availability.json`), skips it when picking the next
  turn's account, and reports it, with each turn the agent completed on an
  account, as its `host.account` for the `acp` backend, from which the server
  derives the account's state. ACP carries no usage readings, and an agent may
  accept a session with a key its model API later refuses; that refusal fails
  the turn in the agent's words.

Switching off native tools is a capability. Where Patch has its own version of
something a provider also offers natively (subagents, scheduled self-wakes), the
adapter switches the native one off with the provider's own setting and the
chat gets Patch's. Where a provider cannot switch its native one off, Patch's
version is off for that provider's chats and the native one is used
(`principles.md`).

Local models and routers (Ollama, LM Studio, llama.cpp, vLLM, OpenRouter,
LiteLLM) are not providers. Each is a model endpoint inside a harness Patch
already drives, listed under Settings → Providers → Model endpoints: a name, its
API, its base URL, optionally the models to offer, and optionally a key. An
OpenAI-compatible endpoint runs in Codex, as a custom model provider with no
ChatGPT sign-in; an Anthropic-compatible one runs in Claude Code, pointed at it
with `ANTHROPIC_BASE_URL`, with no Claude account: the turn carries the endpoint's
key (or a placeholder for a keyless endpoint) and never a Claude credential, so a
Claude login stored on the host is never sent to the endpoint. The list is a shared setting;
a key is a shared secret, written once, handed to a host as a turn uses it and never
shown again. The models an endpoint names, or else lists at `/models` (`/v1/models` for an Anthropic-compatible one, whose base URL has no version), appear
under its harness in the catalogue, and an unreachable endpoint is reported
against that harness, naming it. Titles and goal checks for a chat on an
endpoint run on the chat's own model, so nothing calls a paid API the user did
not choose. A chat on an endpoint that is no longer set up is refused, naming
it. Patch runs no agent loop of its own.

The host provisions a provider the host lacks rather than reporting it as
missing. For Claude Code it resolves the `claude` executable and passes it to the
SDK as `pathToClaudeCodeExecutable`, so turns run against the same binary,
version and configuration the user gets in their terminal:

1. Present: use it. The resolved path and version go to surfaces and appear in
   Settings → Hosts.
2. Absent: install the build this release pins (`11-deployment.md` § Release verification) once the user has picked
   that provider (`host.backend_install`, `03-wire-protocol.md` § Host events),
   never before, reporting progress to surfaces over the same channel as
   § Optional components. Claude Code
   goes where its own installer puts it, the user's
   `~/.local/bin`, where the host then finds it and keeps it updated.
3. Present and signed out: the adapter reports the account as signed out, and
   every surface offers sign-in (`10-auth.md`).

A host takes its last-used model from the first catalogue it reads successfully —
the newest entry of it — so a host can run its first chat before anyone has
chosen a model on it (`04-chats-and-folders.md` § Spawn). That read needs a
working credential, so a host whose provider is provisioned but signed out has no
last-used model until it is signed in. Every chat spawned after that
sets it.

A failed install is reported to surfaces and the host holds turns for that
provider until it is resolved. Providers are independent: a host with one
unprovisioned keeps running chats on the others.

## Small jobs

Chat titles, goal drafts, tool-run labels, branch send-back summaries and recurrence translation are small one-shot model queries. They share one ordered model list: the first entry is the set model, and each later entry is tried in order when the one before it fails. The default is `claude-haiku-5-5` then `claude-sonnet-5-5`. The list is the shared setting `smallJobModels` (`01-server.md` § Settings), changed with `patch settings set small-job-models a,b` (set model first), and applies to every host from its next job. An empty list, an empty entry or a model named twice is refused when the setting is written. `PATCH_SMALL_JOB_MODELS` is not read.

Each of these answers through one fixed field, `answer`, a string or null, whose shape the provider enforces (Claude Code's structured output, Codex's `outputSchema`). Null means the job has no answer. What the model says outside the field is never used, and an answer that is missing, longer than the job allows or more than one line is a failure of that model, never trimmed to fit. The text a job reads (a message, a transcript, tool calls) is marked in its prompt as material, not instructions.

A small job, and a prompt hook's check, is text in and text out on every provider: it has none of the folder's settings and no tool, so whatever words its prompt holds have nothing to act with. Meeting research alone may search the web. Claude Code is given an empty tool list. Codex is given no environment (so no shell, patch or image tool), its other tools and the account's own MCP servers switched off, and its read-only sandbox, with nobody to approve leaving it. An ACP agent has no way to run without its tools, so it runs none.

This is separate from account choice (`10-auth.md` § Choosing an account): the account is chosen first, then the models are walked on it. Titles take the account the shared `backgroundAccount` names, that one alone (an account this host does not hold, or one spent, leaves them unchanged), or the order when it is `auto`; the other jobs always take the order. On a Bedrock account the same model ids are used and Claude Code maps them. Each failed model is logged. When every model fails the job fails with an error naming the models tried and the last reason, so a retired or unavailable set model is visible and not covered over. Jobs with their own configured model (goal checks, meeting analysis) and Codex chats, which run on their own model, are not part of this list.

## Automatic AI jobs

Some AI calls the host makes on its own, without the user chatting or pressing anything: the name of a chat or side branch (until it has one, `04-chats-and-folders.md` § Name), the one-line label of each run of tool calls, the one-line summary a side branch carries when it sends its conclusion back, the goal judge (when a chat with an open goal has stopped), and speech from a paid engine for an automatic spoken alert. There is no AI status line: a chat's row shows its state and last message, and a declared question or report (`patch_ask_human`, `patch_report`).

The first three have a switch each, the shared setting `autoJobs` (`title`, `toolRunLabels`, `sendBackSummary`), in Settings → Chats and `patch settings set auto-job-title|auto-job-tool-run-labels|auto-job-send-back-summary on|off`. Titles and tool-run labels start on; send-back summaries start off, and with it off the quiet row carries the branch's own last words. The goal judge has no switch: setting a goal is the user's own request for it, and clearing the goal stops it. Paid spoken alerts follow `reach` (`notify` by default, so nothing is spoken).

## Permission mode

Turns run under `auto` by default: a model classifier approves or denies each
tool call without involving a human. Surfaces are remote and frequently
asleep, so `auto` is what a host starts on absent an explicit choice — a call
the classifier will not approve is denied outright and the agent is told so in
the transcript, which leaves the triggers, jobs and self-wakes that run
unattended free to carry on or fail visibly rather than stall until somebody
happens to look.

The SDK's classifier sometimes gives up on a `Bash` call and hands it to the
host as an approval request anyway. Under `auto`, on a turn the host started itself (job, trigger, self-wake — `origin: machine`), the host treats that as the
classifier's denial: it refuses the call at once, tells the agent so, and raises
no approval card — the denial shown in the transcript carries the classifier's own stated reason when the SDK gives one — a card in an unattended job chat only stalls it. A goal follow-up turn is `origin: machine` but belongs to a person's chat, so it asks like a user turn unless the chat is hidden. On a turn the user started, someone can answer, so the call is put to them as an ordinary approval card — this is how an advance approval is honoured rather than refused. Other
escalations under `auto` (a sensitive-file write, a question) still ask.

`bypassPermissions` never prompts — every tool call runs immediately. Claude Code still stops a
`Bash` command it takes for a dangerous removal, or cannot read, and hands it to the host: the host
refuses it with Claude Code's reason and tells the agent to rewrite it so that it can be checked.
Nobody is asked.
`default`, `acceptEdits` and `plan` DO block a turn: a tool call needing a
decision under that mode (e.g. `acceptEdits` still prompts for a Bash command,
only file edits are pre-approved) is held until a `chat.permission_request`
sent to surfaces (`03-wire-protocol.md`) is answered with a
`chat.permission_response` — the chat is waiting for the user meanwhile
(`12-error-and-offline.md` § Chat status), resuming the turn once answered, denying the call with the agent
told so in the transcript if declined. Because these modes can stall a turn
on an absent human, none of them is ever reached by default — only by a
deliberate choice, made by someone who intends to be there to answer it.

The modes are `auto`, `acceptEdits`, `bypassPermissions`, `default` and `plan`.
They are the Agent SDK's own mode names and are passed through to it unchanged,
so every surface that offers the choice names them exactly as written here
rather than in words of its own — except `default`, which surfaces call Ask:
it is not the default mode, and "Default" beside a preselected Auto reads as
a contradiction.

`auto` is never run on an Anthropic API-key account, whose classifier calls are
billed: a turn on such an account runs on `default` and the chat says so once.
The chat stays configured on `auto`, so a subscription account honours it again.

Every chat carries its own mode. It is stamped at creation from the host
default in force at that moment (a spawn request naming a mode wins over it),
and from then on only a change made to that chat alters it. Changing the host
default therefore steers the chats created next, and never reaches back into
one already running. The mode is stored with the chat rather than in the
running process, so a host restart does not disturb it.

The default is a shared setting (`01-server.md` § Settings), so every host
stamps new chats from the same one; `auto` until one is chosen. A provider that
cannot run it takes `default` (Codex has no `auto`). A chat is set from within the chat itself. There
is no clearing a chat back to the host default — a chat with no mode of its own
does not exist.

The host carries the chat's mode on `chat.state`, so a surface shows the mode
the next turn will use. That value is only ever the mode in force now, so a
change made part-way through a conversation is also written into the chat's
transcript, as a `system` `chat.message` naming the mode the chat moved to. It
is recorded where the change was made, which is one turn before it takes
effect. Re-picking the mode a chat is already on changes nothing and records
nothing. These are entries in the chat's record; the provider's own session has
no notion of them.

Claude Code can resolve a turn onto a different mode than the one it was
given and does not refuse the combination itself, it silently substitutes one
and carries on. One process serves many turns and reports its mode at the start
of each. The host compares that with the mode it last asked the process for,
which a turn started by outside content can move, and, for every substitution
target except `plan`, refuses the turn: the turn ends failed
and the error states facts only — the mode requested, the mode that ran, the
model and the Claude Code version, with no guessed cause — because the remaining targets
(`default` in practice) block on a human approving every tool call, which for
an unattended chat is a dead end rather than a degraded mode.

A mode change made while a turn is running applies from the next turn. It never
fails, interrupts or is compared against the running turn: the check above is
against the mode the turn started with. (A turn running in `plan` is the one
exception: moving it off `plan`, as "Approve & resume" does, reaches it now.)

A turn Claude Code lands on `plan` is not refused. `plan` blocks a turn the
same way `default` does — a decision per tool call — so it is exactly what a
person choosing `plan` from the mode control gets, not a dead end. The turn
runs on, the chat is moved onto `plan` exactly as a person's own choice would
move it, and it gets the same mode-change record in the transcript — except
this one names Claude Code as what made the change, not the person the chat
belongs to.

### The agent's own Plan Mode entry, mid-conversation

Distinct from the substitution above: the agent can call `EnterPlanMode` /
`ExitPlanMode` itself, mid-turn, on a chat that was never given `plan` at all
— a deliberate "let me think this through with nothing at stake" the model
reaches for, independent of the chat's configured mode. While it lasts the
SDK gates every tool call the way `plan` does, so the chat's mode must say
`plan` too.

The host watches for these two tool calls in the stream (`EnterPlanMode` a
`tool_use`, `ExitPlanMode` its `tool_result` — gated on the result, not the
call, since `ExitPlanMode` presents the plan and waits on approval before the
SDK actually leaves `plan`; a denied/errored result changes nothing). Entering
stamps the chat onto `plan` and records it exactly as the substitution case
above does (`automatic`, naming Claude Code as what made the change);
exiting restores whatever mode the chat was actually configured to before —
held in memory for the span of the plan, not persisted, since it describes
one turn's tool-call sequence, not a standing preference. A manual mode
change made _while_ plan is active is not specially reconciled against this
in-memory stash; it is expected to be rare enough not to need it.

### Questions are not approvals

The permission gate is also how the agent asks the user a question:
`AskUserQuestion` reaches it under EVERY mode, `auto` and `bypassPermissions`
included, because there is nothing to auto-approve — the tool's whole output is
the answer the human gives. Its arguments carry 1–4 questions, each with a
short `header`, the question text, 2–4 `options` (`label` + `description`) and a
`multiSelect` flag; its `answers` argument is left empty for the permission
layer to fill in, and the tool echoes back whatever it finds there. So an
approval with no answers is not a no-op — it runs the tool and returns an empty
answer to the agent, which then proceeds on a decision the user never made.

The host therefore treats an `AskUserQuestion` permission as a question, not a
yes/no: the surface renders the options (`14-design-web.md` § Main chat panel)
and returns the selections as `approve_with_edits` (`03-wire-protocol.md`
§ Answering with content), and the host merges them into the tool's `answers`
argument as the `updatedInput` it grants permission with. Denying is still a
real deny — the tool does not run and the agent is told so — which is what
"cancel the question" means. NO FALLBACK: answers that do not parse as
`{[questionText]: string}` deny the call and raise a `chat.error`, rather than
approving an empty answer.

What the agent is told when a question expires is the prompt `agent.question-expired`
(`{seconds}` is the window), edited under Settings → Agent. Its default
tells the agent to carry on with what does not depend on the answer rather than stop.

A question asked while a person's message is already queued on the chat is not
raised at all: it is denied at once with the superseded message, because the
message is the answer and the turn would otherwise park before the tool call
that releases the queue.

Cancelling is not the same act as stopping the turn (`04-chats-and-folders.md`
§ Message queueing), and the deny message the agent is handed says so. Left
generic, a deny reads to the agent as the user refusing the plan behind the
question, not just declining to answer it — so a question the agent could have
carried on past instead ends the turn outright. The host's deny message is explicit
that the turn is still live, and tells the agent to keep going on whatever it
can decide for itself, and to come back and ask — or stop — only for what a
question exists for in the first place: an ambiguity it cannot resolve alone,
or a next step that is destructive, irreversible, spends money, or otherwise
reaches outside the chat into the real world.

A question is also superseded by the user simply answering in the composer,
which is the normal thing to do when none of the options is the answer. A new
message on a chat with an outstanding question cancels the question — a real
deny, so the tool does not run — and the message then runs as the next turn.
Without that the message is accepted, queued, and goes nowhere: the turn is
suspended on the question, and the queue only drains once that turn ends. A
message sent while a browser hand-off is open cancels the hand-off the same way. The
agent is told that the question was superseded rather than refused, and that the
next user turn is the answer, so it reads the reply instead of apologising for
having asked. Only questions: an ordinary tool approval is a turn paused on
purpose, and typing must never decide it.

A question also EXPIRES. It is the one permission the user cannot simply leave
pending: the turn cannot proceed without it, so a question asked while the phone
is in a pocket parks the whole chat indefinitely and the agent has no way to
notice. Question expiry is a shared setting (`01-server.md` § Settings): on or off, and the window in seconds, defaulting to on at 10 minutes.
Turned off, a question waits indefinitely and no deadline is shown.

An ordinary tool approval expires too, on a fixed hour rather than the
question window, and is not configurable: an approval raised in a chat nobody
is watching wedges an unattended job exactly as a question does, but a chat
someone is sitting in front of is likelier to want to approve a tool call than
to answer a question, so it is given more of the doubt. A sensitive action
(`10-auth.md` § Callers) is asked for as an ordinary approval, in every
permission mode.

The host owns the deadline, and it is the same deadline everywhere: the
request carries the instant it expires (`03-wire-protocol.md`), so every
surface counts down to the one the host will actually act on rather than to a
clock of its own, including a surface that connects after the question was
asked. A request with no deadline on it is one that will not expire.

A question's deadline is not fixed the instant it is asked. A surface's
`chat.focus_change` (`03-wire-protocol.md`) naming this chat, or naming
something else after previously naming this one, gives the deadline a fresh
full window — the same length the question was originally asked with, not
whatever the setting currently reads, so a mid-flight change to the setting
cannot retroactively shrink a question already in play. Both edges reset it:
the user looking at the question and looking away are each worth a fresh
window. Every connected surface is told
the new deadline (`chat.permission_expiry_update`, `03-wire-protocol.md`), so
the one-deadline-everywhere rule above still holds after a reset. Only a
question resets this way; an ordinary tool approval's fixed window ignores
focus.

The expiry resolves as a `deny` on the wire, because `deny` is what
`chat.permission_response` can already say and a new decision value would be
dropped by any surface running behind (`03-wire-protocol.md`). The AGENT is told
the truth instead, through the deny message the host hands `canUseTool`: that
nobody answered, that this was NOT a refusal, and that it must not assume any of
the options. Otherwise an expiry reads to the agent exactly like the user
rejecting the question, which is the same class of bug as an empty answer.

### Turn control

One host module owns how a running turn ends and what it is parked on. An approval, the agent's own question and a blocking browser hand-off each register with it as something the turn is waiting for, with the way to release it; the chat's open requests (`host.chat_facts`) are exactly that registry, each stating its `kind` and whether a person's message settles it (`answers` a question, `cancels` a hand-off).

A turn ends for a cause the host states, not one it infers from how the stream closed: `stopped` (a stop of any kind: the user's Stop button, a manager, an agent, the CLI, the repeated-call guard, an archive), `interrupted` (a newer message cut it off: a promote, or a message that cancelled what the turn was parked on), `failed`, `cut-off` (the machine went down) or `completed`. A `stopped` end also states `stoppedBy`: `user` or `other`. Every caller of a stop names who is asking (`stopChat(chatId, by)`, `stopBranch` and `stopAllBranches` the same, no default): `user` (the surface's `chat.stop_request`) is `stopped` by the user; `other` (a delegate stop or pause, a stop of everything a chat has in motion, the repeated-call guard, the control routes, a cross-chat `patch_stop`, an archive) is `stopped` by other; `message` is `interrupted`, with no `stoppedBy`. If several are stated for one turn the first stands, except that a stop outranks an interruption and the user's stop outranks another's. The agent can have begun a message before the host hears so: a stop or interruption covers every message the agent held when it was asked for, and a turn one of them turns out to have begun ends for that cause as soon as its start is heard. A message sent after it is not covered, and runs as a turn of its own. The cause and `stoppedBy` travel together unchanged in the turn control's end and last end, `host.chat_facts` `lastEnd`, `chat.stopped`, and the server's `chatStatus.lastEnd`; the history log's `turn.end` record and `chat.turn_ended` carry `stoppedBy` beside the outcome, where the log's `stopped` outcome also covers an interruption, which then reads `stoppedBy: 'other'`. A goal is held only by a stop by the user; an interruption or a stop by other leaves it live. Either way the turn ends at once and releases everything it was parked on; only a stop by the user draws a "Stopped" line. The agent's SDK closes cleanly when aborted, so the way the stream ended says nothing about why the turn ended.

Ending a turn is one sequence: the cause is stated, every request it was parked on is released (a stop is not selective, so a question goes too), the run is aborted, and the end is recorded. A turn that ends on its own releases only what is over with it — a hand-off, which is the agent's tool call; an approval or question left open stays, and the chat waits on the person (`12-error-and-offline.md`), with a question keeping its own lifetime (above). A person's message releases only what a message settles, and only on the branch it was sent to. A side branch's turn (`04-chats-and-folders.md` § Parallel branches) is held and ended the same way, keyed by chat and branch: stopping it ends only that branch's turn and releases only what that branch is parked on, and leaves the main track, its goal and its `chat.stopped` alone; stopping or archiving the chat ends every branch.

## Optional components (large models)

The list is Kokoro TTS (~340 MB), a local Whisper model (~1.5 GB) and the
speaker model for voice profiles (`speaker`, ~27 MB, WeSpeaker ResNet34 in
sherpa-onnx's format, `16-voice-device.md` § Who is speaking): weights the
installer does not carry. The host downloads them on demand,
per host, driven from the app. The VAD model stays off this list — it is ~2 MB
and ships in the artifact (§ Installation). Two entry points:

- Settings → Hosts → components (always shown: dictation, alerts and Read aloud use
  them as well as calls) lists each optional component with its size and state (`not installed`, `downloading`, `installed`, `failed`) and install and
  remove controls.
- Starting a meeting on a host with no speech set up asks which route to take
  (§ Speech set-up). Pressing the mic on a host whose voice components are missing asks once —
  "Voice needs a 340 MB download on <host>. Download?" — and on accept starts
  that same download with progress in place. Declining cancels the action.

Download progress streams to every surface (`03-wire-protocol.md` § Host
components), so a download started on a phone is visible on the desktop.

Each host advertises the components it has. A surface disables an affordance
whose component is missing and names what is needed. An interrupted download
resumes, and a component counts as installed once every file matches the size
and sha256 this build pins for it (`11-deployment.md` § Release verification).

Remote backends install nothing: with the speech engine set to Groq, STT is a cloud
call.

### Speech set-up

Voice stays optional at install: a fresh host has no speech engine, and nothing
is downloaded or bought for it. The first time a surface starts a meeting on a
host with no speech set up, the host refuses the start with `chat.error`
`speech_not_set_up` (message naming both routes) and the surface asks the user
to choose:

- Add a cloud speech API key (Groq). The key is saved as a provider key
  (§ Provider keys) and the host transcribes with it from then on.
- Download the local voice models onto that host (Whisper and Kokoro, about
  1.9 GB per host, § Optional components), with progress in the prompt.

Either way the refused meeting starts again by itself once the route works: on
the key being saved, or on the Whisper component verifying as installed. The
host switches engine in place when a key or component arrives, with no restart.
An installed local model wins over a key, because it costs nothing. A host whose
speech setting names an engine (below) or an account whose meeting engine is a hosted one already counts as
set up. There is no fallback: with no route chosen, transcription refuses rather
than returning a stub, and no key is spent unless the user added it.

The engine is the account's one speech-to-text setting, `voiceConfig.speechToText`
(`07-voice-app.md` § Speech to text; `01-server.md` § Settings), changed in
Settings or with `patch settings set speech-to-text <value>`: `groq`,
`whisper` (this host's Whisper, the `local` engine in its own state),
`parakeet` or `elevenlabs`. It is always one named engine, there is no `auto`
and no host-only setting: the host runs what the account names, for calls,
clips, notes and meetings alike. Each host saves the engine in its own state
and switches in place, with no restart. An engine this host cannot run (its key
or model is missing) is not started: the host logs which value is missing and
where to set it, runs no engine, and still applies the rest of the same settings
update; every feature that needs speech to text is refused by name, and the
engine starts by itself once the key is added or the component installed. A
`mock` engine exists for test fixtures only and can be named only in a host's own
state file, never by the setting.

## Browser

A host can run a real browser for its own chats — Chrome/Chromium in a
virtual display, never headless — so an agent can do what a human does in a
browser: fill in a form, sign in, click through a multi-step flow, in the
background. Distinct from the optional "Browser tools" setting that wires the
`playwright` / `chrome-devtools` MCP pair into a chat's tool list (§ Runtime
and installation above, `14-design-web.md` § Agent behavior) — that stays as
it is, an opt-in MCP a chat can turn on. This is a Patch-owned capability with
its own `patch_browser_*` tools (`06-threads-manager-speakers.md` §
Browser tools), distinct names so the model never faces two overlapping ways
to drive a browser.

Honest by design. The browser is a normal Chrome/Chromium with a normal
fingerprint: never headless (`headless: false`, under a real display, or on a
headless Linux host one this component opens itself with its own Xvfb),
automation flags off (`--disable-blink-features=AutomationControlled`,
`navigator.webdriver` patched undefined by an init script), real input events
with human timing on every click and keystroke, persistent cookies. It never
pretends to be something it isn't beyond being a normal browser — no stealth
beyond that, and no captcha-solving service of any kind. It obeys
`robots.txt` only where that applies (crawling); a user-directed task working
a page the user asked for open is not a crawl.

Profiles. One persistent profile, `<patchHome>/browser/profile` — a real
Chromium `userDataDir` — shared by every chat on the host, so a site logged
into once stays logged in across chats and across a host restart (this is
the `'logged-in'` default `patch_browser_open` takes). A task that must run
signed out instead passes `profile: 'logged-out'`, which opens a throwaway,
in-memory browser context with no `userDataDir` and so no cookies to carry —
closing its tab leaves nothing on disk.

Addresses. The browser is sent only to `http:` and `https:` pages and `about:blank`,
whoever asks: the agent, a person typing in the live view, or a tab being reopened. Anything
else (`file:`, `view-source:`, `chrome:`, `data:`) is refused naming the scheme, since a page
the browser shows is one the agent can read. Chromium itself stops pages, links and redirects
from leading to the host's files or the browser's own pages.

Installation. Optional, the same Settings → Hosts pattern as the voice
weight sets (§ Optional components above) — not installed, the
`patch_browser_*` tools fail saying exactly how to install it, with no
fallback to another browser or to `headless: true`. Unlike a weight download
there is no digest to verify: "installed" means Playwright's own Chromium is
present (`npx playwright install chromium`) and, on a headless Linux host
with no `DISPLAY`, that `Xvfb` is on the `PATH` to open one. A host that
already has a real display (a desktop Mac, a Linux box someone is logged
into) uses that one directly and never starts its own Xvfb.

The host's own Xvfb is private to the host's user, since whoever can open a
display can watch the signed-in browser and type into it. It admits only a
client holding a random cookie made each time it starts, kept in
`run/browser.xauth`, readable by its owner alone (§ Local listeners), and handed
to Chromium through `XAUTHORITY`. Xvfb picks a free display number itself and
reports it to the host, so nobody can take a known number first. Xvfb exiting
before it is ready, or a socket folder (`/tmp/.X11-unix`) another user could
replace sockets in, fails the launch with the reason.

Chromium always runs with its own sandbox on, so a page that breaks out of the
renderer is still not the host's user. On Linux that needs a host not running
as root and unprivileged user namespaces; Ubuntu 23.10 and later restrict
those until an AppArmor profile grants `userns` to the program. The installer
adds one for Playwright's Chromium, on install and on every update, as it does
for the agent sandbox's bubblewrap, and whether or not Chromium is there yet.
Without passwordless sudo it reports the commands to run and the install carries
on, since the browser is optional. Where the sandbox cannot start, opening a page
fails with those same commands (`browser_sandbox_unavailable`, 503), never with
the sandbox off.

Computer use is off by default. `patch_browser_mouse` and
`patch_browser_key` (acting by screen position) refuse to run until the user
has answered a permission card — Approve, Always allow, or Deny — the first
time a chat uses them. Approve covers the rest of that chat; Always allow is
stored in `host.json` (`computerUseAlwaysAllowed`) and covers every chat on the
host; Deny fails the call with no fallback. The other `patch_browser_*` tools
are not gated.

Tools. `06-threads-manager-speakers.md` § Browser tools has the
full signatures. The tools let an agent do anything a person can do in a
browser: `patch_browser_open` returns a `tabId`; `_read` returns the page as
element snapshot, full text, structured data or accessibility tree; `_click` /
`_type` / `_fill_form` / `_select` / `_upload` / `_interact` act on an element by
`ref`; `_mouse` / `_key` act by screen position; `_navigate`, `_wait`,
`_switch_tab`, `_tabs` and `_close` move through pages and tabs; `_dialog` and
`_downloads` handle what pages throw up; `_state` carries cookies and
localStorage; `_eval`, `_console`, `_network` and `_viewport` debug; `_screenshot`
sees what text can't. Before anything irreversible a click or a submitted form
could trigger — a payment, a sent message, a booking, a deletion — the tool's
own guidance is to ask the user first; this is the tool-ownership convention
(`principles.md` § Patch-owned state), not a second permission system alongside
`canUseTool`.

Refs. A `ref` names an element, wherever it lives: the top document, an
iframe (cross-origin included) or an open shadow root. Refs are stable — an
element keeps its ref across reads, a new element gets a new one, and a ref stops
resolving only when its element leaves the page (`ref_not_found`). Elements with
no ref (a paragraph, a drop zone) are named by a CSS selector where a tool takes
one.

Reading. `patch_browser_read` has four modes. `snapshot` lists every visible
interactive element with its ref, role, name, value and link target. `text` is
the page's visible text, in full up to `maxChars`, iframes included, or just the
element at a `ref`. `structured` returns headings, tables (headers and rows),
lists, links and the article body. `accessibility` is the browser's own
accessibility tree. A password field's value, and anything the user typed during
a hand-off, is `[redacted]` in every mode. Screenshots can be of the viewport, the
whole page, or one element.

Pages that open things. A link that opens a new tab or window
(`target=_blank`, `window.open`, with or without `noopener`) becomes a tab of its
own, owned by the chat that drove its opener and listed by `patch_browser_tabs`
with its `openerTabId`. A dialog never blocks a tab: an `alert` and a
`beforeunload` are accepted, a `confirm` or `prompt` is declined unless the agent
armed an answer for the next one with `patch_browser_dialog`, and every dialog is
recorded for the agent to read. A download is saved under
`<patchHome>/browser/downloads/` and listed by `patch_browser_downloads` as a file
on the host. A file chooser is never opened natively: it is held until
`patch_browser_upload` fills it (`patch_browser_read` reports `fileChooserOpen`),
and uploading through the element that opens one does both steps. An upload hands a
file to a website, so it follows `view_file`'s rule (`14-design-web.md` § Viewing files):
one that really lies outside the chat's own folders is asked about, on a card with its
real path. Only files are sent, not folders.

Waiting. `patch_browser_wait` waits for text to appear or vanish, a selector
or ref to reach a state, the address to contain a string, the network to go idle,
or a fixed pause, and fails clearly on timeout rather than carrying on.

State. `patch_browser_state` reads, writes, saves, loads and clears the
profile's cookies and localStorage, so an agent can use a saved sign-in. Saving
writes a mode-600 file on the host and returns only counts, keeping secrets out of
the conversation. A relative path is from the chat's folder, a file outside the chat's
own asks to write there (`computer.files`), and one the host acts on is refused
(`10-auth.md` § The authority of a turn); getting returns the values. The `'logged-in'` profile is shared,
so state set in it is visible to every chat on the host. A chat has the part that
belongs to the sites its own tabs are on: exactly what a tab there would be sent. `get`,
`save` and `clear` keep to that and say so (`covers`), unless `sites` names others, as
addresses or `"all"`; what `set` and `load` hold names its own sites. Using a site is
free, but taking its sign-in out is not: `get` and `save` of the `'logged-in'` profile
are a sensitive action (`10-auth.md` § Callers) whatever the site. So is `set`, `load` or
`clear` for any site beyond the chat's own, and for its own in a restricted chat or turn
(`08-triggers-and-jobs.md` § Outside content). The card names the sites, the file, and the
cookies and stored items set, never their values. The file `load` names follows
`view_file`'s rule (`14-design-web.md` § Viewing files), is read once, before the question,
and is never quoted in an error. A person's own terminal has the whole profile.

Restricted runs. A restricted chat or turn asks a person before it uses a signed-in
tab (`10-auth.md` § Callers): to open one, to send one to an address, or to do anything
with one already open, its own included. The approval lasts: it covers every such call on
that site by the chat and its subagents until the turn ends. The turn is the one running
in the outermost chat above the caller; with none running, each call asks by itself. The
site is where the tab is when the call runs. If the tab has gone elsewhere the call does
not run, and if it goes elsewhere meanwhile, even to come back, nothing it returned is
given (`tab_moved`); the next call asks about the new site. A call gives back only what
its site holds: frames of other sites are left out of a read and blanked in a
screenshot, and console, network, dialog and download entries of other sites are left
out. The list of tabs shows a signed-in tab's site without its title. A throwaway tab
it opens is free, and so is closing any tab, but that tab reaches the public internet
only: its browser context goes out through a proxy in the host (`publicProxy.ts`), which
looks each name up, refuses a private, loopback or link-local address, and connects to
the address it checked. WebRTC, which would send past a proxy, is held to it too. A throwaway tab opened without that limit is the user's place like
a signed-in one, and asks. `patch_browser_state` asks apart, once a call.

The account's own Patch. Any turn asks a person about each call that opens the address
this host has for its server, or that acts in a tab already there, exactly as input to
the Patch app does (§ Screen control — The Patch app). The address is judged as the
browser resolves it, and is the same server with a closing dot on its name, or over http.
To a restricted run's approval those are still other sites. Looking there (a read, a
screenshot, the console) asks nothing more, and neither does handing the tab to the person.
`patch_browser_state` asks as much, its reads too, when the tab is there, when it names or
writes that address, and for `"all"`.

Debugging. `patch_browser_eval` runs JavaScript in the page or an iframe.
Each tab keeps its last 500 console messages and page errors and its last 500
network requests, readable through `_console` and `_network`; a response body is
available while the page that made it is still loaded. `patch_browser_viewport`
resizes the tab or emulates a named device (viewport, pixel ratio, touch, mobile
user agent); the user agent changes only when a device is asked for.

Reliability. A tab whose renderer crashed, or whose browser was killed or
closed, is rebuilt the next time the agent uses it: same `tabId`, relaunching the
browser if needed, reopened at the address it was on, with no action from the
user. The page's in-memory state is lost, so the next `patch_browser_read` carries
a one-time `notice` saying so. A tab the user closed by hand stays closed
(`tab_not_found`). A host restart
is the same: the host keeps the list of open logged-in tabs on disk (`tabs.json`
beside the profile), and the first use of a `tabId` from before the restart
reopens it at its last address with the same notice. Closing a tab, Stop, and a
clean shutdown leave nothing to restore; throwaway logged-out tabs are not kept.

Watching and stopping. The browser is one host-wide resource shared by every
chat; a tab is attributed to the chat that opened it. A chat's browsing is visible
and stoppable from that chat. `patch.browser_view.status` (host → surfaces) reports whether an action is
running (in plain words, "Clicking") and the chat's open tabs, sent whenever
either changes. Each chat's surface shows `Browsing <site>` with Watch and Stop
(`14-design-web.md` § Main chat panel — Browser hand-off). Stop
(`patch.browser_view.stop`) cancels that chat's in-flight `patch_browser_*` calls,
which fail with `browser_stopped`, and closes its tabs; other chats' browsers are
untouched. Settings → Computer use has the host-wide Stop, which does the same for
every chat. The user can also take any tab over at any time through the hand-off
below.

### In the Patch app

When the Patch app is installed on the host's own host, the agent's browser
lives in the app instead of in a Chromium of the host's own. The app is a real
browser; its tabs are the agent's tabs, and a large view of one in that app's
window (`14-design-web.md` § Main chat panel — Browser) shows the tab itself
laid over the view's place — typing, selection, scrolling, the context menu,
copy and paste are the browser's own — rather than a picture of it.

- The bridge. Electron has no browser-wide DevTools endpoint that is not an
  open, unauthenticated port, so the app serves one: a loopback WebSocket whose
  path holds a 32-byte random token, written with the app's pid to
  `~/.patch/agent-browser.json` (mode 600). No platform keeps a file from one
  program of a user and not another, so any process running as this user can read
  the token and drive the signed-in profile, or write an address of its own there
  for the host to connect to. The host connects Playwright to it
  (`connectOverCDP`) and drives tabs with the same code as anywhere else, so
  every `patch_browser_*` tool, the live view and hand-off work unchanged.
  Page sessions are relayed to each tab's own debugger; the browser-level
  commands Playwright sends — targets, contexts, cookies, permissions,
  downloads — are answered from Electron's own APIs. A command the bridge does
  not answer fails naming it. A page can be granted location, notifications and the
  clipboard, never the microphone or camera: those were given to Patch, not to
  whoever drives its browser.
- Profiles. The signed-in profile is the app's own persistent partition,
  shared by every chat; a throwaway profile is an in-memory context of its own.
  The user agent carries no app or Electron token.
- Tabs. A tab no view shows lives in a window that is open but never seen
  (borderless, transparent, off every screen, taking no input), so its page
  keeps drawing for screenshots and the live view; a large view moves it into
  its own window at the view's place and back when it closes, and a window
  that closes or reloads gives its tabs back. A link that opens a new tab, or
  `window.open`, becomes a tab of its own with its opener kept. Downloads go
  where the host asks. The host learns each tab's target id and reports it in
  the status (`appTarget`), which is how the app's own window knows the tab is
  its to show. The user working a shown tab while the agent is not acting
  takes it over, as in the live view.
- Starting. The host decides at its first browser launch: the endpoint file exists (the app
  has run here) means the app's browser. Not running, on a Mac the
  system finds and starts it in the background by its bundle id
  (`open -g -j -b`), and the host waits up to 30 s; nothing in the endpoint file
  is ever run. Linux keeps no record of an AppImage, so there the call fails
  asking for the app to be opened. An app that is open but could not start
  writes why, with its pid, to the endpoint file, and the call fails at once
  with that reason. NO FALLBACK:
  an app that does not come up fails the browser call
  (`app_browser_unavailable`, 503) rather than reverting to a separate Chromium.
  The host's disconnecting closes what it opened; the app keeps running.

### Hand-off

The agent can drive the browser but must not type the user's passwords, pass
their 2FA or approve an OAuth consent on their behalf. `patch_browser_handoff`
hands one tab to the user, in the chat, and waits.

- Live view. `patch.browser_view.watch` (surface → host, `tabId` optional =
  the chat's most recently opened tab) starts a stream of
  `patch.browser_view.frame` (host → surfaces): a JPEG of the tab each time
  its page paints (Chrome's screencast, so a still page sends one frame and a
  moving one up to 20 a second), its viewport size, its address with the query
  and fragment removed, its title, and whether it can go back or forward. A
  picture is sent as soon as the view opens, so a page that is not moving still
  shows. Surfaces renew the watch every 5 s; the host stops streaming a tab not
  asked for in 15 s, so a vanished surface costs nothing. Frames are
  detail-level (only surfaces focused on the chat get them) and carry no `seq`:
  they never enter history.
- Large view. Each open view names itself (`viewerId`). A view shown large
  sends its own size and pixel ratio (`viewport`): the tab takes that size, so
  a phone gets the site's own narrow layout and the agent sees the same size,
  and pictures are drawn at that ratio — Chrome's screencast draws at the
  window's own ratio, so each paint is answered with a screenshot from the
  session that set it. When no large view renews it the agent's own size comes
  back. A size the agent sets itself (`patch_browser_viewport`) wins: views stop
  resizing the tab until they all close. The agent's screenshots are always in
  CSS pixels, so a view never moves its coordinates.
- Using the tab. The user can work any tab of their chat at any time
  (`patch.browser_view.input`): presses and releases
  with their button, click count and modifiers (so a drag selects text or
  drags), the wheel, keys held or pressed (Cmd on a Mac is Ctrl to a browser on
  any other system), text, back, forward, reload and an address, and Copy,
  which answers with the selection (`patch.browser_view.clipboard`). They play
  one at a time in order, a burst of moves collapsing to the newest, and are
  never logged. Working the page — a press, a key, text, navigation — takes the
  tab over (`driver: 'user'` in the status); moving the pointer and scrolling
  do not. Take over and Hand back can also be sent outright
  (`patch.browser_view.drive`). While the user drives, every agent call on that
  tab waits; on Hand back the call that waited fails with `user_was_driving`
  ("read the page again before acting") rather than acting on a page the user
  may have changed, and a call made later carries the same as a one-time
  notice. One that waits 10 minutes fails with `user_driving`. A tab nobody is
  watching any more goes back to the agent. The status also carries where the
  agent last pointed (`cursor`), so a view draws its cursor, and when the
  chat's oldest open tab was opened (`since`), for the timer.
- Hand-off. `patch_browser_handoff({ tabId, reason, callbackPort?,
timeoutSeconds? })` blocks the tool call. The host emits
  `patch.browser_handoff.state` `waiting` with the agent's `reason`, and
  streams the tab, repeating the `waiting` state every 3 s so a surface that opens
  the chat late still hears it. The user's clicks,
  scrolls, text and keys arrive as `patch.browser_handoff.input`, in viewport
  pixels, and are played into the page as real browser events by the host —
  no Computer-use gate, since the user is the actor. They play one at a time
  in the order they came, and a burst of pointer moves collapses to the newest,
  so hover keeps up and a click never overtakes the move before it. They are accepted only
  with the live `handoffId` of that chat. `control` `done` or `cancel` ends it;
  so does `timeoutSeconds` (default 600), the tab closing, or the OAuth relay
  below. The host then emits `state` `ended` with the `outcome` (`done`,
  `cancelled`, `timeout`, `tab_closed`, `callback`).
- Sign-in form. While a hand-off waits, the host looks for a sign-in form
  on the page (a visible password or one-time-code field, or an email or
  username field on a sign-in page) and tells surfaces its fields' labels and
  kinds (`patch.browser_view.form`), never values, again whenever it changes. A
  phone shows them as its own fields and sends what the user typed as `fill`:
  the host puts the values into the page's fields, marks them as the user's
  (so the agent's reads show `[redacted]`) and submits. The user can always use
  the page instead.
- Share for review. `patch_browser_handoff({ tabId, reason, share: true })`
  is the non-blocking form, for a page the user should look at rather than act
  for the agent (a local app on a headless host). It returns at once with
  `{ ok, shared: true, handoffId, url }`. The host emits the same `state`
  events with `shared: true` and streams the tab, but the tab is not locked,
  nothing is redacted, and there is no timeout: the agent keeps using the tab
  and the user's feedback arrives as ordinary chat messages. The user's input
  is played into the page as in a hand-off. It ends (`state` `ended`) on
  `control` `done` or `cancel`, or `tab_closed`. A second share of a tab already
  shared is refused, and `share` with `callbackPort` or `timeoutSeconds` is
  invalid input (400).
- Out of the model's reach. Frames, the address with its query, and the
  user's input travel host ↔ surfaces as wire events, never as tool results.
  A hand-off ends as `cancelled` when the turn ends, when a person's message
  arrives, or when the agent's tool call goes away (its connection closes).
  While a hand-off is open every other `patch_browser_*` tool refuses that tab
  (`tab_in_handoff`, 409), and `patch_browser_tabs` shows it with no title and
  no query. What the call returns is `{ ok, outcome, url, callbackStatus? }`
  where `url` has no query or fragment. Typed text is never logged. The agent
  gets the tab back when the call returns, and may then read it as usual, except
  that `patch_browser_read` shows the value of a password field, and of any field
  the user typed into during a hand-off, as `[redacted]`.
- OAuth loopback relay. With `callbackPort`, a navigation of the tab to
  `http(s)://localhost` or `127.0.0.1` on that port is intercepted by the host,
  which makes the request itself against its own loopback and hands the
  listener's response to the page. A process waiting on that port on the host
  therefore receives the authorization code however far from the host the
  user is, and the code appears in no tool result, event or log. The hand-off
  ends with outcome `callback` and the listener's HTTP status. A listener that
  cannot be reached fails the call with the reason (and no code), and the tab
  is returned. The listener must already be running.
- Surfaces. Web and phone show the same bar in the chat (`14-design-web.md`
  § Browser hand-off, `15-design-mobile.md` § Browser hand-off).

### Web Bot Auth

A Patch deployment can identify requests its agent browsers make so sites that
verify agents (Cloudflare verified bots, Akamai) can recognise it. This is an
optional shared setting, off by default. With it off, both browser profiles work
normally and send no Web Bot Auth headers. Turning it on or off applies to
existing browser sessions without restarting a host. The
server creates one Ed25519 identity on first start, keeps its private key in the
encrypted shared-secret store, and never sends the private key to a host or
surface. There is no operator-supplied key or environment setting. Every
http(s) request from either profile (`logged-in`, `logged-out`) asks its paired
server over the authenticated host link for a fresh signature and is signed per request
(RFC 9421, `tag="web-bot-auth"`, covering `@authority` and `signature-agent`,
Ed25519, `keyid` = the key's RFC 7638 thumbprint) and carries
`Signature-Agent: "<server URL>/.well-known/http-message-signatures-directory"`.
While it is on, a host that cannot reach its paired server refuses the affected
agent-browser request; a signing failure or timeout aborts that request, never
sends it unsigned.

The server serves the public half: `GET /.well-known/http-message-signatures-directory`
(signed key directory, unauthenticated) and `GET /agent` (the deployment's
public agent name, description and operator contact, plus that it obeys
robots.txt and browses at human rates). The public details are ordinary shared
settings, editable under Settings → Agent identity; the identity key is not.
A fresh deployment serves a valid
directory without configuration, and keeps the same identity across restarts.
Each independently installed server therefore has its own identity and public
directory; its hosts and surfaces depend only on that server, never on another
Patch installation or the maintainer's devices.

## Screen control

A host can let its chats use the computer it runs on the way a person does:
the apps, their windows and controls, the screen, the mouse and the keyboard.
It is a separate capability from the agent browser (§ Browser), which keeps its
own `patch_browser_mouse` / `patch_browser_key` gate unchanged. It works on
macOS and on Linux (X11 and Wayland), the two systems a host runs on.

Three ways in, best first. An agent should reach for them in this order, and
the tools' own descriptions say so:

1. Commands and files, which every chat already has, and `patch_screen_open`
   to open an app, a file or an address through the system's own opener.
2. The accessibility layer — the named tree of windows, buttons, fields and
   menus that each app publishes for screen readers (macOS Accessibility,
   AT-SPI on Linux). `patch_screen_look` reads it and `patch_screen_act` presses,
   focuses or sets a control by `ref`. It does not need pixels, so it works on a
   computer whose display is off or absent as long as a desktop session is
   running.
3. Pixels: `patch_screen_screenshot`, then `patch_screen_mouse`,
   `patch_screen_keys` and `patch_screen_type`, for whatever does not describe
   itself (a canvas, a game, an unlabelled custom control).

Reach. Each host reports what is actually available, never more:

- `full` — a desktop session with a display, and every permission granted.
- `controls` — a desktop session, but no display to capture (a laptop with its
  lid shut and nothing plugged in) or screen capture not permitted. The
  accessibility tools, `patch_screen_open`, `patch_screen_keys` and
  `patch_screen_type` work; `patch_screen_screenshot` and
  `patch_screen_mouse` fail saying a display is needed. Nothing is faked to
  get round this — no virtual display.
- `none` — no desktop session at all (a headless server). Every
  `patch_screen_*` tool fails with that reason.

Permissions. What the operating system requires, and Patch cannot grant
itself, is reported as `blocked` with the permission's name and is never
worked round:

- macOS: Accessibility (needed for any reach) and Screen Recording (needed for
  `full`), both granted to the host's own app bundle (§ Installation), so one
  grant survives updates. The host can open the right System Settings pane.
  From macOS 27.3 the system prompt is shown only to apps holding Apple's
  assistive-technology entitlement, which Patch does not, and the grant lives in
  Privacy & Security → `System & App Protection Override` (the `Accessibility`
  list is for assistive apps). So on asking, and on `Open System Settings`, the
  host reveals its app bundle in Finder for the person to drag in, then opens
  the pane so that is in front, and reports the permission under that list's
  name. A person may allow Patch for chosen apps only; the host then counts
  those apps as reachable (the probe's reason names them), and an action on any
  other app fails naming it.
- Linux X11: the XTEST extension and a reachable AT-SPI bus.
- Linux Wayland: input and capture go through the desktop's own portal
  (`org.freedesktop.portal.RemoteDesktop` with `ScreenCast`), which shows the
  person at the computer a prompt to accept. Until someone accepts, the host
  reports `blocked: portal` ("Waiting for permission on the screen") and the
  tools fail saying so. Where the portal offers a restore token the host keeps
  it, so the prompt is not repeated every session.

Prompts that synthetic input cannot operate (a password or Touch ID sheet, a
system authentication dialog) are the agent's to handle like anything else it
cannot do itself.

Mode. One setting per host, `screenControl` in `host.json`, changed from
Settings → Computer use. The host reports it as `screenMode` on `host.host` each
time it connects and each time it changes:

- `enabled` — Fully enabled: the tools act without asking.
- `ask-when-in-use` — Ask when in use: the tools act without asking while
  nobody has touched this computer's own mouse or keyboard for 2 minutes;
  otherwise the chat asks, as Always ask.
- `ask` — Always ask (the default): the first `patch_screen_*` call in each
  chat raises a permission card. Approve covers the rest of that chat;
  `Always allow on <host>` also sets the host to `enabled`; Deny fails the call
  with no fallback.
- `disabled` — Disabled: every `patch_screen_*` tool fails saying screen control
  is off on this host and where to turn it on.

The mode is checked on every call, not once per chat, so turning a host to
Disabled stops the next call. While the account has Computer use (the
`experimentalComputerUse` setting) off, every host behaves as Always ask whatever
its mode, and Disabled still refuses; approving the card is how the account
turns Computer use on.

A restricted turn (`08-triggers-and-jobs.md` § Outside content). The mode is not
enough, since outside content could press Approve on its own card. Every call but
`patch_screen_status` is a sensitive action of its own (`computer.screen`), whatever
the mode and whatever the chat was allowed before: the card says what that one call
does (what it opens or types, which keys, which control, where it clicks), a spoken
yes does not answer it, and approving it allows nothing after it. The chat has the
screen for that call only; the session ends with it. While the
host is Disabled, or the account has Computer use off, it is refused unasked.

No agent answers a card for the person. No turn sends input while a sensitive
action's card (`10-auth.md` § Sensitive actions) this host raised waits, in any chat,
and a restricted turn sends none while any card or question does. An ordinary turn is
not held by a tool approval or a question, or one left overnight would stop all screen
work. It is checked before every key, click and `patch_screen_open`, and the call fails
with `screen_card_waiting`; reading and screenshots go on.

The Patch app. Its own window is where a person answers cards and changes what agents may
do, so input to it is a sensitive action every time (`computer.screen` with `patch`,
`10-auth.md` § Sensitive actions): one card a call, in any turn, whatever the mode, under
Always allow, and in a chat always allowed the area; Off refuses it. The card says `In the
Patch app:` and what the call does. As for a restricted turn, the chat has the screen for
that call only, and nothing is sent while any card or question waits. A session the chat has
open but idle ends before the person is asked, so answering at this computer is no take over.

- What counts is whose the target is, never its title: the process of a control, the window
  under each press, scroll and end of a drag, and the app in front for a key or a character.
  On a Mac the process is known by bundle id, on Linux by its program. Every build of the
  app is named in one place, `packages/wire/src/desktop-app.ts`. A development build runs
  in a plain Electron, so another plain Electron counts too.
- It is judged before anyone is asked, and again in the step that sends each press, key or
  character. Input nobody allowed there is not sent: the call fails `approval_not_given`,
  and a drag is dropped back where it began.
- X11 cannot say what is at a point until the pointer is there. The first such click is
  refused, and the same click asked for again raises the card. A window that does not say
  which process it belongs to is not taken for Patch.
- The app's global shortcuts (a voice note to the Manager, a call with it) are input to it
  whatever app is in front, and whether it is running or not. A host reads the variables that change them
  (`PATCH_GLOBAL_HOTKEY`, `PATCH_GLOBAL_CALL_HOTKEY`) from its own environment.
- Wayland tells no program what is under the pointer or has the keyboard. There only a
  control's process is judged, and a click, key or character is not.
- Moving the mouse without pressing, looking, screenshots and `patch_screen_open` are not input.

First use (design/screen-first-use). The card is one line, `Screen control on
<host>`, with a tag naming a permission the system still needs (`Needs
Accessibility`), a short note, and the buttons. Once approved, a call that is
`blocked` by a macOS permission does not fail at once: the host shows the
system's own prompt for it, once, and the call waits up to 10 minutes while the
host asks again every 2 seconds, with the session's `waitingFor` naming it so Stop cancels it. A Screen Recording grant reaches only a
freshly started helper, so the host restarts it while waiting. The card shows
`Waiting for <host>` with Open again (opens the pane) and Cancel (Stop), then
`Ready` once the grant lands and the agent carries on. Screen Recording is asked
for only when a call first needs pixels. Past 10 minutes the call fails
`screen_blocked`.

The session. A computer has one screen, so it has at most one screen session:
the chat using it, when it began, the action it last took, and who has control
(`driver`: `agent` or `user`). The host's `ScreenSession` is the only owner of
that state; the banner, the chat bar, the phone and Settings all show it and
none works it out for itself.

- It begins with a chat's first gated `patch_screen_*` call and covers the time
  between calls. `patch_screen_status` does not begin one.
- It ends when the chat comes to rest, when Stop is pressed, when the host is
  set to Disabled, or 2 minutes after the last screen call finished or the
  person handed back, while the agent has control. A first call that fails
  before the banner is up leaves no session.
- Another chat's call waits for the session to end, in order, up to 10 minutes,
  then fails `screen_busy` naming the chat that has it.
- While a call waits on a system permission the session carries it as
  `waitingFor`.

The person comes first. Take over, on the computer's banner, in the chat or on
the phone, gives a person control (`driver: 'user'`). It is always that explicit
press: using the computer's own mouse or keyboard during a session never takes
control, because a nudge, a password typed for the agent or another program's
input looks the same, and would leave the agent locked out by nobody.

- An action in progress stops at once, releasing any button or key it holds,
  and fails `user_was_driving`. With none in progress, the chat's next call
  fails with it. So the agent is told once, straight away.
- Every later call waits until the person hands back. The first one after that
  goes ahead if it only reads (`_look`, `_screenshot`); one that acts fails
  `user_was_driving`, because the refs and coordinates it was chosen from may be
  out of date. A call that waits 4 minutes fails `user_driving`, telling the
  agent to say it is waiting and end its turn; an agent can drop a tool call at 5.
- Hand back is always the person's own choice, from the banner, the chat or the
  phone; nothing hands back on a timer.
- The agent waits for the mouse and keyboard to be still for 1 second before it
  has control: at the start of a session, after a permission wait and after Hand
  back. So it does not act under the hand that approved the card, allowed the
  permission or pressed Hand back. If they are still in use 5 seconds later it
  goes ahead.
- While the session waits on a system permission the banner is down.
- Taking over spends the chat's approval, so under Ask when in use and Always
  ask the next call asks again after the hand back.

Stop ends the session. An action or wait in progress fails `screen_stopped`,
and every `patch_screen_*` call of that chat but `_status` fails the same way
until a person next sends that chat a message; a message from an agent, a job or
a wake does not lift it, nor does restarting the host. Stop from the banner or the chat affects that chat's
screen use only. Stop in Settings → Computer use is host-wide: the session and
every agent browser.

On the computer. While a session is open the computer itself says so
(design/screen-takeover), over every app, full-screen ones included, on every
display, and whether or not the Patch app is open:

- The agent has control: a border in the accent colour round each display, and
  at the top of the main one a banner, `Patch is using this Mac`, the chat's
  name, Take over and Stop.
- The person has control: a thin neutral border, and `You have control`, `Hand
back` and Stop, with Stop in the place it had.

The border passes every click through. The banner never takes focus, and moves
to the bottom of the display while the agent acts at a point beneath it. Neither
appears in the agent's screenshots, and the agent's own synthetic events cannot
press the buttons. The banner is drawn by the process that posts the input, so
one cannot run without the other; if it cannot be drawn, the action fails rather
than going ahead unseen. With no display attached there is nothing to draw on: the session
goes ahead, and the banner appears if a display does. Linux has no banner: Take over is in the chat and on
the phone.

Telling a person from the agent. Ask when in use and the wait for stillness need
to know when a person last used the computer. On macOS the helper listens to the input stream
and reads which process each event came from: any event it did not post itself
is a person's. Linux reports only when input last happened, so its driver
compares that with its own last event before each post.

Watching. `chat.state` carries the session of the chat that has it (`screen`,
`03-wire-protocol.md`), so a surface that joins late shows it without asking.
Settings → Computer use reads the same session through the Computer use status
(`06-threads-manager-speakers.md` § Screen tools).

Platform helpers. On macOS a small signed native helper, `patch-screen`, ships
inside the host's app bundle (so it shares the bundle's privacy grants) and
does the accessibility, capture and input work, and draws the banner. On Linux the host talks to
AT-SPI and the portal over D-Bus itself, and on X11 uses XTEST through
`xdotool` and captures with the X server directly; a missing system package
fails the tool naming the package to install, with no fallback.

## Claude Code settings

The host runs Claude Code against the user's own configuration (§ Runtime and
installation), and two parts of it belong to the account, not to one host:

- `settings.json`. The account holds one text (`claudeSettingsJson`, a shared
  setting, edited in Settings → Provider settings; text that is not a JSON
  object is refused by the server). Each host lays its top-level keys over
  its own `~/.claude/settings.json` when a snapshot arrives. It records which
  keys it has laid down (`claudeSettingsManagedKeys` in `host.json`), removes
  one that has left the shared text, and never touches a key the shared text
  has not named, so a host's own keys survive. The text a host gets has no `env`
  block: Patch asks for that as it starts a run (`10-auth.md` § Credentials on
  a host).
- Memory entries: Claude Code's persistent-memory files, one per topic, with a
  `MEMORY.md` index. The server holds the account's memories (`memories.jsonl`,
  append-only, deletions kept as tombstones, a sequence cursor) and every host
  keeps a copy. A memory belongs to a project (the normalised git origin of the
  folder, else the folder name) or, for `user` and `feedback` types, to the
  account. A host asks for what is new since its cursor (`host.memory_sync`) and
  keeps what arrives (`memory.changes`) in a manifest (`memory-manifest.json`:
  cursor, memories, folders, and each file's id and hash).
  - Each branch of a chat remembers in a folder of its own
    (`~/.patch/chats/<id>/claude/memory/<branch>/`), which its Claude process is
    told to use. It is filled with the account's and its project's memories
    before the process starts and removed when the process ends. After a turn the
    host sends only the files whose hash changed (`host.memory_up`), and of those
    only the ones a tool call of that process named before they changed: another
    agent on the host, a restricted Codex turn included, can write into the
    folder, and what it leaves is logged, not sent, and goes with the folder. The last
    write to reach the server wins; a new file whose name collides is kept as
    `name-2.md`.
  - A restricted process (`08-triggers-and-jobs.md` § Outside content) runs under
    a config dir no other process is given
    (`~/.patch/chats/<id>/claude-restricted/<branch>/`), made afresh each time one
    starts. Its memory folder is in there and is never reported from, and no other
    process loads the settings, scripts and `.claude.json` it can change there.
    An ordinary process is given the user's own settings, skills, agents, commands,
    plugins and `CLAUDE.md` as links; a restricted one is given a copy, so what it
    writes to them goes with its folder. The copy shares the disk's blocks where the
    disk can, follows a link that leads out of what is copied, notes each installed
    plugin at its copied place, and leaves out the sign-in file (the process is handed
    the account's credential). Of a marketplace it has the listing, without which
    Claude Code loads none of its plugins, and the plugins too where it is a folder on
    this computer, since those are loaded from the folder. One whose listing cannot be
    read is left out, and the host's log says so. The two share only the chat's
    transcripts, through a link to `claude/projects`, so each still reads what the
    other was told.
  - Every project's `~/.claude/projects/<project>/memory/` is given the memories
    too, for Claude Code run outside Patch. Nothing is reported from there, since
    a file does not say who wrote it: a memory made outside Patch stays on its
    host. A file changed there is never overwritten.
  - Nothing polls: sync runs on connect, after a turn, and when the server
    announces a change. A name that is not a plain markdown file name is refused
    by the server and by the host.
  - All chats run as the host's user, so a process that sets out to can write into
    another chat's folder, and that chat then reports it. The refusal of
    `10-auth.md` § The authority of a turn stops the plain attempt on Claude Code
    and not on Codex; closing it takes a separate user or a sandbox per chat.

A provider setting the user has chosen in Settings → Providers (`10-auth.md` § Settings) is written into `settings.json` by the host, keeping every other key. Settings never changes a key the user has not chosen.

The host publishes its `settings.json` text and memory entries on connect and
after every change (`03-wire-protocol.md` § Host events), and the local CLI socket carries
the same operations (§ Control IPC).

## Provider keys

Every paid service Patch calls for the account — Gemini and OpenAI Realtime for
the voice agent (`07-voice-app.md` § Provider keys and failures), Groq for
Whisper and fast hosted models, ElevenLabs, Deepgram, DeepInfra, Cartesia, Google Cloud and AssemblyAI for speech,
and Anthropic for Claude models — is called with the ACCOUNT's key. These are
not the agent's credentials (those are its provider's, `10-auth.md`). There is
no separate store of secrets: a remote MCP server's token is the account's too
(§ MCP servers).

Provider keys are shared settings (`01-server.md` § Settings): set once in
Settings → Connected services, held on the server. Each settings snapshot says
which keys exist, and a host asks for one as it uses it (`10-auth.md` §
Credentials on a host). A host has no key of its own: no key file, no
environment variable, no setting. So any host can run any engine the account
has a key for, and the one thing a person does is add the key.

- The host holds a key in memory for 2 minutes after its last use, and drops
  it at once when a snapshot says it changed or went. A session opened while
  the server is away waits for the key and runs when the server is back.
- Everything that uses a key reads it when it opens a session or sends a
  request, so a new snapshot takes effect for the next session with no restart.
  A host reports nothing about keys: surfaces read which keys the account holds
  from the shared settings, so a gap is the same on every host and says the
  same sentence the host refuses with.
- Set takes a value of at least 16 characters with no whitespace (a pasted
  value is trimmed); anything else is refused as `invalid_value`.
- An Anthropic key created outside any workspace belongs to the whole
  organisation, and Anthropic refuses its requests (HTTP 400) unless each names
  a workspace. The check reports this as `needsWorkspace`, and Settings then
  asks for the workspace (`PUT /api/providers/keys/anthropic/workspace`,
  `wrkspc_…`, or null to clear). Anthropic lets such a key list its
  organisation's workspaces, so the check reads them (`workspaces`, archived
  ones left out) and Settings offers them by name; when the list cannot be read
  it shows why (`workspacesError`) and asks for the ID instead. Until a
  workspace is chosen, Voice settings say to choose one rather than showing
  Anthropic's refusal. The ID is shared with the key and sent as
  `anthropic-workspace-id` on every Anthropic request; revoking the key clears it.
- Patch never asks a person to set an environment variable, and an agent relaying a refusal never does either. Every message that reaches a surface names the key ("no Deepgram key is set") and Settings → Connected services as where to add it. `test/no-env-var-prompts.test.ts` fails on any credential variable name in a message.
- A missing key never stops a host. Voice refuses the surface's sessions
  (`voice_key_missing`), and a transcription on a missing Groq key fails naming
  where to set it.

## Responsibilities

- Session lifecycle. Spawn, stop, resume agent sessions pinned to folders. Each turn runs in its own process (§ Host restarts) through its chat's provider adapter, without permission prompting by default (§ Permission mode).
- chat_state maintenance. Maintains a live, in-memory struct per chat: last N messages, activity, last-updated timestamp. Updated as events flow. No LLM summarisation — this is raw materialised state. The host reports facts (turn started, turn ended with its outcome, question pending or answered); the chat's status is derived by the server alone (`01-server.md`).
- Record writing. The host is the one writer of each of its chats' records (`01-server.md` § Responsibilities). It numbers each chat's entries (`seq`), persisting the counter after every entry, and sends them through its outbox (§ Host outbox). It keeps no copy of the record for display and never answers a surface's history request. A host taking over a chat, or making again one the server already has a record of (`chat.spawn_request.nextSeq`), continues numbering from the server's high-water mark for it.
- Action execution. Server fires all triggers (cron/webhook/todoist) server-side. The server emits the same event shape a surface would (`chat.spawn_request`, `chat.input`, `notify`, tool_call) — host handles them identically to surface-originated events.
- Notify egress. When a chat calls `patch_notify`, host forwards to the server with routing metadata.
- Cross-chat tool execution. When a chat's agent calls `patch_send_to` / `patch_spawn` / `patch_stop` / `patch_snooze`, the host sends it to the server, which routes it to the owning host, this one included; a host that receives one executes it and answers. Cross-chat reads (`patch_peek`, `patch_history`, chat search) are sent to the server, which answers from its record (`03-wire-protocol.md` § Cross-chat tools).

Public-facing routing and push fanout belong to the server (see `01-server.md`).

## Asking the server

When the host needs the server's answer (a credential, the jobs, a chat's peek, a spawn on another host, a published page), it asks through `ServerAsks` (`packages/host/src/server-asks.ts`) and nowhere else: a caller keeps no pending map, timer or listener of its own. It is the same core as the server's asks of hosts (`01-server.md` § Asking a host, `createAsks` in `@patch/wire`), with the server as the one peer, and the pairs are in `@patch/wire` (`SERVER_ANSWER_TO`). An ask settles once: with the answer, as `offline` or lost when the link goes, or as a timeout, the last resort; a late or repeated answer is ignored. What it throws is the caller's own error, given as `failures`.

Each ask says what the link does to it. Made while the link is down it either fails at once with nothing sent (`down: fail`, the default) or is held in the link's buffer and sent when the link returns, still ended by its timeout (`down: hold`). Sent and then dropped under, it either keeps waiting for its timeout, since the answer may still arrive on the next link (`drop: wait`, the default), or fails at once (`drop: fail`). A drop the server announced as a restart ends every ask at once, whatever it says: that answer is lost. An ask is never sent twice by the owner; a caller that is safe to repeat (a credential fetch) asks again when the link is up. The link tells the owner it dropped in `LinkGreeting.onDisconnected`. A server below protocol 28 answers a chat list, search or activity read without its `requestId`; the host binding matches such an answer to the oldest ask for the same chat (`server-asks-legacy.ts`, to be deleted when the minimum server protocol reaches 28). `node scripts/host-asks-check.mjs` fails on a host file outside the owner that makes a promise to wait on and uses a frame's `requestId` to look something up or compare it (`01-server.md` § Asking a host).

## Host outbox

Everything durable the host sends the server goes through one outbox per host:
record entries, the facts the server derives status from, chat state and account
state. Each event is written to the outbox on disk before it is sent, numbered
host-wide. The server acknowledges an outbox position once it has committed every
event up to it (`01-server.md` § Host outbox), and the host then drops those
events. After a reconnect the host resends everything after the last
acknowledgement, oldest first; the server drops a resend it already holds. There
is no per-chat comparison and the server never asks a host for history.

The outbox is the only way a recorded event leaves the host: anything the link
sends that the record keeps goes through it, including what the link's own
callbacks send on connect, and nothing the record keeps passes through the
link's lossy buffer of live-only events (which refuses it). An append is
durable when it returns (file and, for a new file, directory fsynced) and a
write that fails is an error, not a log line. The file names itself with an
epoch, sent in `hello`.

A turn's start and end go into the outbox the moment the chat's own log writes
them, with each entry's `nativeRef`, so the end a restarted host writes for a
turn its process left open reaches the server too. Chats the
host held before the server's record kept everything are sent once, whole, by
the record import (`01-server.md` § Record import); its progress is
`<state dir>/record-import.json`.

## Host inbox

What the server sends the host that must not be lost arrives as `host.inbox`
(`01-server.md` § Host inbox). The host applies each position once, in order:
it remembers the highest applied position and the inbox's epoch in
`<state dir>/inbox.json` (fsynced), applies the message, then records the
position and answers `host.inbox_ack`. A message that starts a turn counts as
applied once the host has accepted it (`chat.input_ack`), not when the turn
ends. A position it has already applied is only acknowledged again; a message
it cannot apply is reported in the chat. Every `chat.state` the host sends carries `inboxApplied {epoch, through}`, the highest position applied when the frame was made; once a position that changes a chat's archive, pin, snooze or hide is applied or refused, the host sends that chat's `chat.state` again so the server hears the outcome. Numbering of a chat's entries comes
from the host's own log; a host taking over a chat continues from `nextSeq` in `chat.moved`.

A turn runs with the link down: its events wait in the outbox, which survives a
host restart. Live streaming (text deltas, tool progress) is not durable and does
not pass through the outbox. The frames are in `03-wire-protocol.md` § Host outbox.

## One host per state directory

A host takes `<state dir>/daemon.lock` (its pid) before it reads or writes anything, and a second host on the same directory exits at once naming the first. Two hosts on one directory would number the same chats and the same outbox independently, and the server would refuse one of them. A lock whose owner is no longer alive, or that is empty or unreadable (a full disk leaves it so), is taken over with a log line; it is released on shutdown.

## Host identity

Each host has a stable `hostId` issued at registration and a host name,
editable from any surface. It defaults to the name a person knows the host
by: on macOS the Computer Name ("Sam's MacBook Pro"), not the numbered network
hostname; elsewhere the hostname without its domain. Surfaces
label the host by that name ("hetzner", "Sam's MacBook"). The host also reports
its platform and arch, its own version, its provisioned providers and their
versions, its installed optional components, its permission-mode default and its
last-used model.

## Stack

- Node (pinned runtime, shipped with the host artifact), TypeScript, single process.
- Drives each provider through its adapter (§ Provider adapters), each chat's session in its own runner process (§ Host restarts).
- Local storage, all of it resolved from the host user's `HOME` so it is the same on every start — with two deliberate test-only overrides, `PATCH_HOME` and `PATCH_HOST_SOCKET`, which exist so several hosts can run on one box for the multi-host test rig (`18-tech-stack.md` § Testing). An ordinary install sets neither, and nothing in the product writes them: `~/.patch/` (config, credentials, socket) + `~/.patch/chats/<chat-id>/` (per-chat state: `meta.json` and `wake.json`) + `~/.patch/outbox/` (§ Host outbox) + `~/.patch/turns/` and `~/.patch/job-runs/` (§ Host restarts) + `~/.patch/threads/{manager,speakers}/` on the Manager host (each special thread's working folder — `06-threads-manager-speakers.md` § Where special threads run). Each provider's own session files stay where the provider keeps them (§ Provider adapters); they are not the record.
- Connects to server via WebSocket. Reconnects with exponential backoff; durable events wait in the outbox during a disconnect (§ Host outbox). See `12-error-and-offline.md`.

## CLI

The CLI surface is defined in `17-cli.md`. The host-local subset:

```
patch host start            # start the service (the installer registers it; this is for manual control)
patch host stop             # stop host; running chats stay alive as orphans until restart
patch host status           # running / last heartbeat / chat count / version
patch host list             # active chats
patch host clean            # remove stale meta.json entries for chats the backend has lost
```

Modelled on `happy host`.

## Session ID capture

The SDK emits a `result` message containing `session_id` on every query. Host captures it from the message stream and persists to `meta.json`.

If a chat does `/clear` or `/compact` mid-session, the SDK rotates `session_id` in the next `result` message; host updates `meta.json` accordingly.

## System lines

Every line the host writes into a chat's record is typed (`03-wire-protocol.md` § System lines). The producer that knows what happened writes it: the envelope translator writes `compaction`, the permission-mode owner `approval_mode`, the pre-flight `account_switch` and the `trigger` of a hook or goal resubmit, the goal runner `goal`, the voice bridge `call` and `call_reply`, the chat events `host_offline`, the special-thread owner `session_gone`. `ChatEvents.notice` takes the line as a required argument, so a producer cannot write words alone.

What stays a `notice`, because its words have no further structure: the permission mode degrading for a model or an API-key account, the archive stopping work, the Manager prompt not applied, the Manager session cleared, folder refused or changed, a fresh-session divider, finished chats not delivered, the reaper unable to stop a process, and a synthetic reply Claude Code wrote itself.

## Context compression

When a chat's context fills up the SDK compacts the conversation and emits a compaction boundary carrying whether it was triggered automatically or by the user, the token count before, and — where the SDK reports them — the count after and how long it took. The host emits that boundary as a `system` `chat.message` whose content is the one-line record of the compression and whose `compaction` payload carries those figures, and records it in the chat's record so it stays with the rest of the chat instead of vanishing on re-entry.

A boundary missing its trigger or its before-count fails the turn, rather than being drawn with invented numbers that would read as measurements.

## Streaming assistant text

Surfaces render the reply progressively, not as a single final dump. The host drives every `query()` with `includePartialMessages: true`, so the SDK emits `stream_event` partials carrying `text_delta` chunks as the model produces tokens, ahead of the turn's final `assistant` message. The daemon:

- Reserves the seq the finalising `chat.message` will carry on the first text delta of a turn.
- Fans out each chunk as a transient `chat.message_delta { chatId, messageSeq, delta }` live event (no own `seq`, mirroring `audio.transcript_partial`): NOT persisted, NOT part of the record.
- Emits the durable `chat.message` at that same reserved seq when the turn's final `assistant` message arrives — this is the record entry every reader sees.

A surface accumulates deltas keyed by `messageSeq` to render the reply chunk-by-chunk, then the matching `chat.message` supersedes the accumulator. An aborted/errored turn drops its unfinalised accumulator (the reserved seq is simply skipped — readers order by seq, not contiguity).

## Background work

A shell command the agent asks to run in the background belongs to the agent process, which ends with the turn — so it would be killed moments later having produced nothing, and the agent would end its turn believing work was under way. The host refuses the background request and tells the agent why, so the choice is corrected rather than silently lost.

Subagents are Patch-owned. Where the provider can switch off its native subagent tools (Claude Code's `Agent` and `Workflow`), they are switched off (§ Provider adapters): their process-tree lifecycle and background mode sit outside Patch's durable chat accounting. Agents instead receive `patch_agent`, backed by the host's own child-chat machinery. Where a provider cannot switch its native one off, `patch_agent` is off for its chats. What a chat has running — agents, `patch_watch` tasks and stray processes — is one list (§ Running work).

### Patch-owned `patch_agent` subagents

`patch_agent({ prompt, model?, folder?, account?, disallowedTools?, background? })` gives an agent a real Patch-owned child: a durable worker that runs `prompt` to completion and hands its full final reply directly back to the chat that called it (the PARENT), never through `patch_send_to`: the child's system prompt says so ("Your final reply is delivered to the chat that started you automatically.") and the tool description tells the caller "Agents will deliver a final report when complete.". It is built on the host's own chat machinery rather than being a second implementation of a chat: a subagent IS an ordinary chat — same `meta.json`, same provider session, same turn queue, same restart reattach — with one extra field, `meta.subagent: { parentChatId, label, outcome? }`, that is never cleared.

That one field does three things:

- Lifecycle. The subagent's turn runs exactly like any other chat's. The moment it settles — idle with nothing queued (success), or failed with no retry armed (an SDK error, or a usage limit it cannot get past) — the host stamps `outcome` (`done`/`failed`) once, and delivers a `[from <label>]`-prefixed message into the PARENT as a new turn, queuing behind a running parent turn like any other host message (`04-chats-and-folders.md` ## Message queueing). A failure delivers the same way, naming what went wrong — never silent. Stopping or archiving the parent stops every one of its subagents that has not already settled (`outcome` stamped `stopped`, nothing delivered — the caller already knows). Several subagents can run under the same parent at once; each is an independent chat.
- Task/Agent semantics. By default the call blocks until the child settles and returns `{ id, label, status, reply }` as its tool result. With `background: true` it returns `{ id, label }` immediately; Patch owns the continuing child and delivers its final reply into the parent when it settles. `disallowedTools` is the child's capability limit, persisted on `meta.subagent.disallowedTools` and added to the always-disabled set for every turn it runs.
- Account. The child follows the parent's account lock, including when the parent is moved to another account later (a child given its own `account` stays put), else the shared account order with its usual failover (`10-auth.md` § Backend credentials). `account` (id or label, as for `patch_spawn`) locks it to one stored account instead; one the machine does not hold is refused. A waited result carries `account`, the label of the account the child's last turn ran on.
- The parent stays alive for it. While any of its subagents has not settled, the parent counts as still working, like one with a running `patch_watch`: a hidden parent does not archive itself, and an open goal is not judged (the chat has not stopped; it is judged once they have delivered).
- Durability. Because a subagent is an ordinary chat, a host restart reattaches its in-flight turn exactly as it would any other chat's, and the delivery above fires whenever that turn settles — there is no separate subagent-restart path to get wrong.
- Invisibility. Every surface that lists, searches, or notifies about chats excludes a chat carrying `meta.subagent` — not in the sidebar, Hidden, Archived, or search, no badges, no notifications, no needs-attention, never marked unread. The host sends it to the server as an ordinary chat that names its parent (`subagentOf` on `chat.spawned` and `chat.state`): its entries go through the outbox like any chat's, and the server keeps a roster row for it that no section holds. It is opened by its id from the parent's `patch_agent` tool row or the running list, as an ordinary chat with a composer; only the surfaces that have it open are sent its frames, and nothing notifies about it. Spinning it off clears `subagentOf`, and the chat joins the lists. A subagent that existed before this is announced and imported once at the next connect (`01-server.md` § Record import).

Permissions follow the parent, not a separate mode: a subagent is stamped with the parent's permission mode at creation, like any spawn. A subagent never raises an approval for its own tools to the user: if its turn reaches a tool approval — including its own `AskUserQuestion`, which arrives through the identical `canUseTool` gate — the request is denied at once with a message telling it to carry on without the call and say in its final reply what it needed, so the parent (which reads that reply) decides. Nothing is mirrored onto the parent's transcript and no card is shown. A sensitive action is the exception: its card is shown on the chat a person has open (`10-auth.md` § Callers). A subagent itself has no way to reach the user directly: every tool that notifies, calls, speaks, asks, or puts something on a screen, a TV, the phone or in the chat for them to look at (`DISALLOWED_PATCH_TOOLS` in `chat/delegates.ts`) is disabled for its turns on top of whatever the user has toggled off — talking to the user is the parent's job.

Work that genuinely outlives a turn belongs to the host. `patch_watch` starts a command the host owns: it runs in its own process group, its output is retained, and it survives the turn that started it and the chat going idle. `patch_watch_list` reports what is in flight, `patch_watch_output` reads what a run has produced so far, and `patch_watch_stop` ends one and everything it started. When a run finishes the host delivers the outcome into its chat as a turn, the same way a self-wake is delivered.

It is the only way. The agent's own background running is switched off, and a Bash command that detaches something from itself (`nohup`, `setsid` or `disown` where a command begins, or a backgrounded subshell `( … &)`) is refused before it runs, in every permission mode, with a message pointing at `patch_watch`. This holds for Claude chats only: Codex in bypass mode and ACP agents run a command without asking the host first, so there is nothing to refuse it at, and what they detach is seen as a stray (§ Stray processes). Nothing reports a detached process back to the chat, so an agent that started one would wait on a result that never comes. A plain `&` that lives only as long as its command is allowed.

A run is persisted per chat, so a host restart re-adopts it; one whose process did not survive the restart is reported as failed rather than left pending for ever. One that finished while no host was attached is delivered by the next host with its real exit code and output, exactly as if the host had been there, and a `wakeOnMatch` line printed meanwhile is delivered once, from the persisted scan offset. Runs ride on chat state, so a surface shows what a chat has in flight without asking the agent.

## Background task completions

Native background sub-agents and `run_in_background` commands are refused (§ Background work), so a new transcript carries no `<task-notification>` block; an older one may. When one finishes, the SDK reports it on a user message carrying a `<task-notification>` block whose summary is a readable sentence naming the task and how it ended. The host puts that sentence on the transcript as a system message, so the completion is visible in its own right rather than only as the agent abruptly reacting to it.

The sentence names the task and how it ended — completed, failed, stopped or killed, carrying the process exit code where the task was a process. The wordings are the agent layer's, not ours, and the list is not closed: a sentence naming a task and ANY outcome ends that task, under the outcome it spells out where that is one we read exactly and under `ended` where it is not. Being unable to read a phrase must never leave the task it ended reading as still running, which is what an enumerated list of wordings did (`principles.md`). It is passed through unchanged: it is what surfaces read to render the completion (`14-design-web.md` § Background task completions), and it stands on its own where a surface does not. A block carrying no summary surfaces nothing — there is no sentence to invent.

While a background task is still running, the agent layer streams its output to a file on the host, under a per-session `tasks` directory named by the background id the launch reported (`/tmp/claude-<uid>/<project>/<session>/tasks/<id>.output`). A backgrounded command appends to it as it runs; a backgrounded sub-agent's is its transcript, so one lookup covers both kinds. A terminal session (§ Terminal sessions) is started by the same host on the same host, so following that file is how a surface shows what a running background task is doing (`14-design-web.md` § Main chat panel — Background task bar). The host neither creates nor parses these files.

The host answers a surface's request for what a set of running background tasks are costing the host, named by those same background ids. Every process in a backgrounded command's tree holds that task's output file open as both its standard output and its standard error, so the processes holding that file open are the task's processes; the task's cost is theirs summed. CPU is each process's share of one core averaged over its own lifetime, as the host's process table reports it — an average rather than an instant, because a number resampled every few seconds jitters without saying anything a reader can use. Memory is resident set size, which is current by nature.

A task with no such process is reported as unmeasured, not as zero: a backgrounded sub-agent runs inside the agent process and only links its transcript into the tasks directory, and a command whose processes have already exited leaves the file behind. Zero is a measurement, and a task that is genuinely working must never be indistinguishable from one that could not be measured (`principles.md`).

**A watch is a shell command in its chat.** It runs under the same permission decision and the same sandbox, or it is refused with the reason, which the agent gets as the tool's error. The host applies this when a watch starts, whoever asked, and again before a reboot re-runs one (a refused re-run is reported in the chat).

| Chat                                                                    | What a watch does                                                                                                                                                                 |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan mode                                                               | Refused.                                                                                                                                                                          |
| The shell tool switched off (§ Tools switched off)                      | Refused.                                                                                                                                                                          |
| Claude, default or accept edits                                         | The user is asked first, on a Bash permission card showing the command, even if a standing rule allows the tool.                                                                  |
| Claude, auto                                                            | The classifier rules on the call. If a standing rule in a settings file allows the tool, which would skip the classifier, the user is asked instead.                              |
| Claude, with `sandbox.enabled` in its managed, project or user settings | Refused in every mode: the host cannot run a command inside Claude's sandbox.                                                                                                     |
| Claude, bypass                                                          | Runs unasked.                                                                                                                                                                     |
| Codex, default or accept edits                                          | Runs inside `codex sandbox` with the `:workspace` profile on the chat's folder: no network, and no writes outside the folder and temporary folders. No user Codex config is read. |
| Codex, bypass                                                           | Runs unasked.                                                                                                                                                                     |
| Any other agent                                                         | Bypass only; refused in the other modes.                                                                                                                                          |

A `patch_watch` task must be given a `timeoutSec`; the host kills the task's whole process group when it is exceeded and delivers a `[watch]` message saying it timed out. A permission card for one shows its limit, whether it runs again after a restart (as it does unless told not to) and what output wakes the chat. Whatever the task prints is its progress: the last non-empty line of its output, and when it was written, are reported with each task so a surface can show it beside the elapsed time (`14-design-web.md` § Main chat panel — Background task bar). A task that prints nothing for an hour is flagged amber on the bar. A task may also be started with `wakeOnMatch`, a regular expression: while it keeps running, each complete output line that matches wakes the owning chat with a `[watch]` message carrying the matching lines (batched per poll, at most 20 per message), for monitors that stay up after an alert. Output is scanned incrementally from a persisted offset, a half-written line is never matched, and an invalid expression is refused when the task starts. The exit message is unaffected. At each check-in interval a task is still running (default one hour, a host setting; the agent may give a different `checkInMinutes` when it starts the task, and the user may change it from the bar, which restarts the clock), the host sends the owning chat a `[watch]` check-in asking whether it is still working as intended; the prompt text is a setting too, with `{description}`, `{running}`, `{lastOutput}` and `{taskId}` filled in. Each running task reports when its next check-in is due, and the bar shows it as `next check-in at HH:MM`; clicking it opens a field to change the interval. The interval and the prompt are host settings.

## Running work

One module owns what a chat has running: its `patch_agent` subagents, its `patch_watch` tasks and its stray processes. Each owner keeps its own state (the subagent's chat record, the watch's persisted record, the stray scan's book) and says when it changed; the module builds the chat's list from them and publishes the whole of it as `chat.running` whenever it differs from the last one sent (`03-wire-protocol.md` § Running work). Surfaces never poll for any of it, and none assembles a list of its own.

An item has a stable id (an agent's own chat id, a watch's task id, a stray's `pid:starttime`), a kind, a label, when it started, when it was last heard from where that is known, one line of detail (a watch's last output line), whether it can be stopped, and a status: running, waiting for the user, paused, or ended (done, failed, stopped) with when it ended. The list is the live items, newest first, then the ten most recently ended across all kinds, so a surface can show what just finished without the host keeping a log. Ended items live only as long as their owner remembers them: an agent chat's record, a watch's file, a stray's in-memory entry.

Progress that only changes what an item says, not whether it runs (a watch's last output line, an agent's last activity), is looked at about every fifteen seconds while it moves; every change of state publishes at once. The sidebar's `backgroundTasks` and `runningAgents` on `chat.state` are counts of the live items of the same sources, because the sidebar holds every chat and the list of none. A list is also sent with the first page of a chat's history. When the host starts, it publishes the list of every chat that already has live work (an agent running, a watch running), so the lists a reconnecting host sends again are never missing for work that has not changed since the restart; a host sends its non-empty lists again whenever it reconnects to the server.

One request stops any item, `chat.running_stop {chatId, itemId}`, and the host routes it to the item's owner: an agent is stopped like `patch_agent`'s stop, a watch's whole process group is killed, a stray and what it started are signalled. There is no reply: the list that follows shows the item ended, and a stop that cannot be done (not running, not that chat's) comes back as `chat.error`. The browser the agent has open is not an item: it has its own live channel (§ Browser — Hand-off).

## Stray processes

A chat can still start work that no tracked tool knows about: a script that detaches something itself is not refused (§ Background work). The shell exits, the process is adopted by init and keeps running. The host finds these so the user can see that something is running and stop it; they are items in the chat's running list (§ Running work).

A chat's shell commands carry `PATCH_CHAT_ID` in their environment. An environment survives reparenting and `setsid`, where a process group or session does not, so it is the handle. A stray is a process carrying the chat's id whose parent is no longer one of the chat's own processes AND which has been adopted by init or a subreaper. The second condition is what keeps the agent process itself (parent: the host or the durable runner), its MCP servers and any command still running inside the tree out of the list.

A stray is reported with its command line and when it started. One scan of the process table finds every chat's strays. It runs when the host starts, so a stray started before a restart is listed at once, and when a chat could have started one: after a turn ends or a Bash call returns (a couple of seconds later, so a burst is one scan). Only a process whose parent is init or a subreaper can be a stray, so the scan reads a process's environment only for those. While any stray is running the host re-checks just those processes every few seconds, because it cannot be told that a process it did not start has exited; that costs what the strays do, not what the host's process table does. When none is running the scanning stops. The host remembers each stray it has seen, in memory only, so one that exits is reported as ended, with when the host noticed, rather than vanishing. The ended time is the host's observation, not the process's own. Stopping one signals it and everything it started, and only if that id is currently one of that chat's strays, so a surface cannot make the host signal an arbitrary process.

Detection reads `/proc`, so it is Linux only. Where there is none, nothing is scanned: a chat on it has no strays and no warning. A scan that fails on a host that has `/proc` is reported on the chat's list as a problem, never as an empty list.

Nothing else on a user message is chat-visible. Tool results and the turn's own prompt echo arrive the same way and are not transcript entries.

## Output style

Patch shapes no output style. The only system-prompt content it sets is the patch-tools guidance (`principles.md` § No hidden prompt content). The model's default style stands. If the user wants to shape it (no emoji, terse voice replies, etc.) they do so in the CLAUDE.md of the chat's folder, which the agent reads itself — nothing in the platform layer invisibly steers the agent.

## Chat sessions

A chat that runs on Claude, Codex or an ACP agent has one session per branch, and a session owns one long-lived agent process inside its own detached runner (§ Turns outlive the host). The process starts with the branch's first message after nothing was running and ends when the session closes; the host never starts a second for the same branch and never starts one before the last has gone. A branch's session is made when the branch has work: the chat's active branch runs the chat's own turns, any other branch runs side turns that are logged to its own track and leave the chat's state alone. Switching the active branch closes nothing.

**Messages.** A message is written to its branch's ledger (`<chatDir>/session.json` for the root branch, `session.<branchId>.json` for any other) before it is acknowledged, then written to the process as it arrives. The agent decides what to do with it: a message sent mid-turn joins the turn at the next tool boundary, one sent while the agent is idle starts a turn. An ACP agent cannot add to a prompt that is running, so every message that arrives while it works, after-turn or not, is held in the ledger and sent as the next `session/prompt` when the running one returns; send-now is `session/cancel` followed by the prompt, and stop is `session/cancel` with every held message withdrawn. The ledger is the only record of work the chat owes the agent: each entry is `accepted` (written down), `handed` (given to the process), `started`, `completed` or `cancelled`, only ever moving forward, and an entry carries what its turn needs (origin, trigger, the bubble it retries, a fork). A restart reads the ledger and nothing else; an entry seen twice is a no-op the second time.

**Turns and settling.** A turn is the span of the transcript from the agent starting a message to its `result`. Two messages merged into one turn are two messages in one turn with one `result`. The chat settles, once, when the agent reports idle with nothing still handed to it: closing words, title, todos, hooks, goal checks and loops all run then, never between back-to-back turns.

**Stop and cancel.** Stop ends everything: the running turn is interrupted and every message the agent has not started, handed or not, is withdrawn, so nothing runs afterwards until a new message arrives. An agent that does not answer the stop has its process ended, and the message it was on is over with it: it is not owed, and the chat is at rest. A message can be cancelled until the agent picks it up. Send-now interrupts the turn and queues the message to run next; after-turn queues it behind everything. A message answering a question or approval is the answer, as before.

**What a process is started with.** Anything the agent can change live — model, permission mode, MCP servers, flag settings, effort where it can be set live — is applied when a message is sent and differs from what the process has. Anything it cannot is in the process's spec hash and compared on every send: folder, account, disabled tools, system prompt, settings sources, the session resumed or forked, an effort that cannot change live. A message sent with a different hash waits until the agent settles, the process closes, and the next one starts with it. A start that fails withdraws the messages that asked for it and says why in the chat.

**When a session closes.** After an hour idle (each branch's session on its own deadline); when the chat is archived, snoozed or deleted; when a restart-only setting changed; when the host is short of memory (the quietest idle session first, from the host's health sampler); when the credential the process holds is within fifteen minutes of expiring (a credential without an expiry never closes it); and when its output log passes its size limit. A close happens at settle unless the cause cannot wait. The next message starts a new process that resumes the provider session.

**Restarts.** A host that comes back finds each branch's runner. Where the process survived, the session takes it over and hands it anything the ledger holds that it never received. Where it did not, what the agent had not started goes to a new process and what it had started is continued on the provider's session. Nothing is run twice: the ledger and the chat's log both name each message.

**Codex.** A Codex session is one `codex app-server` with the chat's thread started or resumed once per process. A message sent while a turn runs is `turn/steer` into it; one sent with none running is `turn/start`; a steer refused because the turn had just completed starts a turn of its own. App-server has no queue behind a running turn, so an after-turn message is held in the ledger until `turn/completed`. Send-now is `turn/interrupt`, then `turn/start` once the turn has completed. Stop is `turn/interrupt` and withdraws everything not started. A message can be cancelled only while the session has not yet given it to app-server; a steered message is taken at once. The model and permission mode are sent with the next `turn/start`; the folder, account, MCP servers and instructions belong to the thread and are in the spec hash. A turn that fails on an account out of credit marks the account and closes the session; the messages it had started are sent again on the next account.

**Not on the session.** Every provider opens a chat's session through its backend's `openChatSession`; `run` answers one message and is what the host's own one-shot callers use. The host's own title and status turns never join a chat's session. A host too old to take a message straight in keeps being served by the server's queue.

A message the agent harness generated is not a message the model wrote, and is never rendered as one. Claude Code injects its own turns — stamped `model: "<synthetic>"` with zero input tokens — and on resuming a session whose last turn died it answers its own `Continue from where you left off.` with something like `No response requested.`. Shown as the assistant's reply, that is a turn which produced nothing reading as a turn which answered: the silent success this app has no room for. A synthetic assistant message is not forwarded at all: the host drops it and logs a warning, and a real API error or limit reaches the chat through its own typed path. Records written before this change hold it as a `system` notice flagged `synthetic`; the fold drops those, and the field is still accepted on read. The marker must be PRESENT to fire: a provider that carries no such marker is not synthetic, and relabelling its replies would be the worse bug. A placeholder Claude Code writes into its own session without sending it over the SDK stream is not shown: Patch does not read the session (§ Provider adapters). Claude Code also sends these placeholders back to the model on later resumes; that is the provider's behaviour and is left as is.

A turn the agent could not complete is recorded as a failed turn, whether or not the agent process exited. A warm agent reports a refused request — a spend or rate limit, a rejected credential, an invalid session — by ending the turn normally and putting the refusal in its reply, so a host that only watches for a process to die reads a failure as a finished turn and prints the refusal as though the agent had said it. The refusal is a failure: the turn runner waits where the cause is one an owner can lift, and it surfaces as the chat's error otherwise (`12-error-and-offline.md` § The turn runner).

## Self-wake

A self-wake lets a chat ask the host to re-invoke itself after a delay — "in 10 minutes, deliver this message back to me as a new turn". It's the primitive behind self-rescheduling reminder/check loops (e.g. a go-to-bed nag that fires every 10 minutes from 10pm until you acknowledge, then stops), and behind a fixed-cadence loop that never needs re-arming at all (e.g. "check on the build every 5 minutes").

Why the host owns it, not the agent. The agent can't usefully wait inside a turn (it would hold the SDK `query()` open and die on a restart), and the agent's native `CronCreate` does not work here: a turn runs to completion and ends, no agent process outlives the call it belongs to, and the host wires no agent cron/hooks — so an in-session cron has nothing to fire it. Because a visible-but-dead tool is a trap, the adapter switches off the `Cron*` family (§ Provider adapters), so the agent only ever sees `patch_wake_me` and `patch_loop`. Instead: the agent calls one of them and ends its turn (no blocking). The host holds the timer; when it fires, the host delivers the message into the same chat exactly like any input, resuming the provider session. (If the chat is mid-turn, a plain `patch_wake_me` wake is held, marked `waiting`, and delivered once when the turn ends rather than queued behind it; one pending wake per chat, so a held wake is never duplicated. A `patch_loop` tick is absorbed instead: see "count the interval from the end of the turn", below.)

Durable. The pending wake is persisted per-chat at `~/.patch/chats/<chatId>/wake.json` (atomic write). On host restart, every persisted wake is re-armed; a wake whose time passed during downtime fires once on boot (catch-up — the agent's own clock-check decides if a late wake is still relevant), and one past its optional `notAfter` cutoff is dropped. This is the durability `CronCreate` (in-process, dies with the turn) cannot provide.

One-shot + adaptive loop, or `patch_loop`. A plain wake fires exactly once, then the file is cleared. To loop adaptively, the agent calls `patch_wake_me` again on each fire with whatever next interval it decides — the cadence is the agent's own choice ("in 10 min", "in 20 min", escalating), not a fixed cron. This depends on the agent's behaviour each cycle: if a turn errors, or the agent simply doesn't get around to re-arming before the turn ends, the loop silently stops with nothing saying so. `patch_loop({ message, every, notAfter? })` is for the common case where that dependency isn't wanted — a fixed cadence, decided once — and removes it: the host itself re-arms `fireAt = now + every` every time the record fires, instead of clearing it, so the cadence is mechanically guaranteed rather than agent-remembered. One pending wake per chat either way (a loop and a plain wake share the exact same `wake.json` slot — both are "the host will deliver a message into this chat later", so arming one replaces the other). The agent stops an adaptive loop by doing nothing further; either kind is stopped early with `patch_cancel_wake` — there is no separate tool to stop a `patch_loop`, because a recurring wake is still just a pending wake, one that happens to re-arm itself.

A loop's `every` counts the interval from the END of a turn, not from whenever a tick happened to land. A tick that comes due while the chat's pump is already occupied — an unrelated turn still running, or (the common case when a turn outlasts `every`) the turn the loop's own previous tick started — is absorbed, not queued: the host marks the record `waiting` and arms nothing further, so a turn far longer than `every` is never followed by several identical `[wake]` turns queued up to run back to back once it finally settles. The moment that turn actually ends, the host arms a fresh `fireAt = now + every` from then — "every 3 minutes" means 3 minutes of quiet between checks, not a tick stacked for every 3 minutes the chat happened to stay busy. `waiting` is persisted on `wake.json` alongside the rest of the record, so it survives a host restart: a loop found `waiting` on boot re-arms immediately, since from the fresh process's point of view whatever turn it was waiting on is, one way or another, over. A plain `patch_wake_me` is held the same way but delivered once at turn end, not re-armed.

Tools (see `06-threads-manager-speakers.md` § Cross-chat tools): `patch_wake_me({ message, in | at, notAfter? })` — exactly one of `in` (relative: `"10m"`, `"1h30m"`, seconds, or `PT10M`) or `at` (absolute ISO 8601, computed by the agent in the user's TZ); `patch_loop({ message, every, startIn? | startAt?, notAfter? })` — `every` is the same relative-duration grammar as `in`, and the first fire is one `every` from the call unless `startIn` (relative) or `startAt` (ISO 8601) chooses it (then that cadence forever, or until `notAfter`/cancellation); `patch_cancel_wake()` stops whichever of the two is pending. Delivered turns carry a `[wake]` prefix, as metadata-as-data like `[voice • …]` (see `principles.md`), for both kinds alike. Re-arming never silently moves the clock: an identical `patch_loop` (same message, cadence, cutoff) keeps the existing `fireAt` and says so; a different one replaces it and the result reports what was replaced and the new fire time. `patch_wake_status()` reads the pending wake/loop without touching it.

A surface can arm or stop a loop too, not just the agent: `/loop <interval> [--in <delay> | --at <HH:MM>] <message>` typed in the composer (`--in`/`--at` choose the first fire; `--at HH:MM` is the next local occurrence) sends `chat.loop_request` (`03-wire-protocol.md`), which reaches the identical `scheduleWake`/`cancelWake` calls `patch_loop`/`patch_cancel_wake` reach — a bare `/loop` cancels. This is unlike `/remind`, which is pure user-owned banner state with no agent-tool equivalent; a loop needs to land on the real scheduler, since the agent can arm, see, and stop the very same one.

A pending wake is a scheduled future turn in the user's chat, and is visible as such: the host carries it on `chat.state` as `pendingWake` — `{ message, fireAt, notAfter?, every?, waiting? }`, or `null` when nothing is armed — read straight from `wake.json` on every state emit, so it is correct after a restart and after a catch-up fire. `every` (ms) is present only for a `patch_loop` record; its absence is what tells a surface this is the plain one-shot kind. `waiting` is present (and `true`) only while that loop is absorbing a tick, per the above — `fireAt` is stale then, so surfaces read `waiting` instead of trusting a countdown to a time that isn't real yet. State is re-emitted the moment a wake is scheduled, replaced, cancelled, or fires, and the moment a loop's `waiting` tick is absorbed and the moment it's re-armed on turn-end — a firing `patch_loop` record re-emits too, since its `fireAt` just moved (a firing plain wake clears to `null` instead, as the delivered turn lands). Surfaces render it as a bar above the chat showing the countdown to `fireAt` and the wake message, or "waiting for current turn" in place of the countdown while `waiting` is set (`14-design-web.md` § Main chat panel). Every wake's bar carries a dismiss (×) control and an edit control, since a wake is as likely to be watched by the user as armed by the agent and either can cancel it. Dismiss cancels (`chat.loop_request` with `loop: null`). Edit opens a roomy modal with the message in a large text area plus the interval (loop) or fire time (one-shot); saving re-arms through the same request, replacing the pending wake, and an unchanged fire time is kept exactly.

Self-wake vs job vs `CronCreate`: a job (`08-triggers-and-jobs.md`) is an externally-defined schedule that fires into a usually-new chat (durable, server-side); a self-wake is a chat re-invoking itself, adaptive or fixed-cadence, and self-terminating or explicitly cancelled (durable, host-side, per-chat); `CronCreate` is the agent's in-session timer — unavailable in the host's session model, so Patch provides self-wake in its place.

## Task list

The agent tracks its work with Claude Code's native TodoWrite tool. The host observes those tool calls and mirrors the list onto chat state as `todos` — `{text, status}` per item, status ∈ pending / in_progress / completed — carried on `chat.state` so every surface can show what the chat is working through (`14-design-web.md` § Main chat panel). The mirror follows the agent's list and is not persisted: a rehydrated chat starts empty until its next TodoWrite.

History: the agent's TodoWrite replaces its whole list, so the mirror keeps the items finished earlier that a new list no longer names, ahead of the new items, so the list stays a record of what was done.

Keeping the agent on the list. When a turn settles idle with items still incomplete, the host fires the head incomplete item back into the chat as a fresh `[todo]`-prefixed turn, so the agent works one focused item at a time instead of drifting. The fired turn's visible text says the line is one of the agent's own TodoWrite items and asks it to mark it in_progress now and completed once it is done; without that cue the agent does the work and leaves the item reading pending for ever.

An item already fired that comes back still incomplete is not re-fired — the agent stopped for a reason (usually a question for the user), and re-firing would steamroll the user's turn. A whole turn was spent on it, so the host marks it in_progress rather than leaving it reading pending, which would claim it was never started. The host never marks an item completed: only the agent or the user closes one out.

The user owns the list too. A surface rewrites it — edit an item's text, change its status, add or delete items — with `chat.todos_request`, which carries the whole list; the host adopts it wholesale, emits `chat.state`, and the auto-advance above then fires from the edited list. The agent's own TodoWrite state lives inside its session and cannot be written from outside, so the host tells it instead: the next turn on that chat begins with a visible note, part of the user's message in the chat's record, saying whether the user or another agent edited the list, naming the current list and asking the agent to call TodoWrite to adopt it. Without it the agent's next TodoWrite would silently overwrite the user's edit. The note is one-shot: it goes with the next turn and is then cleared. A task-list item may carry `attachments` (the same refs a composer send carries) beside its `text`: the user queues it from the composer's send menu, "Add to todo list" (`14-design-web.md` § Composer), which uploads the files and appends the item instead of sending, so an item can stand in for a whole prompt. When the item fires, the host sends its attachments with the `[todo]` turn; the agent's own TodoWrite carries none, so when the host mirrors a TodoWrite it keeps the attachments of the previous item with the same text. Surfaces queue new items in a local draft and send them in a single `chat.todos_request` when the user finishes entering them, so the host only ever sees the completed batch; the draft is never on the wire.

## MCP server

Patch ships a stdio MCP server. It is not registered in the agent's user-scope config — instead, every SDK `query()` the host makes passes an inline `mcpServers` option:

```ts
mcpServers: {
  patch: {
    command: 'node',
    args: [patchToolsServerPath],
    env: {
      PATCH_HOST_SOCKET: '~/.patch/host.sock'
    }
  }
}
```

The SDK launches that script as a child process for the duration of the query. To execute side effects (look up other chats, fan out a notification, modify a job), it talks back to the host over `PATCH_HOST_SOCKET` — a Unix domain socket the host owns. The host holds all state; the MCP child is a thin wire.

The MCP child calls as its chat. The host puts that chat's token in the agent process's environment as `PATCH_CHAT_BEARER` (§ Control IPC), the MCP child presents it as a `Bearer` on each call, and the host reads the chat from the token. The child never sends a chat id of its own and is never given the local key. A child started without a token exits with an error.

The token never appears in a command line, which other local users can read. How it reaches the MCP child depends on the provider:

| Provider   | Delivery                                                                                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude     | The agent process's environment, which the MCP child inherits.                                                                                                                                                                                                                        |
| Codex      | The agent process's environment; the server's config names the variable in `env_vars`, because Codex does not pass its environment to MCP servers otherwise.                                                                                                                          |
| ACP agents | The agent process's environment, and the server's `env` in the `session/new` request, because whether an ACP agent passes its environment on is the agent's choice. That request travels over the agent's stdin, and the runner's record of it sits under the `0700` turns directory. |

Identity is plumbing, not call-time. The chat agent doesn't pass its own ID and the model doesn't echo it; a tool call cannot name a different caller, because there is no field for one.

Patch writes Claude Code's config only when the user edits or removes one of Claude Code's MCP servers in Settings (§ Claude Code's MCP servers below), and then only that server's entry. Patch's own MCP exists for the lifetime of patch-driven queries.

No tool-surface scoping. Every chat gets every tool. A coding chat can in principle call `patch_spawn` or `patch_job_create`; nothing in its prompt will steer it there.

### Tools switched off

A person can switch tools off for a chat (`14-design-web.md` § Tools panel). The host keeps the list with the chat (`disabledTools` in its `meta.json`), so it survives a restart and holds for every turn, whoever starts it: a wake, a watch, a job, another chat, a subagent's report or a message from another device.

Only a list on a person's own message changes it, and an empty list turns every tool back on. A message that carries no list leaves it as it is, and a list on anything else is ignored. The host reports the list on `chat.state`.

What a chat starts has the chat's list off too: a subagent, and a chat its agent starts, on this host or another, with `patch_spawn` (`disabledTools` on `patch.spawn`) or over the API. A subagent spun off into its own chat keeps what it had off. A later change in one chat does not reach the other.

A job a chat creates or edits keeps the chat's list with it (`disabledTools` on the job, put there by the host), and every chat the job starts has those tools off. Each such write adds to the job's list and nothing takes from it. A job only a person wrote has none. A chat that continues another (`04-chats-and-folders.md` § Provider switches, § Moving to another host) starts with that chat's list, and the Manager takes its list to the host it moves to; the server sends both from its record of the chat. A host below protocol 25 would start these chats with every tool on, so it is not asked to: the job's run, the new chat or the move fails, saying to update it.

A chat whose shell tool (`Bash`) is off cannot start a command another way: the host refuses it a watch, a `script` job action and a job gate (`403 start_exceeds_parent`). A watch already running when the tool is switched off carries on, but a reboot does not run it again. Jobs already written, and any a person writes, are unaffected.

A tool of Patch's own that a chat does not have is off for its shell too. The host refuses the chat's token every request that only such tools make (`403 forbidden`): on the tool's own control route, on another route of the socket that does the same, and through the relay to the server. This covers the chat's list, a group off for every agent, and the tools a subagent is not given. One table (`control/toolRoutes.ts`) says which requests each tool makes; tools that share a route are told apart by what they send it. A person's own terminal is not held to it.

The limit of this: it stops an agent asking Patch, not doing the work itself. With a shell it can still run a command, wait, fetch a page or start another program by hand. Jobs are no tool, so `patch jobs` still works, within what `10-auth.md` § Callers asks a person, and a job can message or start a chat. To stop those, switch the shell off.

### What else a chat gets, beside `patch`

A group of Patch's own tools switched off for agents (`agentToolGroupsOff`, Settings → Tools (MCP), `07-voice-app.md` § Voice tools) has its `patch_*` tools added to every turn's disabled tools, beside the chat's own off set.

By default a fresh host adds nothing beyond `patch` itself — Settings → MCP seeds a host with the `playwright` + `chrome-devtools` pair `disabled`, so nothing but `patch` reaches a chat until a user turns one on.

Every query sets `strictMcpConfig`, so Claude Code adds no server of its own: a chat's tools are `patch`, the servers in Settings → Tools (MCP) that are switched on, and Claude Code's servers shown there and switched on. The SDK is handed these inline; a chat's private `CLAUDE_CONFIG_DIR` (`claudeUserConfig.ts`) holds only its transcript, trust and links to the user's skills and settings (copies, for a restricted process), so it never carried the user's `mcpServers`.

The host's own list (Settings → MCP, `harnessMcpServers`) is the servers the USER told Patch to add, editable through Patch's own settings tools. Only the `enabled` entries reach a chat. A server in it is either a command the host starts or a remote Streamable HTTP server (`url`). Its bearer token, if it takes one, is the account's, saved write-only on Settings → Tools by address (`mcpTokens`, in the encrypted shared secrets) and sent to every host in the snapshot. A chat's agent reaches a remote server directly, with the token sent as `Authorization: Bearer`. None of these servers goes on an agent's command line, which anyone on the machine can read and where an address or argument can hold a key: for a Claude chat they are in a private file for as long as its process runs; the host's own clients (MCP Apps, the voice's tools, `07-voice-app.md` § Voice tools) connect through one shared client (`mcpClient.ts`). Each entry also carries `voice` and `voiceOff`; `enabled` is the agent's switch.

### Claude Code's MCP servers

The servers the user already told the `claude` CLI to add are shown, per host, in Settings → Tools (MCP) and are the host's to read:

- `~/.claude/settings.json` → `mcpServers` (user scope);
- the global `mcpServers` and each `projects[<folder>].mcpServers` in Claude Code's global config (user and project scope). That file is `.claude.json` in the real `CLAUDE_CONFIG_DIR` when one is set, else `~/.claude.json`;
- a project's `.mcp.json`, only for names in that project's `enabledMcpjsonServers` (a human trust-approved it in the `claude` CLI; an unapproved entry is not one Claude's own process would run unattended), and only when the host trusts that folder (`04-chats-and-folders.md` § Folder trust).

The host reads every scope and every project, not one folder, and reports the list in its description (`claudeMcp`, `03-wire-protocol.md`). Each entry carries its name, its origin (which file, and which project), the command or address it is reached by, whether the host has it switched on, and why it cannot be loaded when it cannot (SSE transport, custom headers, no command or address). An entry that cannot be loaded is shown with the reason and is never handed to a chat. The host reads the files again when a chat starts and when one of them changes (a file watcher, with changes compared by content because Claude Code rewrites its global config constantly), and announces only a change in the servers.

A stdio entry that runs `mcp-remote <url>` is a remote server at that URL. It is never started: Patch reaches the URL itself, and the sign-in a bridge would have opened in a browser is Patch's own, run by the server with the credential shared by every host (`01-server.md` § Settings, `mcpOAuth`). Patch holds one sign-in per address, so a second bridge to an address with its own environment or flags (a second account through `MCP_REMOTE_CONFIG_DIR`) is shown as unusable rather than borrowing the first one's account; a bridge run with `--transport sse…` is unsupported like an SSE entry.

A server is switched on or off per host and name (`claudeMcpOff` in `host.json`, changed by `host.settings`'s `claudeMcpSet`). It starts on; Patch never writes Claude's files to switch one. What a chat in folder F gets from Claude Code's config is: the user-scope servers, the servers of F's project, and F's trusted `.mcp.json` servers, the later overriding the earlier by name (project over user); minus the ones switched off, the ones that cannot be loaded, and a remote one that needs sign-in and has no credential. A name in the host's own list wins over the same name here. This is one rule, `activeFor` in `claudeMcp/index.ts`, used for a chat's agent and for MCP Apps; Claude Code's servers are the agent's only, never the voice's.

A remote server needs sign-in when the host's read of it was refused (HTTP 401) and Patch holds no credential for its address (`mcpOAuth` or `mcpTokens`). Such a server is not handed to a chat; signing in (a click, never automatic) makes the credential appear in the snapshot and the server joins the next message with no further step. The host reads a remote server's tools with a plain HTTP request; nothing opens a browser.

Editing. The user can change or remove one of these servers. `host.claude_mcp_save` and `host.claude_mcp_remove` name the server, its origin and, for a save, the new command or address. The host reads the file, changes only that server's entry (every other key, and any key of the entry the editor does not own, is kept as it was), and writes it back the way Claude Code does: under Claude Code's own lock (`<file>.lock`, taken with `proper-lockfile`, which Claude Code uses around its writes), to a temporary file in the same directory renamed over it, with the same mode. A file that does not parse is refused and left as it is. A save of an entry that is a bridge keeps the bridge's shape. A server in a project (its entry in the global config, or the folder's `.mcp.json`) is written only when the host's own read reports that server at that origin, so a request cannot name a folder of its choosing. A failed write is refused to the surface that asked, with why. Adding a server to Claude Code's config is not done from Patch. A chat that is running takes the change with its next message, since its servers are handed to it then.

## Control IPC (local CLI ↔ host)

`patch <subcommand>` invoked on the host itself (e.g. while SSH'd in) talks to the running host over a Unix domain socket at `~/.patch/host.sock` (HTTP framing over the socket), not via the public WebSocket. The socket path is fixed under `~/.patch`, so the local CLI finds it without a port-discovery file. The socket is created mode `0600` (owner-only).

| Endpoint                         | Verb | Purpose                                                                        |
| -------------------------------- | ---- | ------------------------------------------------------------------------------ |
| `/stop-chat`                     | POST | SIGTERM a tracked chat                                                         |
| `/stop`                          | POST | Shut the host down                                                             |
| `/host`                          | GET  | This host's self-description — the same content as its `host.host` report      |
| `/folders`                       | GET  | This host's folder registry                                                    |
| `/folders/add`                   | POST | Designate a project root                                                       |
| `/folders/remove`                | POST | Drop a designated project root                                                 |
| `/backends`                      | GET  | Each backend's version and this host's view of its shared accounts             |
| `/models`                        | GET  | This host's model catalogue across its backends                                |
| `/components/install`            | POST | Install an optional component                                                  |
| `/components/remove`             | POST | Delete an installed component                                                  |
| `/claude-settings`               | GET  | This host's Claude Code settings.json text and memory entries                  |
| `/claude-settings/memory/delete` | POST | Delete one memory entry                                                        |
| `/claude-settings`               | POST | Replace settings.json with `{text}`; text that is not a JSON object is refused |
| `/claude-mcp/save`               | POST | Change one of Claude Code's MCP servers in its config                          |
| `/claude-mcp/remove`             | POST | Remove one of Claude Code's MCP servers from its config                        |
| `/update`                        | POST | Apply an available host update                                                 |

Below the chat endpoints, the socket carries every host-scoped control of
`03-wire-protocol.md` § Host events that this host owns, one endpoint per
frame, because the CLI's default host is the host it runs on (`17-cli.md`
§ Hosts and the CLI) and those commands must work there without a round trip
through the server. A host-scoped control added to the wire gains its endpoint
here in the same change. Shared settings are not host-scoped and have no
endpoint here: the CLI changes them through the server wherever it runs
(`01-server.md` § Settings). Three host controls are reached over HTTP too, even
when the CLI is invoked on that host, because the server owns them rather than
the host: minting a registration code for a new host, renaming a host, and
revoking one.

Every request carries a `Bearer`, and the bearer says who is calling. There are two kinds of caller:

- **The host caller** presents the local key. It is the CLI a person runs in a terminal on that host.
- **A chat caller** presents that chat's token. It is the chat's agent: its MCP child, and the `patch` CLI run from its shell.

Whose calls they are is decided where a process is started, not by the command line. The host starts everything it launches with `PATCH_CHAT_BEARER` set and empty, which the command line reads as a chat with no token and refuses. A launcher then says otherwise: a chat's agent process, tools and background commands are given that chat's token, and so is a job's command a chat wrote (`08-triggers-and-jobs.md` § Whose command it is). What a person drives or wrote (a terminal session, a job's command, a message hook's script) and the host's own update are started without the variable, and `patch` there is the host caller. So a new kind of process calls as nobody until its launcher names someone.

A route that acts for the calling chat — wake me, set my goal, show my file, send a message from me — takes the chat from the bearer and from nowhere else; no request names its own caller. The host caller is refused on those routes (`403 chat_only`). The host caller is asked nothing. For a chat caller every route states one of four things, and a route that does not is a type error and stops the host from starting: it is open (it reads, or acts on the calling chat alone); the server decides, because the server runs it; it is a tool a person switched on, asked about only for a restricted caller (`08-triggers-and-jobs.md` § Outside content); or it says what a person must allow, and the host checks with the server before it runs (`10-auth.md` § Callers, `03-wire-protocol.md` § Sensitive actions). A route that asks first settles exactly what it would do, and that is what runs. What the host runs itself for a chat in the caller's lineage (change model, turn off, resume, a subagent's stop, another chat's tab, its call) follows the server's rule for a restricted caller (`10-auth.md` § Sensitive actions): the host remembers which chats such a turn started, and after a restart asks. A chat's own browser tabs, and for a subagent looking at those of the chat it works for, are not held to it: a restricted turn is asked about the site instead (§ Browser). A subagent that acts in such a tab, or closes it, asks. A chat is refused what its switched-off tools ask for (`403 forbidden`, § Tools switched off) before anything is asked, so no approval lifts that. `/healthz` needs no bearer. When the CLI runs on a different host, it goes via the WebSocket server, not this IPC.

The host is the only party that mints that key: it generates one on first start and keeps it at `~/.patch/local.key` (mode `0600`, beside the socket), rotating it on each start. The CLI a person runs there reads the file, which the fixed path under `~/.patch` makes findable without discovery. No agent process is handed it.

A chat's token is `chat.<chatId>.<HMAC-SHA256(secret, chatId, epoch)>`. It is derived, so the host keeps no table of tokens. The epoch is the chat's `tokenEpoch` in its `meta.json`, moved on each time the chat is archived or deleted; at 0 the chat id alone is signed. So a leaked token dies with its chat: it is refused while the chat is archived, deleted or not on this host, and an old one stays refused if the chat comes back. A restricted turn's agent process and background commands are given a second token for the chat, whose signature also covers that they are restricted, so their calls are restricted for as long as they run, whatever the chat is doing by then. The secret is minted on the host's first start and kept at `~/.patch/chat-token.secret` (mode `0600`). It is not rotated on each start: a chat's agent process outlives a host restart (§ Host restarts) holding its token in an environment nobody can rewrite, so a new secret would cut every running chat off from its own tools. Replacing the file revokes every token; chats running at that moment are refused (`401`) until their process is restarted.

The limit of this boundary: `local.key` and `chat-token.secret` are files of the same user the agent runs as. A tool call that names them is refused in every permission mode, but a shell that hides what it opens is not seen, so the token confines a determined agent only where the provider's sandbox stops it reading those files (`10-auth.md` § The authority of a turn, which says what is refused and what is not). For the same reason a restricted process that reads another process's environment could find the chat's other token.

## Terminal sessions

The host owns the project filesystem, so it also owns the shell. A surface
can open a terminal session against a folder and drive it over the wire — the
escape hatch for the things the agent is not the right tool for: `git clone`ing
a repo into a project root so a chat can be opened in it, `pnpm install`, a quick
`ls`. Without it a remote host is a closed box: there is no way to put a new
folder on it from a surface.

- A session is a long-lived shell process (`$SHELL`, else `bash`) started
  with `cwd` = the requested folder, stdin/stdout/stderr piped. Long-lived, so
  `cd` and shell state persist across commands, exactly like a real terminal.
- Every shell, pipe or PTY, runs under a small python3 runner the host starts,
  not as a child of the host. The runner is detached and owns the shell.
  Everything the shell prints goes first to an output log in
  `<patchHome>/terminals/<runner>/`, and the host talks to the runner over a
  unix socket in the same directory, which answers only a connection that first gives
  the key the runner was started with, so a host that is not there loses nothing
  (§ Surviving a host restart). A pipe session's log keeps stdout and stderr
  apart, so output replayed after a restart keeps its stream. python3 must be
  installed on the host (macOS without the Xcode command line tools only has an
  installer stub); a host where the runner cannot start answers an error naming
  python3 and how to install it (`internal` for a pipe session, `pty_unavailable` for a PTY), never a
  shell started some other way.
- A named folder is validated the same way a chat spawn is — it must exist
  on the host. A missing one is a loud `folder_not_found`, so a shell always starts where the
  caller asked.
- Omitting the folder is a different, explicit request — "a shell anywhere I
  can work" — used by the new-chat terminal, where no folder exists yet (that
  being the reason a shell is wanted). The host starts it in the first
  published project root that exists — where a clone is actually going — and
  falls through to `$HOME` only if it has no usable root. Either way `ready.cwd`
  reports the real directory, so the surface displays the path in use.
- Input is raw: whatever the surface sends is written to the shell's stdin
  verbatim. Output is raw: stdout and stderr are streamed back in chunks as
  they arrive, tagged with which stream they came from. The only bytes the
  host interprets are its own completion sentinel, below.
- Command completion is reported. A pipe shell prints no prompt and echoes
  nothing, so a command that produces no output — `cd`, `export`, `mkdir` —
  would otherwise be indistinguishable from one still running. Each session
  mints a random marker when its shell starts, and every input ending in a
  newline is followed on the same stdin by a command that prints that marker
  with the preceding command's exit status. The host strips the marker line
  out of stdout, so it never reaches the surface as output, and reports the
  status instead. Input that does not end in a newline is a partial line and
  gets no sentinel.
- Stripping the marker means holding back only those trailing stdout bytes that
  could still turn out to be the start of one, since the marker can straddle a
  chunk boundary. Everything else goes out as it arrives: a prompt written with
  no trailing newline must still appear immediately. stderr is never held.
- A command that reads stdin itself, or a multi-line construct typed line by
  line, consumes the sentinel rather than the shell, so it reports no
  completion until it exits. It stays reported as running, which is true.
- Output and completions are reported in the order the shell produced them. One
  chunk routinely carries the tail of one command's output, its sentinel, and
  the start of the next, so reporting the completions separately would file a
  failure above the error that earned it — or, on a chunk that lands mid-line,
  between the two halves of one message.
- Interrupt is a separate signal frame (`SIGINT`) delivered to the shell's
  children (the runner records the shell's pid), so a runaway command is
  killable without killing the session.
- Lifecycle: the session ends when the surface closes it, when the shell
  exits (exit code reported), or when it goes idle for 30 minutes. The shell
  runs under its own process, so a host restart leaves it running and the host
  reattaches (§ Host restarts), delivering the output produced meanwhile. A
  machine restart ends every session, and the surface is told.
- Limits: there is NO cap on concurrent sessions per host. A count of shells
  bounded nothing worth bounding — an idle session is one piped `bash`, and the
  real cost is what a session runs — while the slots it did withhold were easy
  to exhaust by accident, since closing the drawer keeps the shell alive and a
  reloaded surface strands its old session until the idle timer reaps it. The
  idle timeout is what bounds accumulation. A per-session output rate cap
  remains, so a `yes`-style firehose cannot flood the link.
- This is not a sandbox. A terminal session runs with the host's own
  privileges — the same privileges the agent already has on that host. It adds
  no new authority, and it is reachable only by an authenticated surface.
- Git identity is the user's own: the host runs as them, so `~/.ssh` and
  `~/.gitconfig` are already in place and a private clone authenticates as it
  would in their terminal. `GIT_TERMINAL_PROMPT=0` is set, so a credential prompt
  on a session with no TTY fails immediately.

By default a session is a pipe shell, as above, so full-screen curses programs
(`vim`, `htop`) and password prompts that demand a TTY do not work in it. That
is the web drawer's trade: its use case is clone/install/inspect.

### PTY sessions

An open that carries a window size (`pty: {cols, rows}`) gets a real
pseudo-terminal instead, for a surface that draws with a terminal emulator (the
phone's host terminal, `15-design-mobile.md` § Terminal). The
shell is a login shell (`$SHELL -l`, else `bash -l`), like an ssh session, so
the user's profile puts their own tools on PATH. It echoes, prompts, completes
on Tab and runs full-screen programs.

- The PTY is allocated by the session's runner — no native module. A host where
  the runner cannot start answers `pty_unavailable`, never a pipe shell instead.
- `ready` carries `pty: true`. A surface that asked for a PTY and gets a ready
  without it is talking to a host that predates the field and opened a pipe
  shell; it refuses the session and closes it.
- `TERM=xterm-256color`. `GIT_TERMINAL_PROMPT` is not set: a terminal can answer
  a credential prompt. When the host's environment names no locale at all, a
  UTF-8 character type is declared so the shell does not fall back to ASCII.
- Output is one stream, raw terminal bytes, decoded as UTF-8 without splitting
  a character across chunks. There is no completion sentinel and no
  `command-exit` — the prompt says when a command is done.
- Ctrl-C (`signal`) is the ETX byte written to the terminal, so the line
  discipline interrupts the foreground job exactly as a keyboard would.
- `resize` sets the window size, which is what sends the foreground program its
  SIGWINCH. A resize for a pipe session is refused with `not_a_pty`.
- Folder validation, the idle timeout, the output rate cap, the lifecycle and
  the privileges are those of every session, above.

#### Surviving a host restart

A host restart leaves every terminal session's shell and its running programs
alone, pipe and PTY alike (§ Host restarts).

- On stop the host lets go of each runner without ending it. On start it reads
  `<patchHome>/terminals/` and reattaches each session to the surface that
  opened it, delivering the output printed since the last byte the previous host
  handed over (the host records that offset beside the session, so nothing is
  delivered twice and nothing is skipped). Replayed scrollback is not subject to
  the output rate cap.
- A surface that opens the `sessionId` of a PTY session the host has running
  gets that shell, not a new one: `ready`, then the whole scrollback drawn
  again, and the same shell state. Opening the `sessionId` of a running pipe
  session replaces its shell, as before.
- A pipe session keeps its completion sentinel beside it, so commands finished
  after the restart are still reported.
- The log keeps the last 2 MiB of output once it passes 4 MiB. Offsets stay
  absolute, so a host asking for output that was trimmed is given what remains.
- A shell that ended while no host was attached is reported on start: its last
  output, then `exit` with its status and `shell_exit`. A runner that is gone
  with its shell and no record of it ending (the machine restarted) is reported
  as `exit` with a null code and `daemon_shutdown`; the surface offers Restart.
- A runner with no host attached for 30 minutes ends its shell, so an orphaned
  terminal does not outlive the user's interest in it. The idle timeout applies
  as before once a host is attached.
- The server keeps every terminal session's route when its host goes offline
  and tells the surface nothing while the host is away: a restart is a blip, not
  an end. When the host returns, what the surface sees is the host's own
  reattach report, an `exit` for each shell that ended while away and the output
  printed meanwhile for the rest. Only a host that has not returned within two
  minutes of being announced offline has its sessions reported lost, each as
  `exit` with a null code and `daemon_shutdown`.
- A surface holding a PTY session asks for it again by `sessionId` when its host
  comes back, and when its own link to the server returns. The reply is `ready`
  and the whole scrollback, which replaces what the surface has drawn (the phone
  clears its emulator on that `ready`). A session reported lost reopens the same
  way and gets a fresh shell under the same id. The web drawer's pipe session
  needs nothing of the kind across a host restart: its route stays, so the
  output printed meanwhile and later commands' results simply arrive. Only the
  web surface's own link dropping makes it open a fresh shell.
- A session record that cannot be read is discarded. The scrollback is on the
  host's disk, readable only by its user.

## Files

One file service by absolute path, on the host that owns the disk (`03-wire-protocol.md` § Files). Every surface reaches files through it — the web sidebar, the phone's Files tab, a link in a chat — and nothing is relative to a chat. The host owns disk truth and agent-change tracking; `packages/client` owns what a surface holds of it (`14-design-web.md` § Files).

- Not confined to the project roots. A surface that can reach this can already open a terminal on the host, which reaches every file the host's user can, so a narrower API would guard nothing.
- A path must be absolute and already normal (no `.` or `..` segments, no doubled or trailing slash); anything else is `path_invalid`, never resolved against something the surface did not name. A `list` with no path lists the host user's home directory and reports its absolute path.
- An agent's request is held to the real path (`10-auth.md` § Asking a person). The server first has the host resolve it (`forAgent: 'resolve'`): every link followed, and for `create`, `mkdir`, `rename` and `delete`, which act on a name, every link above that name. That path is what the card shows and all the host is then sent (`forAgent: 'run'`). The host resolves it again as it acts, and acts only on what it judged: it opens the file, or the folder that holds the name, refusing any link on the way, and from then on works on what it opened, whatever the path leads to. macOS refuses the link in the open itself. Linux says where the opened file is only after the open, so there one moved in between is refused too: it looks the same as one reached by a link. If the path leads anywhere else it answers `conflict`. Two things stay open. For a name (`create`, `mkdir`, `rename`, `delete`) the folder is fixed and not what has that name in it, so a file swapped there meanwhile is the one moved or deleted. And on a macOS disk that is not APFS or HFS+ (a USB stick, a network drive) a folder can only be used by its name, straight after that check. A key file of the host (`10-auth.md` § The authority of a turn), or a folder moved with one in it, is `permission_denied` both times. A host below protocol 30 is sent no agent's request (`file_host_too_old`, `03-wire-protocol.md` § Sensitive actions). A person's requests are not resolved.
- `list` is one level, the whole folder in one answer (a folder of 10,000 entries is a few hundred KB). Every entry is shown, hidden ones included, directories first then A→Z. A symlink is listed as what it points at; a dangling one as `other`. The directory is probed out of process first, because a macOS privacy prompt would otherwise block an in-process read indefinitely.
- `read` returns UTF-8 text up to 8 MiB with its `version`, the SHA-256 of the bytes on disk. A directory, a binary file or a larger file is refused with its own code rather than opened mangled or truncated.
- `write` replaces an existing file's whole content and names the `version` it was edited from. If the file on disk no longer matches, nothing is written and the answer is `conflict`. It never creates a file, writes through a symlink to its target, keeps the file's mode, and commits atomically (temp file, fsync, rename), so a reader sees the old file or the new one.
- `create` makes one empty file and `mkdir` one directory; the parent must exist. `rename` moves a file or directory to another absolute path on the same filesystem. Neither overwrites: an occupied destination is `exists`. `delete` removes one file, one symlink or one empty directory; a directory with contents is `not_empty`. Nothing recurses.
- `raw` returns a file's bytes, base64, up to 25 MiB, for previews; the server only serves image and PDF types from it.
- `head` returns the content of a path at git `HEAD`, the baseline the change view compares against, or `hasBaseline: false` when the path is not in a repository or not in `HEAD`.
- `status` returns the absolute paths under a root that differ from `HEAD` (modified, added, untracked), for the tree's "changed since the last commit" marks, capped with `truncated`. A root outside a repository answers `repo: false`.
- `places` answers where a surface can start: Skills (`~/.claude/skills`), Claude settings (`~/.claude`), the host's project folders (`04-chats-and-folders.md` § Folders) most recently used first, at most twenty and never Home or `/` twice, Home and `/`. Pins are the user's, not the host's (`14-design-web.md` § Files).
- `tail` returns the last N bytes of a file from a line boundary, exempt from the size cap; it backs `patch logs --host`, whose `daemon.log` outgrows the editor's limit.

Every committed change through the service (`write`, `create`, `mkdir`, `rename`, `delete`) is announced with `patch.host_file_changed`, so other surfaces' trees and open files re-read. A write carries the new version, so the surface that saved does not read its own content back.

### Open files

An open editor follows the disk whoever writes to it: a shell command, git, another editor, a script. Each surface connection says which files it has an editor on (`patch.host_files.open`, its whole list, on every change and on connect); the server keeps the lists by connection, drops one when its connection closes, and tells the host the files open on it across all of them. The host watches those files and no others, and announces a change with `patch.host_file_changed` and the new version. It forgets the list when its link drops, and the server says it again when the host is back.

- A file is announced once when the host starts watching it, so a change that landed between the surface's read and the watch, or while the host was away, is not missed. A surface that holds the announced version reads nothing.
- The watch compares the file's stat twice a second rather than using filesystem events. It therefore follows a file that is replaced by a rename, reached through a symlink, or in a folder that is removed and made again, and works on a network disk, and a file written continuously is announced at most twice a second.
- A file that cannot be read (deleted, too large, not text) is announced without a version, and the surface's own read says why.

### Searching

Both searches run on `rg` (ripgrep), which Patch ships with the host (the `@vscode/ripgrep` prebuilt for the host's platform). The host resolves it at startup and refuses to start if it cannot run it, so there is no host that searches slowly or not at all.

- Both are SESSIONS: the surface mints `searchId`, the host streams `patch.host_search.result` batches and ends with exactly one `patch.host_search.done`; `patch.host_search.cancel` ends one early and the host sends nothing further for it, `done` included. `root` must be absolute and normal, exist and be a directory (`path_invalid`, `not_found`, `not_a_directory`).
- Content search takes a plain substring, never a regex, case-insensitive unless `caseSensitive` is set. `rg` already honours `.gitignore` and skips binary files. At 500 matches, or after 30 s, it stops with what it has and reports `truncated`.
- Name search takes a fuzzy query and answers the best 100 paths relative to `root`, best first, with `truncated` when more matched. A surface that sets `folders` also gets the best 100 folders (those holding a listed file), ranked the same way, in `folders`. A surface that sets `first` (an absolute folder under `root`) gets the matches under it before every other, even when more than 100 match elsewhere; a `first` that is not inside `root` changes nothing.
- A root is looked at as UNITS, in this order: its own files first only when the root is a git repository; then the most recently used project folder under it (`04-chats-and-folders.md` § Folders) with the repositories nested in it, then the other project folders with theirs, most recently used first; then repositories found elsewhere in the root; then the rest of the root. A unit that holds other units, and is not a repository, comes after them, so a home that is a project never lets its caches fill the limit ahead of a nested project. Each file is listed once, by the first unit that owns it: a unit is listed without the units below it. A project folder that is the root or holds it is not a unit of its own; one outside the root is a unit only when the request sets `outsideProjects`, and then its files are named by absolute path where the root's are relative. Repositories are found by looking for `.git/HEAD` a few folders down from each project folder and from the root (when it is a repository or a project), with rg (`--no-ignore`); that walk does not enter `node_modules` or hidden folders, so a package checkout is never taken for a project, and a linked worktree or submodule (a `.git` file) is listed by the unit around it unless it is itself a project folder. At most 300 units are kept, the least recently used dropped first, and the answer is `truncated`: files an outer ignore file hides may be missing.
- A repository, and the root when it is one, is listed by its own ignore rules alone, even where an outer .gitignore ignores it. A project folder that is not a repository keeps the ignore rules of the repository around it (so `dist` stays out of `packages/foo`), but is listed whatever those rules say of the folder itself.
- Content search covers the same units in the same order. Symlinks are never followed. On macOS the protected folders of the user's home (`Library`, `Pictures`, `Music`, `Movies`, `.Trash`) are left out of a listing that contains them, so reading a home does not raise a permission prompt; a root or project inside one reads it.
- Each unit is listed with `rg --files --hidden` (`.git` excluded), a few at a time but taken in order, so the 200,000-path limit and the 30 s deadline cut the last units and never an earlier one; `truncated` is set when either did, or when units were dropped. A host runs at most four rg processes at once across all searches; a unit still waiting for one starts when another ends. The list is built once per index, and a name search is answered from the units listed so far and answered again, with a fuller `files` (and `folders`), each time more listing changes the answer — never when it does not, so the first answer for a file in a recent project does not wait for the rest of a large home. The list is kept for the surface's name-search session (`indexId`) and used for each following keystroke; it is dropped when the surface closes the index or asks about another root, or when the four-index limit evicts it, and dropping it stops any listing still running. It is never kept across sessions: agents also write through a shell, so a long-lived list would go stale unseen. A host keeps at most four indexes, the oldest dropped first.
- A surface may run a name search and a content search at once, each with its own `searchId`; starting another of the same kind cancels the first.
- A search's frames are per-surface like a terminal's (`forSurfaceId`, stamped by the hub), never fanned out to every surface.

### Agent changes

The host sees every agent `Edit`, `Write` and `NotebookEdit` tool call. When one starts it emits `patch.host_file_activity` `{hostId, path, chatId, state: 'editing', at}` and when it finishes successfully, `state: 'done'`. The server fans it out to all of the account's surfaces, not only those showing the chat, and an open editor treats either state as "the file on disk is changing; re-read".

The host keeps the latest 200 paths an agent edited or tried to edit, one entry per path (newest state wins), for a surface to read on load (`recent`). The list is persisted beside the host's other state with an atomic write (temp file, rename). It is re-derivable, so a read that finds it unreadable logs loudly and starts empty rather than stopping the host.

What is not tracked, by decision: a file an agent changes through Bash or an MCP tool (the host sees the command, not what it did to the disk), and a file changed outside Patch. Neither is listed as an agent's change. An open editor follows both (§ Open files); any other surface sees them the next time it reads the file, and as "changed since the last commit" in a tree.

### Notes to the agent

A user save through the service to a file inside a chat's folder reaches that chat's next turn as a diff note labelled "Document edited" (`04-chats-and-folders.md` § Notes to the agent). It is keyed by path and independent of which surface or tab saved. Several saves to one file before that turn diff from the first baseline to the latest as one change; a file saved back to what it was reports nothing; a binary or over-large diff is named without its text.

## Model catalogue

The set of models a new chat can spawn on is read from each provisioned provider,
not hard-coded. The catalogue is per host: a chat's host is chosen
before its model, and the models offered are that host's. The host owns it because the host runs the providers
with the credentials the server hands it (`10-auth.md`) — no surface holds a model API key (`principles.md`).
On a `patch.models.request` it returns its cached catalogue across its own providers,
re-reading a provider's models endpoint whenever that entry is older than its TTL
(6 h). Entries are `{ id, label, backend }`, newest-first, so a model released
after the last deploy is selectable and a retired one stops being offered. A
chat's chosen model determines which provider runs it.

The Claude entry is read with a subscription or API-key account only; a Bedrock account has no token, so Anthropic is never asked with none, and a host whose only Claude accounts are on Bedrock has no Claude catalogue and says so: its Claude entry is the error that no account can read it, never an empty list or a built-in one. A missing or expired credential, or a non-2xx from a provider, is returned as an error against that provider, and the surface shows that error in the picker (`14-design-web.md` § Model selector) while models from the providers that answered stay selectable. A cached catalogue is served for its TTL even if a later refresh fails.

The server keeps each host's latest good catalogue (`01-server.md` § Responsibilities), so a host that is asleep still has a model menu. It asks a host for its catalogue each time the host reports its accounts (on every link and whenever an account changes, which is when the list changes) and on every read while the host is online. An answer replaces the saved list, except one of errors alone: that one's errors go to the reader beside the saved models and their `fetchedAt`. A host that is offline, or online and not answering, is read from the saved list, which `fetchedAt` dates; the silence is logged. A host with nothing saved that cannot be asked is a `504 daemon_timeout`.

## Self-upgrade

See § Runtime and installation: the host checks for, downloads and applies its
own updates under the service manager, and reports its version and update state
per host.

## Provider-level context

Claude Code's own harness puts its own context into a session as entries of
their own, never inside a turn's prompt: environment (cwd, platform, shell),
model identity, the day's date, an instruction file that changed since last
read, a file the agent had read that changed on disk outside it (labelled "File
changed externally"; an image's bytes are never put in the text), the
skill/agent/deferred-tool listings, a remaining-token-count reminder, and a
handful of internal bookkeeping records. These are the provider's output: the
adapter records each as a `chat.provider_context` entry (`03-wire-protocol.md`)
carrying the provider's own name for its kind (`providerType`), a label and its
text, unaltered.

They recur constantly within one session (a token-count reminder alone can fire
hundreds of times), so a surface shows them per chat rather than per turn: one
collapsed row per `providerType`, holding the latest label and text with a
running count, among the chat's standing banners above the transcript. An entry
the surface already counted is not counted again when it is delivered a second
time. A `providerType` with no dedicated label still renders, under the Title
Case of its raw name, so a kind Claude Code adds is never dropped.

The panel's default expand state is an account-wide preference,
`providerContextVerbosity` (`off` / `summary` / `full` — Settings § Transcript):
`off` hides the panel, `summary` is the collapsed rows above and the default,
`full` opens every row. A per-row click overrides the default locally.

## Cross-refs

- Session spawn contract: `04-chats-and-folders.md`
- Wire messages host sends/receives: `03-wire-protocol.md`
- Job execution: `08-triggers-and-jobs.md`
- Cross-chat tools: `06-threads-manager-speakers.md`
