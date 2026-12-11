# Jobs refactor — who owns what

Three UI agents work in parallel after the foundation step. Every file has exactly one owner; nobody edits
a file they do not own. If you need a change in someone else's file, say so in your report and let the
integrator or the owner make it.

The foundation (already in place) gives each agent:

- `routes/jobs/model/*` — pure model, unit-tested. Read-only for the UI agents; a missing fact goes back
  to the foundation owner, not into a local workaround.
- `routes/jobs/useJobRuns.ts` — the one runs source (see below).
- Tab kinds in `layout/tabKinds.tsx`: `jobs` (list), `job` (editor), `jobRuns` (`/jobs/:id/runs?run=`),
  `jobPrompt` (`/jobs/:id/prompt`), `jobSequence` (`/jobs/sequence/:head`). Each of the last three renders a
  placeholder in `routes/jobs/{runs,prompt,sequence}/` that its owner replaces, keeping the exported name
  and props (`RunsTab({ jobId, run })`, `PromptTab({ jobId })`, `SequenceTab({ head })`).
- Settings → Jobs (`routes/settings/JobsPage.tsx`) now holds "Defaults for all jobs"; the list no longer has it.
- Notification `?run=` links already open `jobRuns`.

## Model APIs

| Module | Use |
| --- | --- |
| `model/draft.ts` | `JobDraft`, `draftFromJob`, `newDraft`, `duplicateDraft`, `isDirty`, `NEW_JOB_ID` |
| `model/toBody.ts` | `toBody(draft)` → create body or patch holding only changes against `draft.base` |
| `model/validate.ts` | `validateDraft(draft, jobs)` → `{ [FieldKey]: message }`; `form` is the catch-all |
| `model/schedule.ts` | `shortSchedule(trigger)` for rows and facts, `shortCron`, `triggerFromText(text, tz)` (null → offer AI translate → RRULE) |
| `model/status.ts` | `jobDot(job, latestRun)` → `{ state, tooltip }` |
| `model/sequences.ts` | `buildSequences(jobs)` → `{ sequences, broken, membership }` (O(n)) |
| `model/runs.ts` | `shapeRuns`, `nextLimit`, `RUNS_PAGE` (used through `useJobRuns`) |
| `useJobRuns.ts` | `useJobRuns(jobId)` → `{ view, error, showHeld, setShowHeld, showMore }` |

`useJobRuns` polls: queue every 5 s, history every 30 s, and the history refetches the moment a fire
leaves the in-flight set. The server publishes no job-fire event, so there is nothing to subscribe to.
Any agent that shows runs uses this hook, never its own query.

## LIST agent

Owns:
- `routes/jobs/list/**` (new; replaces `routes/JobsRoute.tsx`, which it deletes)
- `routes/jobs/sequence/**` (replaces the `SequenceTab` placeholder)
- `lib/jobFilter.ts`, `jobSort.ts`, `jobGroups.ts`, `jobUserGroups.ts`, `jobTicks*` and their tests
- the `jobs` kind's `Content` import line in `layout/tabKinds.tsx` (the `jobs` entry only)
- `src/dev-harness.tsx` (any job fixtures the list needs)

Uses: `jobDot`, `shortSchedule`, `buildSequences`, `useJobRuns` (for the running dot), `duplicateDraft` +
`toBody` for Duplicate / Add next step (a new `follows` draft), `toBody` patch for rows' enable toggle and
the sequence save (writes `follows` triggers on step jobs).
A row click opens `{ kind: 'jobRuns', jobId }`; Edit opens `{ kind: 'job', jobId }`.

Tests it owns, to rewrite against the new list or delete if they pin removed UI:
- unit: `JobsRoute.test.tsx`, `JobsRoute.cache.test.tsx`, `JobsRoute.rowActions.test.tsx`,
  `jobsTerminology.test.tsx`, `jobTicks.test.tsx`, `jobFilter/jobGroups/jobSort/jobUserGroups` tests
- e2e: `jobs-action-one-line`, `jobs-list-desktop-polish`, `jobs-one-off`, `jobs-phone-layout`,
  `jobs-row-actions`, `jobs-row-run-now-visible`, `jobs-search`, `jobs-single-title`, `jobs-sort-filter`,
  `job-tick-bar`, `job-alerts-sidebar`
