# Restart checklist: the parts that need Tom

`pnpm test:realstack` covers everything about restarts and going offline that can be done by killing processes (see `packages/server/test/realstack/`). It cannot sleep a Mac, hold a real phone, or run the real Claude Code. These are the checks left, as one session of about 30 minutes. Run it on the real Mac host with the real server, web and phone, after the automated table is as green as it will get.

Before starting: one idle chat and one chat running a long task (ask it to run `sleep 600` and then summarise), both on the Mac host. Keep web, the phone app and `patch chats list --json` open side by side. At every step write down what each of the four (web, phone, CLI, `patch_peek`) shows. The pass condition for the whole session is that they never disagree.

## 1. Mac sleep (Host offline, held message, coming back)

Covers: Todoist "Host offline everywhere" and "Messages to an offline host are held".

1. Close the lid (or `pmset sleepnow`) on the host Mac. Start a timer.
2. Expect: within a minute both chats read Host offline on web, phone and CLI. The running chat must not stay Running.
3. From the phone, send a message to the idle chat. Expect: it shows waiting (queued for an offline host), not failed, not sent.
4. From the phone, open a chat you have never opened on it, and send there too. Expect the same.
5. Open the lid. Expect: both held messages are delivered once each and answered; statuses return on all four surfaces; each chat has a "host was offline" line in its history.

## 2. A host update (Host restarting)

1. Trigger a host update from Settings, Hosts.
2. Expect: every chat on that host reads Host restarting on web, phone and CLI for the duration, never Host offline and never Failed. The running chat carries on and finishes without Interrupted.

## 3. Real machine death (Interrupted and Continue)

The automated check uses a scripted stand-in for Claude Code. This one uses the real thing, and a real reboot.

1. Start a long real turn in a chat ("count slowly to 500 in a file, one number per second").
2. Reboot the Mac (not a graceful quit of Patch).
3. When it is back: the chat reads Interrupted with a Continue action, and nothing was sent to the model on its own.
4. Press Continue. Expect exactly one visible "Continue" message, the model resumes the same session (it remembers the task), and the original message appears once in the chat.
5. Turn on Settings, Agent behaviour, automatic continue. Repeat 1 and 2. Expect the same thing to happen with no press.

## 4. Real Claude Code, restart mid-turn

1. Start a long real turn. While it runs, restart the host twice (`patch host stop` then `patch host start`, wait for it to reconnect, again).
2. Expect: the turn finishes untouched, no Interrupted, no repeated message. This is the first-turn bug in a brand new chat too: do it once in a chat you have only just created.

## 5. The server as a Mac service

1. Restart the server's launchd agent (`launchctl kickstart -k gui/$(id -u)/<its label>`) during a running turn, and again while sending a message from the phone with a poor connection (airplane mode on for two seconds right after you press send).
2. Expect: the turn carries on, nothing is lost or duplicated, no chat reads Failed, and the phone catches up on its own without being reopened.

## 6. Phone specifics

1. With the phone app killed (swiped away), send a message from the web to a chat whose turn then finishes. Expect a push, which opens that chat.
2. Put the phone in airplane mode for a minute mid-turn, then back. Expect the chat to catch up with every entry once, in order.

Record anything that disagreed between surfaces as a bug with the step number.
