# Jobs refactor — who owns what

Foundation (done, do not edit without telling the foundation owner): `packages/web/src/routes/jobs/model/*`,
`routes/jobs/routes.ts`, `routes/jobs/useJobRuns.ts`, the tab kinds in `stores/layoutStore.ts`, PaneArea wiring,
Settings → Jobs page. Paths below are under `packages/web/src/routes/jobs/`.

Every tab is a shell in PaneArea today. Replace the shell body; do not change its props or its file path.
Each agent deletes the old code it replaces, and the old tests/e2e that pin it.

## LIST agent — owns `list/*` and `sequence/*`

- Replaces `list/JobsListTab.tsx` (currently renders `routes/JobsRoute.tsx`). Delete `JobsRoute.tsx`,
  `__tests__/JobsRoute*.test.tsx`, `lib/jobGroups.ts` users as they fall away, and rewrite
  `e2e/jobs-sort-filter.spec.ts` (sort and filter now live in the Filter menu). Other jobs e2e specs that pin the old list
  (`jobs-list-desktop-polish`, `jobs-phone-layout`, …) are rewritten or deleted.
- Replaces `sequence/JobSequenceTab.tsx` (`{ headId }`, the tab descriptor `{ kind:'page', page:'sequence', headId }`).
  Saving writes `follows` triggers on the step jobs with `api` PATCH; no new stored concept. A sequence is made from a
  job ("Add next step"), so the head always exists: there is no new-sequence tab.
- Model APIs: `model/sequences.buildSequences(jobs)` (sequences, broken chains, membership), `model/status.jobDot`,
  `model/schedule.shortSchedule`, `model/draft.duplicateDraft` (Duplicate → open the editor on a new draft),
  `routes.jobsPath/jobsDescriptor` for every link (row click → `{ tab:'runs', jobId }`; Edit → `{ tab:'editor' }`;
  sequence → `{ tab:'sequence', headId }`). Last-run time and dot come from the list payload's `latestRun`; do not fetch
  per-row runs. `useJobRuns` is for the runs tab; the list must not mount it per row.
- Run now is `api.runJob(id)`; it does not navigate away from the list (the runs tab shows the fire).

## RUNS agent — owns `runs/*`

- Replaces `runs/JobRunsTab.tsx` (`{ jobId }`). Delete the editor's RecentRunsPanel / JobQueuePanel (in
  `routes/JobEditorRoute.tsx`, which the EDITOR agent is also deleting — coordinate by only deleting those two
  components and `__tests__/JobEditorRoute.runsBeside.test.tsx`, rewriting it against the runs tab) and the list's
  InlineRuns (LIST agent deletes that one).
- Model APIs: `useJobRuns(jobId, { limit, showHeld })` → `{ view, error }`; `model/runs`
  (`RunsView.live/history/heldCount/heldWord/hasMore`, `nextLimit`, `RUNS_PAGE`); `routes.runFromSearch(location.search)`
  marks the `?run=` run; `model/status.jobDot` for the header; `model/schedule.shortSchedule` for the Schedule fact.
- Row click opens its chat beside: `lib/openBeside.openChatBesideJob(jobId, chatId)` (anchors on the runs tab; the old
  `openChatBeside(descriptor, chatId)` stays for the old editor until it is deleted, then fold it in). ↑/↓ steps runs.
- Header: On toggle (`api.enableJob/disableJob`), Run now (`api.runJob`), Edit (`jobsPath({tab:'editor', jobId})`).
- There is no server push for fires, so `useJobRuns` polls (runs 30 s, queue 5 s). If you find an event, change the hook only.

## EDITOR agent — owns `editor/*` and `prompt/*`

- Replaces `editor/JobEditorTab.tsx` (`{ jobId }`, `'new'` for an unsaved job; currently renders `routes/JobEditorRoute.tsx`).
  Delete `JobEditorRoute.tsx` (3.6k lines), its tests (`JobEditorRoute*.test.tsx`) and the e2e specs that pin it.
- Replaces `prompt/JobPromptTab.tsx` (`{ jobId }`). It edits the editor tab's draft: put the draft in
  `stores/jobDraftStore.ts` (key `patch.job-drafts.v2`, holds `JobDraft`; v1 is dropped) so both tabs share one copy.
- Model APIs: `model/draft` (`JobDraft`, `draftFromJob`, `newDraft`, `duplicateDraft`, `isDirty(draft, initialForNew?)`),
  `model/toBody.toBody(draft)` → `{ kind:'create'|'patch', ... }` (patch holds only changed fields, so hidden fields like
  `autonomyPrompt`, `oneOff`, `wakeHost`, `expiresAt` survive), `model/validate.validateDraft(draft, jobs)` →
  `Problems` keyed by field (`FieldKey`; `form` = unplaced), `model/sequences.membership` for "Step N of <first> · on success".
  Test run: `api.runJob(id, toBody(draft).body)`.
- `schedule.text` is UI only: '' means untouched. Local parse (`lib/naturalCron`) first, then the existing AI translate.
- `JobDefaults` is already in Settings → Jobs; the per-job autonomy prompt override is not in the new UI.
- Notifications and `JobBar`/tool links open the editor with `{ kind:'page', page:'job', jobId }`; keep that.
