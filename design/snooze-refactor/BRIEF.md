# Snooze refactor — brief

Patch repo. Read `CLAUDE.md` at the repo root (and `projects/patch/CLAUDE.md` rules: public product, no fallbacks, no personal strings, wire changes keep older clients working).

## Why

An "until complete" snooze came back early while the chat's work was still going (chat 01M9G7ZS…, 10 Dec). Cause: the server owns the message queue and already reports a chat as running while it owes it a queued message, but the host decides when the snooze ends and cannot see that queue. Agent B's result was sent back to the server queue while the parent was mid-turn; when the parent's turn ended the host saw no turn, no running agent and no goal for ~150 ms and ended the snooze. The next turn (B's result) started 180 ms later.

Around that sit deeper problems:
- Six overlapping "is this chat still busy" predicates in `packages/host/src/chat/pendingWork.ts` (hasRunningTurnOrDelegates, awaitingOutside, turnPending, hasWorkToComplete, hasScheduledWork, isStranded) used by different parts of snooze, disagreeing on watches, wakes and goals.
- Two until-complete models layered: work-held, and goal-held with a 2-minute stranded timer, a 24-hour limit and an hourly recheck.
- Ending a snooze scattered over ~8 files (turnPump, control.ts urgent notify, lifecycle declareStatus/resolveAsk/clearAnsweredQuestion, goalRunner deadlock, failure.ts failover, permissions, preflight), each calling a different method (set(null), wake, wakeIfComplete, wakeIfUntilComplete, watchForStranded, resume, resumeAfterAnswer, restoreTarget).
- In-memory only state (`waitingAtStart`, `lastActivity`) lost on restart.
- A timed snooze that lapses with an open goal silently turns into until-complete.
- Goal drafting (an SDK call) lives inside `ChatSnooze.set`.
- Web and mobile each keep their own preset resolution, apply/undo logic and goal-draft dialog.

## Rules Tom has decided (these are the product rules now)

1. **Kinds.** A timed snooze ends at its time, always — no conversion to until-done when a goal is open. "Until done" ends when the chat's turns, goals and agents are all complete. A project ("whole set") until-done snooze returns the set together once no chat in it has work left.
2. **What holds "until done":** a turn running, about to start, owed (restart/credit), retrying; a message the server holds queued for the chat (waiting or in flight); a goal (being worked or being judged); a `patch_agent`/delegate agent the chat started that is still running; a one-shot self-wake. A goal-held snooze stays snoozed until the goal is met or declared impossible — **no 24-hour limit, no hourly recheck, no 2-minute stranded timer**. Goals already have their own handling for impossible/deadlock; use it. Recurring loops and background tasks do not hold it. A `patch_watch` alone does not hold it (decide and state clearly whether a watch counts only through a goal; keep whatever is simplest and consistent).
3. **Needs you.** If ANY snoozed chat (timed or until-done) needs the user — a permission prompt, an `AskUserQuestion`, a declared `patch_ask_human` question, an error the retry ladder has given up on — it **pops up and notifies**, like Hidden does: it shows in the active list (with a quiet "snoozed until done"/"snoozed until <time>" line) and its notification is delivered normally. It does NOT end the snooze. When the request is answered/cleared it drops back into its snooze automatically. There is no "close the record and restore it" step any more, no `restoreTarget`/`resume`/`resumeAfterAnswer`, and no "Send answer and snooze" button on the question card.
4. **Other endings:** the user unsnoozes; an agent's `patch_send_to` into a snoozed chat without a goal (keep); an urgent `patch_notify` (keep). A declared `report` from the agent still ends an until-done snooze (it has something to show) — confirm this reads sensibly in the new model, otherwise raise it.
5. **Silence.** Apart from rule 3, a snoozed chat stays silent (completion etc.). The agent's own `patch_notify` and `patch_ask_human` are still delivered (current behaviour).
6. **Back state.** Outcomes left: finished / errored / still running / none ("waiting" no longer arises — that case pops up instead). The project "back · snoozed 12h" pill is removed; each row's one line says what happened. The web's left-edge inset on returned rows is removed (Tom's rule: no coloured left-edge bars). The transcript divider stays.

## Design (approved in the Pad `design/snooze-refactor/`)

- **Sheet = one list, choosing a row snoozes immediately** (no confirm button; the toast's Undo covers mistakes). Rows: `Until done` with right-hand text `turns, goals and agents complete`; separator; `30 minutes`, `1 hour`, `This evening`, `Tomorrow morning`, `Next week` each with its resolved time on the right (labels no longer repeat the time; evening/morning hours still come from settings); `Pick a time…`. Footer line: `Snoozed chats run in the background`. Cog at top right as today. No slider, no "Run in background" panel, no other explainer. See `sheet-list.html`, `phone-sheet-list.html`.
- **Pick a time…** opens a step in the same sheet (back link "‹ Snooze", title "Pick a time") with the existing nice web date/time picker (`snooze-sheet-custom-input` with its time face) and one button `Snooze until <wake>`. Phone keeps its current typed entry in the same step layout. See `custom.html`.
- **Until done on a chat that needs a goal** opens a step in the same sheet: back link, title `Set goal to snooze`, subtitle chat name, the drafted goal in an editable box (a quiet "writing a goal…" state while drafting), one button `Snooze`. No Remind/Check-in, no "Set goal" without snoozing. See `goal.html`, `phone-goal.html`.
- **Project sheet** is the same list with subtitle `<project> · N chats`.
- **Snoozed chat that needs you:** usual needs-you dot; second line muted with a clock: `snoozed until done` (or `snoozed until <wake>`); chat banner `Snoozed until done` + Unsnooze. See `needs.html`, `phone-needs*.html`.
- **Whole project snoozed:** the project keeps a plain row (same style as chat rows) `⏱ 2 snoozed   back Thu 11:00`, opening the Snoozed section. See `project.html`, `phone-project.html`.
- **Back:** rows keep the one line, no pill, no edge inset. See `back.html`.

## What you are judged on

- Handles scale: works with 10 or 1000× the test data.
- Less code. If code grows, say clearly why it must.
- Clear, well organised code; large files broken up (at minimum, relevant pieces factored out).
- No special casing or patches. A failing test means a fact is missing from the design — add the fact, not a special case.
- Not reliant on checks, timers or sweeps unless there is nothing better (a wall-clock backstop for a sleeping machine may be one of those; justify it).
- No pointless comments.
- For every responsibility: who owns it, and how do they learn it?
- Tests: unit, integration, Playwright (web), and the existing suites stay green (`pnpm verify` is the gate).
