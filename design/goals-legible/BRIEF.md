# Goals refactor: the agreed design

Approved by Tom on 21 Dec 2026. Screens: `pad.json` in this folder (every goal surface, web and phone). Read the repo `CLAUDE.md` first: public product, no fallbacks, no personal strings, wire changes keep older supported clients working or raise the minimum protocol.

## The model

You start a chat with instructions and a skill and set a goal. The chat runs on its own and comes back when the goal completes or it needs you.

- A goal is an ordered list of goals; each goal is a title with optional checklist items (no prose/checklist switch).
- An open goal that does not need you puts the chat in **Working** (sidebar status grouping and the existing All / Unread / Ready / Working / Waiting on you / Failed filter). PR #2447 (`ready-goal`, open) already keeps such a chat out of Ready: build on it, do not redo it.
- **Snooze is a timer only.** Nothing comes through a snooze, needs-you included. "Snooze until done" and everything that decides when "done" is are deleted.
- **Needs you** is the chat waiting on the user. It is the existing decision-card stack, plus one new card kind: a to-do list whose items the user ticks one by one (each tick reaches the agent as it happens; the agent can withdraw items or decide it has enough). A Pad review is a card with the Pad ref; it is answered in the Pad or with the note. `patch_ask_human` folds into this (one stack, one mechanism).
- A chat that needs you and is not snoozed pushes once, then reminds at a fixed interval the user sets (Settings, default 30 minutes; off allowed) until the user opens or answers it. Never while snoozed.

## The judge

- Each goal has its own **judge chat**: a hidden, read-only Patch chat whose history is the judge's memory (each check, what it looked at, what it decided). It grows only by its own checks, never by copies of the working chat. "Open" on a check opens it.
- **When:** the working chat's turn has ended, nothing is queued for it, and no sub-agents are running. Background commands, watches and wakes do not hold it back. Never when the chat has an open needs-you card. Every such stop after new work gets a check; no other skip rules, no timers. A check that fails is shown in the chat as a failed check and runs again at the next stop.
- **Given:** only the agent's last message. Everything else it fetches with read-only tools: search and read any part of the working chat's record; read files in the chat's folder; ask Patch what is running or armed (agents, watches, wakes) and what is waiting on the user. A per-check limit on how much it reads.
- **How hard it looks** comes from its instructions: the user's global judge instructions (Settings → Prompts, already exists) plus optional per-goal instructions set in the goal editor. No strictness levels.
- **Outcomes, applied by code:** Complete (nothing sent; if another goal follows, the agent gets an automated "goal complete, next goal: …" and the chat shows the Goal complete event), Not complete (the agent gets an automated message saying what is missing, marked as from the goal so it is never mistaken for the user), Waiting (legitimately waiting on something set up outside the chat; nothing sent). Only the current goal's items are visible to it, and an answer naming anything else is refused inside its run so it can correct itself.
- **Deleted:** strictness levels and the account setting, check-ins (and their timer), goal reminders to the agent, the judge questioning the agent, appeals, the stall counter's separate path if the outcomes cover it, the full-chat history file, the judge prompt capture in the agent's context panel.
- Agent-facing text: add nothing that tells working agents about goals or tools beyond what the tools themselves need. The prompt catalogue wording is Tom's: do not rewrite existing entries; delete entries whose feature is deleted; any new text that is unavoidable (e.g. a judge tool's description) is listed in your report for Tom to approve.

## Screens (see the Pad)

Goal row in the chat header (icon, n/m, title; a state chip only for Waiting / Needs you / Check failed / Complete; phone drops the title). Timeline: "Goal n of m" start line; one line per check (Not complete / Waiting / Check failed + the quoted message + Open); Goal complete event card with ticked items; All goals complete card. Goal panel / phone sheet: goals in order, current checklist with the judge's notes, checks list, Edit, Clear. Editor: numbered goals, optional items, per-goal judge instructions, Draft from chat. Settings → Goals: judge instructions, judge model, needs-you reminder interval. Snooze sheet without Until done.

## Judged on

- Handles scale: 10 or 1000x the test data (long chats, many chats).
- Less code overall; if any part grows, say exactly why.
- Clear, well-organised code; large files broken up; no special cases or patches.
- Not reliant on checks, timers or sweeps unless nothing better exists.
- No pointless comments: a comment says what the code cannot, about the state now.
- A failing test means a fact is missing from the design: add the fact, not a special case.
- For each responsibility: who owns it, and how do they learn it?