- new: sequence tab unit + e2e

`jobs-phone-layout` "expand button does not overlap the back arrow" (two tests) already fail on the
branch before this work (tabs-rework layout); delete or rewrite them for the tab model.

## RUNS agent

Owns:
- `routes/jobs/runs/**` (replaces the `RunsTab` placeholder)
- deletes `routes/job/RunHistory.tsx` (queue panel, runs panel, linked-run marking) — after the EDITOR
  agent's change has removed the editor's imports of it; merge order is EDITOR, then RUNS
- `lib` helpers used only by the retired runs UI

Uses: `useJobRuns`, `shortSchedule` for the Schedule fact, `openChatBesideJob` behaviour for opening a
run's chat beside the tab, `run` prop (`?run=`) to mark the run.

Tests it owns:
- unit: `JobEditorRoute.runsBeside.test.tsx` (rewrite as the runs tab's test, move out of the editor's name),
  `NotificationBell.jobLinks.test.tsx` (stays; already expects the `/runs` addresses)
- e2e: `job-queue.spec.ts`
- new: runs tab unit + e2e (pagination, held fires, running first, ↑/↓)

## EDITOR agent

Owns:
- `routes/JobEditorRoute.tsx` and `routes/job/*` → `routes/jobs/editor/**` (the old directory ends empty);
  deletes `jobForm.ts` and `recurrenceForm.ts` in favour of `JobDraft`
- `routes/jobs/prompt/**` (replaces the `PromptTab` placeholder; edits the editor tab's draft)
- the `job` entry in `layout/tabKinds.tsx` and `model/types.ts` (drop the `run?` field once the editor no
  longer takes it; `jobRuns` carries it now), `TabButton.tsx`'s `JobTitle`
- `ChatRoute.jobCreate` / `JobBar` only if the draft model forces a change there

Uses: `draftFromJob`/`newDraft`/`isDirty`, `toBody`, `validateDraft` (one field→message map drives every
error), `triggerFromText`, `shortSchedule` for the preview line, `buildSequences().membership` for the
"Step N of …" line on a `follows` job. Does not render runs or a queue: it removes those panels.

Tests it owns:
- unit: `JobEditorRoute.test.tsx`, `JobEditorRoute.timezone.test.tsx`, `ChatRoute.jobCreate.test.tsx`
  (if affected), `jobCommand.test.ts`, `jobDateRangeFilter.test.ts`, `jobDescribe.test.ts`, `jobToken.test.ts`
- e2e: `job-autonomy-advanced` (delete: the per-job override is removed), `job-cron-timezone`,
  `job-date-picker`, `job-editor-back`, `job-editor-layout`, `job-editor-legibility`, `job-editor-unsaved`,
  `job-folder-special-threads`, `job-group-picker`, `job-hide-chat-toggle`, `job-model`,
  `job-notify-on-complete`, `job-page-font-size`, `job-prompt-box`, `job-script-gate`, `job-skill-edit-link`,
  `job-trigger`, `jobs-cron-natural-language`, `jobs-save-stays-open`, `jobs-trigger-timezone`
- `autonomy-newline.spec.ts`: delete the "Job editor override" test; the Settings → Jobs test stays.
- new: prompt tab unit + e2e

## Shared files

| File | Owner | Rule |
| --- | --- | --- |
| `layout/tabKinds.tsx` | foundation (done) | `jobs` entry → LIST, `job` entry → EDITOR. The `jobRuns`, `jobPrompt`, `jobSequence` entries are frozen; component names and props do not change. Entries are separate hunks, so merges are clean. |
| `model/types.ts` | foundation | EDITOR may remove `run?` from `job` only. |
| `src/dev-harness.tsx` | LIST | Needs no change for the new kinds (routes resolve by URL). Others stub with `page.route` inside their own specs. |
| `src/index.css` | nobody adds | New styles go in a stylesheet beside the component (`routes/jobs/<area>/<area>.css`, imported by it). Each agent deletes from `index.css` only the rules for classes it retires, in its own hunks; the integrator resolves any overlap, which can only be two agents deleting the same dead rule. |
| `components/TabButton.tsx` | foundation | Already names all four job kinds; EDITOR only if `job` titles change. |
| `components/NotificationBell.tsx` | foundation (done) | Opens `jobRuns`. |
