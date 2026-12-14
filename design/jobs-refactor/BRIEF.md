# Jobs page refactor — brief

Agreed design: the HTML screens in this folder (open in a browser; `index.html`, `runs.html`,
`runs-beside.html`, `editor.html`, `editor-more.html`, `editor-webhook.html`, `editor-prompt.html`,
`sequence.html`, `editor-step.html`, `list-menu.html`). `now-*.png` are the old screens.
The mockups use `proposal.css` for look only — build with the app's real components and CSS idiom.

## What changes for the user

- **List** (`/jobs`): search, Filter button (one menu holding sort + status/trigger/model filters), New job on the right.
  Groups are real headings. Each row is aligned columns: status dot + name, schedule (short: "Mon 07:00",
  "Every 15 min", "Todoist"), skill or "Script", last run time, enable toggle, ⋯ menu
  (Run now, Edit, Add next step, Duplicate, Archive, Delete). Clicking a row opens the job's **runs tab**.
  A **Sequences** section lists chains built from `follows` triggers: the first job and its numbered steps,
  each with "On success"/"Always". Archived and finished one-offs are links at the bottom.
  "Defaults for all jobs" leaves this page and moves to Settings.
- **State is a dot**, never a word: green ok, red failed, amber running, hollow held. Tooltip names it.
- **Runs tab** (new pane tab kind, one per job): job name, On toggle, Run now, Edit. Facts row
  (Schedule, Next run, Skill, Folder). One Runs card: running fires first, then history; held/rejected
  fires hidden behind a counted "Show N held" button; Show more paginates. Clicking a row opens its chat
  beside the runs (existing `openChatBesideJob` behaviour), ↑/↓ steps runs. Notification links with
  `?run=` still land on and mark the run. Replaces the editor's RecentRunsPanel, JobQueuePanel
  and the list's InlineRuns — one runs view.
- **Editor tab**: the name is the title (editable), Group field beside it.
  - **When**: Schedule | Webhook. Schedule is ONE text box (natural language; local parser → cron;
    if it doesn't parse, the existing AI translate → RRULE) with a one-line preview
    "Mon 07:00 London · next Mon 14 Dec · Time zone". Raw cron/RRULE editable behind a link.
    The structured weekday/nth/month builder is removed. Webhook: Source (GitHub, Stripe, Todoist,
    Home Assistant→bearer, Another job's webhook→`tap`, Other→pick none/bearer/hmac), Filter, Webhook URL + Copy.
    A `follows` job shows "Step N of <first job> · on success" read-only, linking to the sequence.
  - **What**: Chat | Script. Chat: "Chat" select = New chat each run (`spawn`) / Same chat every run
    (`continue`, fixed key) / One chat per <provider item> (`continue` with key) / Existing chat… (`message`).
    Folder (host·folder picker), Model.
  - **Instructions**: Skill select + Open button (existing skill link). Prompt: basic inline markdown
    editor with a small toolbar and an expand button that opens the prompt in its own tab.
  - **More options** (collapsed; chips on the closed header for anything non-default):
    Chat — Permission mode, Account, Goal, Loop interval + Loop prompt, Notify on finish, Hide chat.
    Limits — Start/End date, Active hours, Concurrency limit, Timeout. Gate — Check command.
    The per-job autonomy prompt override is removed from the UI (the account-wide one stays in Settings).
  - Pinned bar: Save, Test run, Delete.
- **Prompt tab**: full-height editor for a job's prompt (Write/Preview, Done). Edits the editor tab's draft.
- **Sequence tab**: steps in order, condition between each, add/remove/reorder steps; saving writes the
  `follows` triggers on the step jobs. No new stored concept.
- Copy: labels, not sentences. No helper prose. Standard terms (Timeout, Concurrency limit).

## Not changing

Server, wire schema, stored job shape. Existing fields not shown in the new UI must survive a save
untouched (e.g. `autonomyPrompt`, `oneOff`, `wakeHost`, `expiresAt`, RRULEs the parser can't show).

## Goals every agent is judged on

- Handles scale: works with 10x–1000x the test data (hundreds of jobs, long run histories).
- Less code overall. If code grows, explain why it has to.
- Clear, well-organised code; large files broken up; no file over ~400 lines.
- No special-casing or patches. A failing test means a fact is missing from the design — fix the design, not the test with a special case.
- No checks, timers or sweeps where an event or derivation would do.
- No pointless comments. Keep only comments that explain a non-obvious why.
- Old tests that pin removed UI are deleted or rewritten, not bent to pass.
- Each responsibility has one owner — say who owns it and how it learns its facts.
