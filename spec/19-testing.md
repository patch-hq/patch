# Testing

Every test belongs to exactly one of five layers. A layer is defined by what is real in it and what is substituted. Choosing a layer is not a matter of taste: the layer follows from what the change is, and for a bug fix it follows from where the bug was observable.

## The layers

| Layer       | Real                                                     | Substituted                     | Owns                                                                                                         |
| ----------- | -------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Unit        | One module                                               | Everything it talks to          | Logic, branches, error paths, edge values                                                                    |
| Contract    | The wire protocol encoder and decoder                    | Both peers                      | That server, host and surfaces at different versions still understand each other                             |
| Integration | Two or more real components across their real seam       | Only the external agent backend | That a feature actually happens end to end                                                                   |
| Browser     | A real browser engine, real CSS, the real component tree | The server                      | What a simulated DOM cannot compute: layout, computed style, element size, overflow, scroll, focus, pointers |
| Surface     | The built artefact on its real platform                  | Nothing                         | Native behaviour: permissions, notifications, background and foreground, tray, hotkey, install, update       |

## Unit

No coverage figure is required. Coverage shows that a line ran, not that anything would notice it breaking, and a target is met fastest by tests that catch nothing.

Test discovery is by pattern, never by a hand-maintained list of files. A list silently drops any test file nobody remembered to add, which makes the suite quietly smaller than it looks.

## Contract

Server, host and surfaces deploy independently, so different versions of them run at the same time. The wire protocol is the only thing holding them together, and it is tested on its own.

For every wire event, in both directions: it encodes, it decodes, an unrecognised field is preserved rather than rejected, and an unrecognised enum value is surfaced rather than discarded.

A decoder that rejects an unrecognised field turns every additive protocol change into an outage for every peer that has not updated yet. A decoder that discards an unrecognised enum value produces a lost message with no error anywhere, which is worse, because nothing reports it.

## Integration

Back end: a real server and a real host, communicating over a real socket, with the host authenticating exactly as it does in production. Only the agent backend is substituted. Every wait is bounded by a timeout, and a turn that produces neither a reply nor an error fails the suite. This is the only layer where a chat that hangs with no response and no error is visible at all.

Front end: the real client render tree, the real stores, the real event dispatch and the real controllers, driven against a scripted server boundary. Assertions are made on rendered output. Asserting on events instead permits a turn that is accepted on the wire and never appears on screen.

Anything about routing between hosts is tested with two hosts attached to one server. One host cannot show a turn delivered to the wrong host.

### Load targets

The load targets in `05-surfaces.md` § Loading are required checks, run in the gate:

- The chat list and the followed chats render from the device copy while the server boundary withholds every answer. Anything that waits on the network fails.
- A chat's last screen renders within one second of opening, against a real server holding a chat of at least 10,000 entries, from a device that holds nothing for it.
- Nothing a device has shown is lost on reconnect. The connection drops mid-turn while entries keep arriving; after reconnecting every entry shown before is still shown and every later one arrives exactly once, in order.
- No chat, list or section renders as empty or finished before the server has answered for it.

