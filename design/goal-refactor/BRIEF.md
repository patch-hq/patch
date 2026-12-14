# Goals refactor: brief

Patch repo, worktree `projects/patch-goals`, branch `goals-refactor`, based on `snooze-refactor` (unmerged; it adds `PendingWork.holds`, the server queue-hold fact, and touches `goalRunner.ts` / `goalDraft.ts`). Read the repo `CLAUDE.md`: public product, no fallbacks, no personal strings, wire changes keep older supported clients working or raise the minimum protocol.

Designs: the screens in this folder (open `pad.json` for the list). The "now" screens show today; the rest are agreed.

## What is wrong today

- The judge returns one prose paragraph. It is shown three times: under the goal row in the header, in the Needs-you card (via a declared question), and restated by the agent.
- One goal change is three timeline records: a `[goal: met]` system message, a "Goal set" note, and an automated turn holding the next goal's text. After reload the goal turn loses its `goalTrigger` and shows as "Automated message".
- Goal setting has six entry points with four different screens (header menu + goal row → GoalEditor; sidebar → one-line prompt; `/goal` → no screen; snooze until done → SnoozeGoalDraft; job editor → textarea; mobile long-press → plain text; mobile goal row → GoalDetail).
- The judge runs on every turn settle and polls every 15 s while background work runs. A due check-in (default 2 hours, fixed) judges even with agents running. The host cannot see server-queued messages, so it can judge a chat that has not really stopped.
- "What the user asked for" is every user-role message in the last 20, cut to 8000 chars. Patch's own automated turns (nudges, wakes, job fires) are user-role, so they count as the user; the original brief falls out on long chats.
- The judge starts cold each time, with no memory except a turn counter, so it re-argues the whole history.
- Archiving a chat with an open goal and a running watch stops both silently.

## Agreed model

- A goal is an ordered sequence of goals. Each goal is either prose or a checklist (a short title plus items), switched per goal by the user. Most users write one prose goal.
- For a checklist goal, the user's items are the definition of done. For a prose goal, the judge keeps its own checklist for that goal, built on its first ruling.
- The checklist is the judge's memory. Each ruling marks items done / not done / needs-you, with a short note per item, and starts from the previous marks. A goal is met when all its items are done; the sequence then moves to the next goal. The old separate goal queue (`then` / `goalQueue`) is replaced by the sequence.
- When it judges: only when the chat has stopped. Stopped = no turn running, nothing queued for the chat, no delegates out, no watches or wakes that belong to the goal. Event-driven: triggered by the moment that becomes true, never a poll.
- Watches and wakes: whoever starts one must say whether it belongs to the goal or keeps running after it (a dev server left up for the user, a post-goal follow-up). Required, so it is never forgotten. Only those that belong to the goal hold the judge back.
- Check-ins: off unless the user sets one, per goal set. Never fire while the chat has not stopped.
- What the judge gets: the goal sequence (as written, with checklists and the previous marks), the agent's final message, and tools to investigate: read the chat history file, read the chat's folder, ask the agent a question (sent to the agent as a turn; the judge rules once answered). The agent can still appeal an item. The "everything the user asked for" scope input goes.
- Strictness per goal set, three modes: Trust the agent (rules from the final message only, no tools), Review (may investigate where in doubt), Full verification (must verify every item). The existing account-wide 1/2/3 setting becomes the default for new goals.
- The judge's prompt wording in Settings is the user's; do not rewrite prompts. Only change the verdict tool schema and the code that builds the input.

## Surfaces (web and mobile)

- Header goal row: one line. Pill (Working / Needs you / Waiting / Paused), the goal title, "1 of 2" (which goal of the sequence), elapsed, × to clear. No paragraphs. Opened: the goals in order, each with its checklist (done ✓, needs you in the warning colour), then one quiet line of totals and Edit goal. Finished goals show in the same row component (no separate FinishedGoalBanner).
- Needs-you card: the one place that says what the user must do. One item per line. It sits on the composer; the composer placeholder becomes "Answer, or say what to change"; typing a reply answers it. Buttons Reject and I've done it. Works for `patch_ask_human` too (an agent ask can list items).
- Timeline: one quiet row per ruling ("Goal checked · step 1 needs you", "Goal met — <goal title>"). A goal starting is one row, the same live and after reload.
- One goal editor everywhere. Simple: one prose card, "+ Add goal", then Judge (select with a one-line explanation of the chosen mode), Check in, Remind agent, each on its own row. Advanced: numbered goal cards, each with a Prose / Checklist toggle, the text full width under the number and toggle, checklist rows with "Add item". Entry points: header menu, goal row, sidebar menu, `/goal <text>` (opens the editor prefilled on send; Confirm sets the goal and sends the text as the turn), snooze until done (button "Set goal and snooze"), job editor (inline), mobile long-press and goal row (sheet).
- Archiving a chat whose goal is open warns that it stops the goal and its watches.

## Judged on

- Handles scale: works with 10 or 1000× the test data.
- Less code overall; if any part grows, say exactly why.
- Clear, well-organised code; large files broken up; no pointless comments.
- No special cases or patches. A failing test means a fact is missing from the design; add the fact, not a special case.
- Not reliant on checks, timers or sweeps unless there is truly nothing better.
- For each responsibility: who owns it, and how do they learn it?
