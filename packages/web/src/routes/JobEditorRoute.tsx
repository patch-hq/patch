// The job form: /jobs/new and a saved job. One form, no wizard (spec/14 § Jobs view).
// Sections live in ./job/; this owns the form state, its draft, and save/delete/run.
import { useEffect, useMemo, useRef, useState, type FormEvent, type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Job, JobCreateBody } from '@patch/wire/jobs';
import {
  errorCopy,
  goalEditorIsBlank,
  goalEditorProblems,
  parseRecurrenceFields,
} from '@patch/wire';
import { api } from '../api/rest.js';
import { formatDateTime } from '../lib/formatDateTime.js';
import { promoteTab } from '../lib/open.js';
import { shortcutLabel } from '../lib/shortcuts.js';
import { isSubmitChord } from '../lib/submitChord.js';
import { UNSAVED_BADGE_LABEL, isDirty } from '../lib/unsavedChanges.js';
import { useChatStore } from '../stores/chatStore.js';
import { useJobDraftStore, type JobDraftForm } from '../stores/jobDraftStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { ActionSection } from './job/ActionSection.js';
import { describeApiError } from './job/describeApiError.js';
import {
  AdvancedSection,
  DateRangeSection,
  FilterSection,
  GateSection,
  LimitsSections,
} from './job/FireRulesSections.js';
import { IdentitySection } from './job/IdentitySection.js';
import {
  defaultForm,
  formToBody,
  hasTriggerPayload,
  jobToForm,
  scheduleUnparsed,
  type FormState,
} from './job/jobForm.js';
import { mostRecentPair, timeZoneOptions } from './job/pickers.js';
import { JobQueuePanel, RecentRunsPanel } from './job/RunHistory.js';
import { TriggerSection } from './job/TriggerSection.js';

interface JobEditorProps {
  /** The job's id, or `new`. */
  jobId: string;
  /** A run to scroll into view and mark, from a notification link. */
  run?: string | undefined;
  /** The tab this editor fills: it carries the dirty flag, and a new job is promoted in place. */
  tabId: string;
}