These run in the Browser layer, as the `load-targets` Playwright project, but not against the component harness: they start a real server and host (the Integration layer's back-end harness) and serve the real web app against them, because the targets are about what the real client does with what a real server sends. Playwright holds the connection between the page and the server, so a test can withhold every answer, drop the link while entries keep arriving, and bring it back. The project runs alone, after every other browser spec, because the one-second target is a measurement and a measurement taken while other workers hold the CPU measures the CPU; it needs a machine that is not starved. The gate runs it as its own Playwright invocation (`--project=load-targets`) after the rest of the browser layer, once, on the first shard; a project dependency would make the whole suite one group that cannot be split across runners. The other specs are dealt out to the runners file by file (`scripts/lib/browser-share.mjs`), fewer to the first. A change under `packages/server/` or `packages/host/` runs the browser layer, since either can move a target.

The phone has the same targets in its own suite (`apps/mobile/__tests__/loadTargets.integration.test.tsx`): the real Chats tab, chat screen, store, on-device copy and WebSocket client on a fresh launch, against a stand-in server that answers the wire protocol. A launch with every request unanswered and the socket never connecting still shows the list and the followed chat; a 10,000-entry chat the phone holds nothing of shows its last screen within a second of opening; and after the link drops mid-turn the phone resumes from the last entry it showed, with every entry present exactly once.

### Status transitions

The status rules in `12-error-and-offline.md` are required checks:

- Unit: for every status, every allowed transition is accepted and every other one is refused by the server.
- Integration, back end: each fact that moves a status, produced for real. A host killed mid-turn makes the chat host offline, never running and never failed. A server restarted mid-turn leaves nothing failed. A host restarted while a turn's process lives on shows host restarting and then the turn's own status. A message to an offline host is queued and runs when the host returns. A turn whose process dies shows interrupted. A limit pauses the chat until its reset; a sign-out makes it wait for sign-in.
- Integration, front end: the rendered status is the one the server sent, including when the transcript's own events would suggest another.
- Lint: a rule covers every surface's source (web, mobile, desktop, CLI) and fails if one derives a status itself — reading the retired `activity`, holding an optimistic or tool-call status, or treating a pending permission, a declared question or the lifecycle `errored` flag as a status (`patch/surface-status` in `scripts/lint/patch-rules.mjs`).

## Browser

A real browser drives the component dev harness with the real stylesheets loaded and no backend behind it.

A test that could pass with a simulated DOM belongs at the unit layer, where it runs in a fraction of the time.

## Surface

The built artefact on its platform: the app on an Android emulator, the packaged desktop shell, the built CLI binary, the voice device firmware, the deployed stack.

This layer is run explicitly and is not part of the verification gate, because it needs an emulator, a device or a display.

Anything that needs a human present to observe it is recorded as untested. It is never reported as passing on the grounds that it probably works.

A surface test ASSERTS INVARIANTS AND DISCOVERS ITS JOURNEY. It does not hold a table of taps and expected strings. Two reasons, both of which cost a day on 11 September 2026. Every product string in such a table is a UI decision someone is entitled to change, so a correct build fails on a rename — and a smoke that cries wolf is read as crying wolf on the day it is right. And a string check cannot express the failures that actually happen: asked "is `Chats` on screen" while the app was restarting under it (an OTA applying on the next launch, exactly as designed), it answered no, three times, about a build that was fine.

So a surface test reads the navigation the app paints, opens whatever it finds, and asserts what must hold of any version of the app: the app is still in the foreground, its process did not restart under the step, the screen is not blank and not a generic error screen, the destinations are not all the same dead screen, at least one carries real content, the running bundle is the build under test, and the log carries no crash, render loop, unhandled error or ANR. A renamed tab, a reworded empty state or a new destination needs no change to the harness. Where a genuine restart does occur it is named as one and retried from a settled app, because "the app went away" and "the screen is wrong" want opposite fixes.

## Isolation

Every test run is a machine of its own, whichever machine and user start it (`scripts/test-isolation/isolate.mjs`, the globalSetup of every vitest config and the `--import` of every `node --test` run): its own home (on disk, under the checkout's ignored `test-results/`), temp and XDG folders, none of the variables an installed Patch hands the processes it starts, and a service manager that refuses (`systemctl`, `systemd-run`, `launchctl`). A test that needs one puts its own stub first on PATH. A test that needs the user's real login takes it from the environment (`CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_HOME`), never from the home folder. The server installer also refuses to replace a `patch-server` unit that runs a different home.

A test never reads or writes the host's own Patch state. Every test that boots a host supplies its own state directory and its own control socket, and a test whose state resolves inside the host's own directory fails naming that path rather than running.

A test removes what it creates when it finishes, including after a failing assertion, and creates nothing at all on a host where it does not run. A test that drives a real agent is held to this too: the chats that agent creates are the test's to remove. Anything that reaches the host's own store is reported and left in place, because it belongs to the user and deleting it is not the suite's call.

A test that drives a real agent gives that agent no route off its own host. The tools it is told to use are present before the run starts, and a missing one fails the run rather than degrading it, because an agent that cannot find the tool it was told to call reaches for whatever else looks equivalent — and the command line tool on the host's path acts on the host. The shell is withheld from such a session, since instructions in a prompt constrain what an agent intends, not what it can do.

## Writing a test

1. Name the break a user would notice that the test catches. If there is none, do not write it.
2. Test each behaviour once, at the cheapest layer that can catch it breaking.
3. Extend the file that already covers the subject before creating a new one.
4. Do not pin colours, pixel sizes, wording or constants, and do not restate a table or schema from the code.
5. Do not search source or CSS as text. A rule about source is a lint rule.
6. Wait for an event or use a fake clock, never a fixed sleep. Do not start the whole app to test plain logic.
7. Go in through the public entry point, and substitute only what is outside Patch: the network, the clock, the platform, the AI providers. A refactor that changes no behaviour should break no test; if one does, fix or delete that test.
8. Never write a test to raise coverage.

## Which layers a change requires

| Change                                             | Layers                                             |
| -------------------------------------------------- | -------------------------------------------------- |
| Logic, a branch or an error path                   | Unit                                               |
| A new or altered wire event or field               | Contract                                           |
| Behaviour that crosses a process or component seam | Integration                                        |
| Behaviour a user sees rendered                     | Browser, when it depends on layout or real styling |
| Behaviour that depends on the platform             | Surface                                            |
| Loading, paging or the device copy                 | Integration, with the load targets passing         |
| Chat status or its transitions                     | Unit and Integration, with the status checks       |
| A bug fix                                          | A test at the layer where the bug was observable   |

## Regression tests

Every bug fixed gets one test, which replaces any weaker test of the same behaviour. It goes at the layer where the bug was observable, which is frequently not the layer where the code changed. A rendering bug caused by a controller is a rendering bug: a unit test on the controller passes in ignorance of it, because the thing that was broken was the rendered result.

The test must fail before the fix and pass after it, and that failure must be demonstrated by running it against the unfixed code rather than assumed. A regression test that never actually failed is a test of the fix's presence, not of the bug's absence.

## Verification

One command runs every layer that runs unattended: lint, types, unit, contract, integration, browser, and the check for mocks leaking into shipped code.

It is the whole gate; there is no separate pipeline to satisfy. Deploying runs it first and refuses to deploy if it fails.