export function JobEditorRoute({ jobId, run, tabId }: JobEditorProps): JSX.Element {
  const isNew = jobId === 'new';
  const pushError = useUiStore((s) => s.pushError);
  const qc = useQueryClient();
  const [form, setForm] = useState<FormState>(() => {
    const draft = isNew ? useJobDraftStore.getState().drafts.new : undefined;
    return draft ? { ...defaultForm(), ...(draft as Partial<FormState>) } : defaultForm();
  });
  // True once the server copy (with any draft over it) is in `form`: the render
  // that first sees `data` still holds the blank form, which would read as clean
  // and wipe the draft.
  const [hydrated, setHydrated] = useState(false);
  const [autonomyOpen, setAutonomyOpen] = useState(false);
  const [showRawRecurrence, setShowRawRecurrence] = useState(false);
  const accountTimezone = usePreferencesStore((s) => s.preferences.timezone);
  const zoneOptions = useMemo(() => timeZoneOptions(), [accountTimezone]);
  // What the form looked like when last loaded from the server or saved: the
  // thing `form` is dirty against. Non-interactive writes move both together.
  const [baseline, setBaseline] = useState<FormState>(defaultForm);
  const chatList = Object.values(useChatStore((s) => s.chats));

  const listCache = qc.getQueryData<{ jobs: Job[] }>(['jobs']);
  const { data, isLoading } = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api.getJob(jobId),
    enabled: !isNew,
    initialData: listCache?.jobs?.find((j) => j.id === jobId) as Job | undefined,
  });

  // Bumped whenever the whole form is replaced by a job from the server: the
  // only moment a code editor on this page should reload what it shows.
  const [loadedRevision, setLoadedRevision] = useState(0);
  useEffect(() => {
    if (!data || isNew) return;
    const loaded = jobToForm(data as Job);
    const draft = useJobDraftStore.getState().drafts[jobId];
    setForm(draft ? { ...loaded, ...(draft as Partial<FormState>) } : loaded);
    setHydrated(true);
    if (loaded.autonomyPromptCustom) setAutonomyOpen(true);
    setBaseline(loaded);
    setLoadedRevision((r) => r + 1);
    if (
      loaded.triggerType === 'recurrence' &&
      parseRecurrenceFields(loaded.recurrenceRule) === null
    ) {
      setShowRawRecurrence(true);
    }
  }, [data, isNew, jobId]);

  // A new job starts on the most recently used (host, folder) pair, seeded
  // together or not at all: a folder from one host next to another's host is how
  // a job ends up dispatched to the wrong host.
  const mruPair = mostRecentPair(chatList);
  useEffect(() => {
    if (!isNew || form.spawnFolder !== '' || form.spawnHostId !== '' || !mruPair) return;
    const seed = (f: FormState): FormState =>
      f.spawnFolder === '' && f.spawnHostId === ''
        ? { ...f, spawnFolder: mruPair.folder, spawnHostId: mruPair.hostId }
        : f;
    setForm(seed);
    setBaseline(seed);
  }, [isNew, mruPair?.folder, mruPair?.hostId, form.spawnFolder, form.spawnHostId]);

  const dirty = isDirty(form, baseline, ['spawnGoals']);
  useEffect(() => useLayoutStore.getState().setDirty(tabId, dirty), [tabId, dirty]);
  useEffect(() => () => useLayoutStore.getState().setDirty(tabId, false), [tabId]);

  // The draft follows the form once the server copy is in. `draftDropped` stops a
  // deleted job's still-mounted editor writing its draft back.
  const draftDropped = useRef(false);
  const draftReady = isNew || hydrated;
  useEffect(() => {
    if (!draftReady || draftDropped.current) return;
    const drafts = useJobDraftStore.getState();
    if (dirty) drafts.set(jobId, form as unknown as JobDraftForm);
    else drafts.clear(jobId);
  }, [form, dirty, jobId, draftReady]);

  const saved = (): void => {
    useJobDraftStore.getState().clear(jobId);
    setBaseline(form);
    void qc.invalidateQueries({ queryKey: ['jobs'] });
  };

  const createMut = useMutation({
    mutationFn: (body: JobCreateBody) => api.createJob(body) as Promise<Job>,
    onSuccess: (job) => {
      saved();
      promoteTab(tabId, { kind: 'job', jobId: job.id });
    },
    onError: (e) => pushError(errorCopy.failed('create'), { detail: describeApiError(e) }),
  });

  const patchMut = useMutation({
    mutationFn: (body: unknown) => api.patchJob(jobId, body),
    onSuccess: () => {
      saved();
      void qc.invalidateQueries({ queryKey: ['job', jobId] });
    },
    onError: (e) => pushError(errorCopy.failed('update'), { detail: describeApiError(e) }),
  });

  const deleteMut = useMutation({
    mutationFn: () => api.deleteJob(jobId),
    onSuccess: () => {
      draftDropped.current = true;
      useJobDraftStore.getState().clear(jobId);
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      useLayoutStore.getState().closeWhere((r) => r.kind === 'job' && r.jobId === jobId);
    },
    onError: (e) => pushError(errorCopy.failed('delete'), { detail: (e as Error).message }),
  });

  // Fires the action once, now. Unsaved edits run as the draft; a clean form runs
  // the saved job. The runs panel refetching is the confirmation.
  const runMut = useMutation({
    mutationFn: (draft?: unknown) => api.runJob(jobId, draft),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['job-runs', jobId] }),
    onError: (e) => pushError(errorCopy.failed('run'), { detail: describeApiError(e) }),
  });

  const saving = createMut.isPending || patchMut.isPending;
  // Only a cron trigger sends `cronExpression`, so a stale unparsed phrase must
  // not block saving a webhook job that never reads it.
  const scheduleBlocksSave = form.triggerType === 'cron' && scheduleUnparsed(form);
  const recurrenceBlocksSave =
    form.triggerType === 'recurrence' && form.recurrenceRule.trim() === '';
  const appendBlocksSave = form.queueMode === 'append' && form.actionType !== 'continue';
  const usesSpawnFields = form.actionType === 'spawn' || form.actionType === 'continue';

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    if (saving) return;
    if (scheduleBlocksSave) {
      pushError(errorCopy.title('scheduleUnreadable'), {
        detail: 'Set the cron directly, or fix the phrase',
      });
      return;
    }
    if (appendBlocksSave) {
      pushError(errorCopy.title('appendNeedsContinue'), {
        detail: 'Append queueing needs the “continue” action.',
      });
      return;
    }
    if (recurrenceBlocksSave) {
      pushError(errorCopy.title('scheduleNeeded'));
      return;
    }
    if (!form.name.trim()) {
      pushError(errorCopy.title('nameNeeded'), { detail: 'Give this job a name' });
      return;
    }
    // A skill, a prompt or both (server-enforced). A script has neither: its command is its payload.
    if (form.actionType !== 'script') {
      const skill = (usesSpawnFields ? form.spawnSkill : form.messageSkill).trim();
      const prompt = (usesSpawnFields ? form.spawnPrompt : form.messagePrompt).trim();
      if (!skill && !prompt) {
        pushError(errorCopy.title('promptNeeded'), { detail: 'Add a Skill or a Prompt' });
        return;
      }
    }
    const goalProblems =
      usesSpawnFields && !goalEditorIsBlank(form.spawnGoals)
        ? goalEditorProblems(form.spawnGoals)
        : [];
    if (goalProblems.length > 0) {
      pushError(errorCopy.failed('set goal'), { detail: goalProblems.join('. ') });
      return;
    }
    if (usesSpawnFields && !!form.spawnLoopEvery.trim() !== !!form.spawnLoopMessage.trim()) {
      pushError(errorCopy.title('loopIncomplete'), {
        detail: 'A loop needs an interval and a loop prompt',
      });
      return;
    }
    if (usesSpawnFields && !form.spawnFolder.trim()) {
      pushError(errorCopy.title('chooseFolder'), { detail: 'For the chat' });
      return;
    }
    // A job fires while nobody is watching, so a host it cannot name would dispatch nowhere.
    if (usesSpawnFields && !form.spawnHostId.trim()) {
      pushError(errorCopy.title('chooseHost'), { detail: 'For the chat' });
      return;
    }
    if (form.gateOn && form.gateCommand.trim().length > 0) {
      if (!form.gateHostId.trim()) {
        pushError(errorCopy.title('chooseHost'), { detail: 'For the gate command' });
        return;
      }
      if (!form.gateFolder.trim()) {
        pushError(errorCopy.title('chooseFolder'), { detail: 'For the gate command' });
        return;
      }
    }
    const body = formToBody(form);
    if (isNew) createMut.mutate(body as JobCreateBody);
    else patchMut.mutate(body);
  }

  if (!isNew && isLoading) return <p>Loading…</p>;

  const job = data as Job | undefined;
  return (
    <main className="job-editor" data-testid="job-editor">
      <header className="route-head">
        <h1 className="display">{isNew ? 'New job' : `Edit · ${form.name || jobId}`}</h1>
        {!isNew && job?.oneOff ? (
          <span
            className="job-lifecycle-chip job-lifecycle-chip-oneoff"
            data-testid="job-editor-oneoff"
            title="Disables after one successful fire"
          >
            One-off
          </span>
        ) : null}
        {!isNew && job?.expiredAt !== undefined ? (
          <span
            className="job-lifecycle-chip job-lifecycle-chip-expired"
            data-testid="job-editor-expired"
            title={`Expired ${formatDateTime(job.expiredAt as number)} — enable to fire once more`}
          >
            Expired
          </span>
        ) : null}
        {/* Unsaved indicator (spec/14 § Jobs view — Unsaved changes), in the
            app's existing small-chip language: the same shape, mono case and
            waiting tint as a question card's header chip, which is already how
            this app says "there is something outstanding here". `role="status"`
            so its appearance is announced, not only drawn. */}
        {dirty ? (
          <span className="unsaved-chip" data-testid="job-editor-unsaved" role="status">
            {UNSAVED_BADGE_LABEL}
          </span>
        ) : null}
      </header>
      <form
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (isSubmitChord(e)) handleSubmit(e);
        }}
      >
        <IdentitySection form={form} setForm={setForm} />
        <TriggerSection
          form={form}
          setForm={setForm}
          jobId={isNew ? undefined : jobId}
          zoneOptions={zoneOptions}
          showRawRecurrence={showRawRecurrence}
          setShowRawRecurrence={setShowRawRecurrence}
        />
        <DateRangeSection form={form} setForm={setForm} />
        {hasTriggerPayload(form) ? <FilterSection form={form} setForm={setForm} /> : null}
        <GateSection form={form} setForm={setForm} loadedRevision={loadedRevision} />
        <LimitsSections form={form} setForm={setForm} zoneOptions={zoneOptions} />
        <ActionSection form={form} setForm={setForm} loadedRevision={loadedRevision} />
        <AdvancedSection
          form={form}
          setForm={setForm}
          open={autonomyOpen}
          onToggle={setAutonomyOpen}
        />
        <div className="form-actions">
          {/* Dead while its own request is in flight, like Run now beside it.
              Both the click and `⌘↵` reach `handleSubmit`, and without this a
              second press before the POST returns creates the job twice — the
              navigate() that ends the first one only happens on success. */}
          <button
            type="submit"
            className="btn btn-lg btn-primary"
            data-testid="job-save"
            disabled={saving || scheduleBlocksSave || recurrenceBlocksSave || appendBlocksSave}
            title={
              scheduleBlocksSave
                ? 'Fix the schedule first — the typed phrase didn’t parse'
                : recurrenceBlocksSave
                  ? 'Set a schedule first — the RRULE is empty'
                  : appendBlocksSave
                    ? 'Append needs the “continue” action'
                    : shortcutLabel('⌘↵')
            }
          >
            {isNew ? 'Create' : 'Save'}
          </button>
          {!isNew ? (
            <button
              type="button"
              className="btn btn-lg"
              data-testid="job-run-now"
              disabled={runMut.isPending}
              onClick={() => runMut.mutate(dirty ? formToBody(form) : undefined)}
            >
              {dirty ? 'Test run' : 'Run saved job'}
            </button>
          ) : null}
          {!isNew ? (
            <button
              type="button"
              className="btn btn-lg btn-danger"
              onClick={() => {
                void useUiStore
                  .getState()
                  .confirm({
                    title: 'Delete job',
                    message: 'Delete this job?',
                    confirmLabel: 'Delete',
                    danger: true,
                  })
                  .then((ok) => {
                    if (ok) deleteMut.mutate();
                  });
              }}
            >
              Delete
            </button>
          ) : null}
        </div>
      </form>
      {!isNew && job && (job.concurrency !== undefined || job.queueing?.mode === 'queue') ? (
        <JobQueuePanel job={job} />
      ) : null}
      {!isNew && job ? <RecentRunsPanel job={job} linkedRun={run} /> : null}
    </main>
  );
}
