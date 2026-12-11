import type { Dispatch, SetStateAction } from 'react';
import type {
  Job,
  JobCreateBody,
  JobTrigger,
  JobAction,
  Queueing,
  WebhookScheme,
} from '@patch/wire/jobs';
import type { GoalEditorState, PermissionMode } from '@patch/wire';
import {
  goalEditorFrom,
  goalEditorInput,
  goalEditorIsBlank,
  parseRecurrenceFields,
  strictnessFromSetting,
} from '@patch/wire';
import {
  parseDateRangeFromFilter,
  buildFilterFromDateRange,
  isoToLocalInputValue,
  localInputValueToIso,
} from '../../lib/jobDateRangeFilter.js';
import { describeCron, parseNaturalSchedule } from '../../lib/naturalCron.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';

export interface FormState {
  name: string;
  /**
   * Free-text organisational label (spec/08 § Groups). Always sent, same as
   * `name` — an empty string clears a job's group, it is never omitted.
   */
  group: string;
  /**
   * The editor's own toggle state for the autonomy prompt (spec/08 §
   * Autonomy prompt) — unticked is "account prompt", ticked is "override". Not a
   * stored field itself, the same relationship `gateOn` has to `gate`: an
   * unticked box persists as an ABSENT `autonomyPrompt` (actually written as
   * `null` — § Autonomy prompt's clear-to-default — since omitting the key
   * would leave a previously-customised job's override untouched), and the
   * text is KEPT in `autonomyPromptText` while unticked so toggling back on
   * does not lose what was typed.
   */
  autonomyPromptCustom: boolean;
  /**
   * The box's own text — empty to start, or the
   * job's stored override once loaded. Submitted only while
   * `autonomyPromptCustom` is ticked; otherwise the job is saved with no
   * override (reads back as the account-wide prompt).
   */
  autonomyPromptText: string;
  enabled: boolean;
  triggerType: JobTrigger['type'];
  /** `follows` trigger: the followed job's id, and whether failures count. */
  followsJobId: string;
  followsAny: boolean;
  /** `tap` trigger: the webhook job whose deliveries this job also receives. */
  tapJobId: string;
  /** Natural-language schedule text the user typed (cron triggers only). */
  scheduleText: string;
  cronExpression: string;
  /**
   * IANA zone the cron expression is evaluated in (spec/14 § Jobs view). A NEW
   * job defaults to this browser's zone — typing "9am" and getting 9am local is
   * the whole point. An EXISTING job whose trigger carries no `timezone` reads
   * back as `'UTC'`, which is exactly how the server evaluates it, so opening
   * an old job and re-saving it cannot move when it fires.
   */
  cronTimezone: string;
  /**
   * Bare RRULE value string (spec/08 § Recurrence — no `RRULE:` label, no
   * `DTSTART`). This is the ONE field that is actually submitted — the same
   * relationship cron's `cronExpression` has to `scheduleText`: the
   * structured builder controls below (frequency/weekdays/nth/months/time)
   * WRITE into this whenever changed, and the raw-RRULE textarea (behind the
   * "edit RRULE directly" toggle) edits it directly. Editing the raw field
   * does not reverse-populate the structured controls — same asymmetry
   * cron's raw-cron field already has with `scheduleText`.
   */
  recurrenceRule: string;
  recurrenceFrequency: 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  /** Weekday codes (SU..SA). Multiple for WEEKLY; exactly one for MONTHLY/YEARLY. */
  recurrenceWeekdays: string[];
  /** `BYSETPOS` for the MONTHLY/YEARLY nth-weekday pattern. */
  recurrenceNth: '1' | '2' | '3' | '4' | '-1';
  /** `BYMONTH` (1-12). Optional restriction for MONTHLY; required for YEARLY. */
  recurrenceMonths: number[];
  /** `BYHOUR`/`BYMINUTE`, as a single `HH:MM` control value. */
  recurrenceTimeHHMM: string;
  /** IANA zone the RRULE is evaluated in — REQUIRED, unlike cron's optional one. */
  recurrenceTimezone: string;
  /** The free-text schedule phrase for the natural-language translate path. */
  recurrenceNlText: string;
  webhookScheme: WebhookScheme;
  webhookSecret: string;
  filter: string;
  /**
   * The trigger type the job was LOADED with (empty for a new job). A cron or
   * recurrence job that already carries a custom filter keeps it on save; only
   * leftover text from a different trigger type picked during this edit is dropped.
   */
  loadedTriggerType: JobTrigger['type'] | '';
  /**
   * The Starts/Stops widget's own state (spec/08 § Filter) — a `datetime-local`
   * value (browser-local wall clock, empty means unset), kept separate from
   * `filter` itself: `filter` holds only the custom-JSONata REMAINDER once the
   * date range is parsed out of it, so the raw textarea never shows the
   * `now >= "..."` clause the widget is already presenting as real dates.
   */
  dateStart: string;
  dateStop: string;
  /**
   * The exact instants the job was loaded with. The date inputs only hold
   * minutes, so saving without touching one must send the original back rather
   * than a copy rounded down to the minute (which cut the last 59 seconds off
   * an end-of-day stop).
   */
  loadedDateStartIso: string | null;
  loadedDateStopIso: string | null;
  actionType: JobAction['type'];
  /**
   * The host the spawned/ensured chat runs on. A job action is dispatched to
   * the host it names (spec/08 § Action), and a folder without a host is
   * ambiguous once there is more than one host.
   */
  spawnHostId: string;
  spawnFolder: string;
  spawnPrompt: string;
  spawnGoals: GoalEditorState;
  spawnLoopEvery: string;
  spawnLoopMessage: string;
  spawnSkill: string;
  /**
   * The model each fire's chat runs on, from `spawnHostId`'s catalogue.
   * Empty string is the `Account default` row (spec/14 § Jobs view): a
   * deliberate choice to store NO model, so every fire takes the account's
   * `defaultModel` rather than a pinned id that will be retired.
   */
  spawnModel: string;
  /** The shared account the job's chat starts on; '' leaves it to the strategy. */
  spawnAccount: string;
  /**
   * `spawn` and `ensure` — create this job's chat into Hidden rather than the
   * active list (spec/04 § Hidden, spec/08 ## Action). Both actions create the chat
   * they place; `message` does not, and has no such flag.
   */
  spawnHidden: boolean;
  /**
   * `spawn` and `ensure` — ring the completion doorbell when a chat this job
   * created settles (spec/08 ## Action). The one boolean on this form that
   * starts ON: ticked is the absent-field state, so it is `false` that gets
   * written and an untouched job stays byte-identical.
   */
  spawnNotifyOnComplete: boolean;
  /**
   * Append the trigger's event JSON after the prompt (spec/08 ## Action). All
   * three chat-delivering actions carry it, and it starts ON like
   * `spawnNotifyOnComplete`: only unticking writes `includePayload: false`.
   */
  includePayload: boolean;
  /** `continue` only — the per-fire dedup key (Mustache template). */
  ensureKey: string;
  /** `continue` only — adopt another job's chat for the same key (spec/08). */
  shareKey: boolean;
  /**
   * `spawn` only — the permission mode each fire's chat runs under. Always a
   * real mode: a job has no "host default" row, because a job that followed
   * the host would change behaviour when someone at that host changed
   * theirs (spec/08 § Action).
   */
  spawnPermissionMode: PermissionMode;
  messageChatId: string;
  messagePrompt: string;
  messageSkill: string;
  /**
   * The job's GATE (spec/08 § Gate) — a command asked before each fire, which
   * decides whether the action runs at all. `gateOn` is the editor's own state
   * rather than a stored field: an unticked gate persists as an ABSENT `gate`,
   * and the command is KEPT in the form while unticked so unticking to compare
   * behaviour does not throw the script away.
   */
  gateOn: boolean;
  gateHostId: string;
  gateFolder: string;
  gateCommand: string;
  /** Empty string means the 60s default. */
  gateTimeoutMs: string;
  /** Max simultaneous fires (spec/08 § Concurrency). Empty string means no limit. */
  concurrency: string;
  /** True when the loaded job had a limit, so emptying the field must save `null` to remove it. */
  loadedConcurrency: boolean;
  /** How fires relate to one another (spec/08 § Queueing). `queue` with no key is the legacy `concurrency` field. */
  queueMode: 'parallel' | 'queue' | 'append';
  /** `queue` only — per-subject key template. Empty means one job-wide queue. */
  queueKey: string;
  /** True when the loaded job stored a `queueing` block, so leaving it must save `null`. */
  loadedQueueing: boolean;
  /** `append` only — minutes. Empty means no such reset. */
  appendIdleMinutes: string;
  appendResetAfterMinutes: string;
  appendResetAfterMessages: string;
  appendFollowActivity: boolean;
  /** Retire the job after its first successful fire (spec/08 § One-off jobs). */
  oneOff: boolean;
  loadedOneOff: boolean;
  /** Cron only — ask the host to wake before each fire (spec/08 § Wake host). */
  wakeHost: boolean;
  loadedWakeHost: boolean;
  /** Minutes a fire may hold its slot before it is stopped. Empty string means the server default. */
  timeoutMinutes: string;
  /** True when the loaded job had a timeout, so emptying the field must save `null` to restore the default. */
  loadedTimeoutMinutes: boolean;
  /** The run window (spec/08 § Run window). `windowOn` is editor state: unticked saves `window: null`. */
  windowOn: boolean;
  windowStart: string;
  windowEnd: string;
  windowTimezone: string;
  /** ISO weekdays (1 = Mon … 7 = Sun); empty means every day. */
  windowDays: number[];
  /**
   * `script` only — the command each fire runs on `spawnHostId`, in
   * `spawnFolder` (spec/08 § Action). A script job has no chat, so it has no
   * skill, prompt, model or permission mode to set.
   */
  scriptCommand: string;
  /** `script` only — kill after this long. Empty string means the 60s default. */
  scriptTimeoutMs: string;
}

export const BASE_FORM: FormState = {
  name: '',
  group: '',
  autonomyPromptCustom: false,
  autonomyPromptText: '',
  enabled: true,
  triggerType: 'cron',
  followsJobId: '',
  followsAny: false,
  tapJobId: '',
  scheduleText: '',
  cronExpression: '0 9 * * *',
  cronTimezone: '',
  recurrenceRule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=9;BYMINUTE=0',
  recurrenceFrequency: 'WEEKLY',
  recurrenceWeekdays: ['SU'],
  recurrenceNth: '1',
  recurrenceMonths: [],
  recurrenceTimeHHMM: '09:00',
  recurrenceTimezone: '',
  recurrenceNlText: '',
  webhookScheme: 'none',
  webhookSecret: '',
  filter: '',
  loadedTriggerType: '',
  dateStart: '',
  dateStop: '',
  loadedDateStartIso: null,
  loadedDateStopIso: null,
  actionType: 'spawn',
  spawnHostId: '',
  // Seeded together with the host, from the most-recently-used (host, folder)
  // pair (see the effect below). Empty until then so the picker shows a
  // "Select a host and folder…" prompt rather than a path with no host.
  spawnFolder: '',
  spawnPrompt: '',
  spawnGoals: goalEditorFrom(null, { id: 'goal', strictness: 'review' }),
  spawnLoopEvery: '',
  spawnLoopMessage: '',
  spawnSkill: '',
  // A new job starts on the account default (spec/14 § Jobs view) — it tracks
  // one setting instead of freezing a model id at the moment the job was
  // written.
  spawnModel: '',
  spawnAccount: '',
  spawnHidden: false,
  // Default ON (spec/08 ## Action) — a job notifies unless its action says not to.
  spawnNotifyOnComplete: true,
  includePayload: true,
  ensureKey: '',
  shareKey: false,
  spawnPermissionMode: 'auto',
  messageChatId: '',
  messagePrompt: '',
  messageSkill: '',
  gateOn: false,
  concurrency: '',
  loadedConcurrency: false,
  timeoutMinutes: '',
  loadedTimeoutMinutes: false,
  queueMode: 'parallel',
  queueKey: '',
  loadedQueueing: false,
  appendIdleMinutes: '',
  appendResetAfterMinutes: '',
  appendResetAfterMessages: '',
  appendFollowActivity: false,
  oneOff: false,
  loadedOneOff: false,
  wakeHost: false,
  loadedWakeHost: false,
  gateHostId: '',
  gateFolder: '',
  gateCommand: '',
  gateTimeoutMs: '',
  windowOn: false,
  windowStart: '07:00',
  windowEnd: '22:00',
  windowTimezone: 'Europe/London',
  windowDays: [],
  scriptCommand: '',
  scriptTimeoutMs: '',
};

/** A new job's form: schedules are read in the account's zone unless the user picks another. */
export function defaultForm(): FormState {
  const { timezone: zone, goalStringency } = usePreferencesStore.getState().preferences;
  return {
    ...BASE_FORM,
    cronTimezone: zone,
    recurrenceTimezone: zone,
    spawnGoals: goalEditorFrom(null, {
      id: 'goal',
      strictness: strictnessFromSetting(goalStringency),
    }),
  };
}

/** The instant a date input stands for: the loaded one, if the input still shows it untouched. */
function dateInstant(inputValue: string, loadedIso: string | null): string | null {
  if (loadedIso !== null && inputValue === isoToLocalInputValue(loadedIso)) return loadedIso;
  return localInputValueToIso(inputValue);
}

export function jobToForm(job: Job): FormState {
  const f: FormState = defaultForm();
  f.name = job.name;
  f.group = job.group ?? '';
  // spec/08 § Autonomy prompt: presence of a stored override is what
  // "customised" means — absent reads back as the untouched default.
  f.autonomyPromptCustom = job.autonomyPrompt !== undefined;
  f.autonomyPromptText = job.autonomyPrompt ?? '';
  f.enabled = job.enabled;
  const { start, stop, remainder } = parseDateRangeFromFilter(job.filter);
  f.filter = remainder ?? '';
  f.loadedTriggerType = job.trigger.type;
  f.dateStart = isoToLocalInputValue(start);
  f.dateStop = isoToLocalInputValue(stop);
  f.loadedDateStartIso = start;
  f.loadedDateStopIso = stop;
  f.triggerType = job.trigger.type;
  if (job.trigger.type === 'follows') {
    f.followsJobId = job.trigger.jobId;
    f.followsAny = job.trigger.on === 'any';
  }
  if (job.trigger.type === 'tap') f.tapJobId = job.trigger.jobId;
  if (job.trigger.type === 'cron') {
    f.cronExpression = job.trigger.expression;
    // No stored zone means the server evaluates it in UTC, so that is what the
    // picker must show and what re-saving must write back. Defaulting to the
    // browser's zone here would silently move an existing job's fire time.
    f.cronTimezone = job.trigger.timezone ?? 'UTC';
    // Prefill the natural-language field with a readable rendering of the cron
    // so an edited job shows e.g. "weekdays at 9am" rather than blank.
    f.scheduleText = describeCron(job.trigger.expression);
  }
  if (job.trigger.type === 'recurrence') {
    f.recurrenceRule = job.trigger.rrule;
    f.recurrenceTimezone = job.trigger.timezone;
    // Best-effort backfill of the structured controls, for editing
    // convenience — using the SAME parser the describer is built on
    // (`parseRecurrenceFields`), so "can this job's rule populate the
    // builder" can never disagree with "can it be phrased in English". A
    // rule outside that narrow shape leaves the structured controls at their
    // defaults; the raw RRULE field (always populated above) stays the
    // source of truth regardless.
    const parsed = parseRecurrenceFields(job.trigger.rrule);
    if (parsed !== null) {
      f.recurrenceFrequency = parsed.freq;
      f.recurrenceWeekdays = parsed.days;
      if (parsed.setPos !== null)
        f.recurrenceNth = String(parsed.setPos) as FormState['recurrenceNth'];
      f.recurrenceMonths = parsed.months ?? [];
      f.recurrenceTimeHHMM = `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`;
    }
  }
  if (job.trigger.type === 'webhook') {
    f.webhookScheme = job.trigger.scheme;
    f.webhookSecret = job.trigger.secret ?? '';
  }
  if (job.gate) {
    f.gateOn = true;
    f.gateHostId = job.gate.hostId;
    f.gateFolder = job.gate.folder;
    f.gateCommand = job.gate.command;
    f.gateTimeoutMs = job.gate.timeoutMs === undefined ? '' : String(job.gate.timeoutMs);
  }
  if (job.concurrency !== undefined) {
    f.concurrency = String(job.concurrency);
    f.loadedConcurrency = true;
    f.queueMode = 'queue';
  }
  if (job.queueing !== undefined) {
    f.loadedQueueing = true;
    f.queueMode = job.queueing.mode;
    if (job.queueing.mode === 'queue') {
      f.concurrency =
        job.queueing.concurrency === undefined ? '' : String(job.queueing.concurrency);
      f.queueKey = job.queueing.key ?? '';
    } else if (job.queueing.mode === 'append') {
      const q = job.queueing;
      f.appendIdleMinutes = q.idleTimeoutMs === undefined ? '' : String(q.idleTimeoutMs / 60_000);
      f.appendResetAfterMinutes =
        q.resetAfterMs === undefined ? '' : String(q.resetAfterMs / 60_000);
      f.appendResetAfterMessages =
        q.resetAfterMessages === undefined ? '' : String(q.resetAfterMessages);
      f.appendFollowActivity = q.followActivity === true;
    }
  }
  if (job.oneOff !== undefined) {
    f.oneOff = job.oneOff;
    f.loadedOneOff = true;
  }
  if (job.wakeHost !== undefined) {
    f.wakeHost = job.wakeHost;
    f.loadedWakeHost = true;
  }
  if (job.timeoutMinutes !== undefined) {
    f.timeoutMinutes = String(job.timeoutMinutes);
    f.loadedTimeoutMinutes = true;
  }
  if (job.window) {
    f.windowOn = true;
    f.windowStart = job.window.start;
    f.windowEnd = job.window.end;
    f.windowTimezone = job.window.timezone;
    f.windowDays = job.window.days ?? [];
  }
  f.actionType = job.action.type;
  if (job.action.type === 'spawn' || job.action.type === 'continue') {
    // spawn + ensure share the folder + skill/prompt fields.
    f.spawnHostId = job.action.hostId;
    f.spawnFolder = job.action.folder;
    f.spawnPrompt = job.action.prompt ?? '';
    f.spawnGoals = goalEditorFrom(job.action.goals ?? null, {
      id: 'goal',
      strictness: f.spawnGoals.strictness,
    });
    f.spawnLoopEvery = job.action.loop?.every ?? '';
    f.spawnLoopMessage = job.action.loop?.message ?? '';
    f.spawnSkill = job.action.skill ?? '';
    // No stored model → the `Account default` row, which is what re-saving must
    // write back (i.e. still no model), not the host's current last-used id.
    f.spawnModel = job.action.model ?? '';
    f.spawnAccount = job.action.preferredAccountId ?? '';
    // Both folder-carrying actions place the chat they create (spec/08 ##
    // Action), so both carry `startHidden`.
    f.spawnHidden = job.action.startHidden === true;
    // Default-ON, so ONLY an explicit `false` unticks it: absent means notify,
    // and a redundant stored `true` means the same thing (spec/08 ## Action).
    f.spawnNotifyOnComplete = job.action.notifyOnComplete !== false;
    f.includePayload = job.action.includePayload !== false;
    if (job.action.type === 'spawn') {
      // No stored mode means the fire runs under `auto` (spec/08 § Action), so
      // that is what the form shows — there is nothing else it could be.
      f.spawnPermissionMode = job.action.permissionMode ?? 'auto';
    } else {
      f.ensureKey = job.action.key ?? '';
      f.shareKey = job.action.shareKey === true;
    }
  } else if (job.action.type === 'script') {
    f.spawnHostId = job.action.hostId;
    f.spawnFolder = job.action.folder;
    f.scriptCommand = job.action.command;
    f.scriptTimeoutMs = job.action.timeoutMs === undefined ? '' : String(job.action.timeoutMs);
  } else {
    f.messageChatId = job.action.chatId;
    f.messagePrompt = job.action.prompt ?? '';
    f.messageSkill = job.action.skill ?? '';
    f.includePayload = job.action.includePayload !== false;
  }
  return f;
}

export function formToBody(form: FormState): Omit<
  JobCreateBody,
  'concurrency' | 'timeoutMinutes' | 'queueing'
> & {
  concurrency?: number | null;
  timeoutMinutes?: number | null;
  queueing?: Queueing | null;
} {
  let trigger: JobTrigger;
  switch (form.triggerType) {
    case 'cron':
      trigger = {
        type: 'cron',
        expression: form.cronExpression,
        // `UTC` is the meaning of an absent zone, so it is written as an
        // omission — that keeps a round-tripped pre-timezone job byte-identical
        // and keeps the body accepted by an older strict `CronTrigger`.
        ...(form.cronTimezone !== 'UTC' ? { timezone: form.cronTimezone } : {}),
      };
      break;
    case 'webhook':
      trigger = {
        type: 'webhook',
        scheme: form.webhookScheme,
        ...(form.webhookSecret ? { secret: form.webhookSecret } : {}),
      };
      break;
    case 'follows':
      trigger = {
        type: 'follows',
        jobId: form.followsJobId.trim(),
        ...(form.followsAny ? { on: 'any' as const } : {}),
      };
      break;
    case 'tap':
      trigger = { type: 'tap', jobId: form.tapJobId.trim() };
      break;
    case 'recurrence':
      trigger = {
        type: 'recurrence',
        rrule: form.recurrenceRule.trim(),
        timezone: form.recurrenceTimezone,
      };
      break;
  }

  const goals = goalEditorIsBlank(form.spawnGoals) ? null : goalEditorInput(form.spawnGoals);
  let action: JobAction;
  if (form.actionType === 'spawn' || form.actionType === 'continue') {
    // spawn (fresh chat each fire) and ensure (one durable chat) share shape.
    action = {
      type: form.actionType,
      hostId: form.spawnHostId,
      folder: form.spawnFolder,
      ...(form.spawnPrompt ? { prompt: form.spawnPrompt } : {}),
      // Creation-time chat goals (spec/08 ## Action); absent while the editor is untouched.
      ...(goals ? { goals } : {}),
      // Creation-time recurring loop prompt (spec/08 ## Action); both halves
      // or neither — validated before this point.
      ...(form.spawnLoopEvery.trim() && form.spawnLoopMessage.trim()
        ? { loop: { every: form.spawnLoopEvery.trim(), message: form.spawnLoopMessage.trim() } }
        : {}),
      ...(form.spawnSkill ? { skill: form.spawnSkill } : {}),
      // `Account default` is the empty string, and it must persist as an ABSENT
      // field: omitting `model` is what makes each fire take the host's
      // last-used one (spec/08 § Action).
      ...(form.spawnModel ? { model: form.spawnModel } : {}),
      // spec/08 § Action — absent leaves the account to the strategy.
      ...(form.spawnAccount ? { preferredAccountId: form.spawnAccount } : {}),
      // Written for `spawn` AND `ensure` — both place the chat they create.
      // Only ever written when SET: both actions are `.strict()`, so a job
      // nobody has ticked the box on must serialise byte-identically to how it
      // did before the field existed (`startHidden: false` is a different payload).
      ...(form.spawnHidden ? { startHidden: true } : {}),
      // The inverse encoding of `startHidden` above, for the same reason:
      // this flag defaults ON, so the ABSENT field is the ticked state and only
      // unticking writes anything. Writing `notifyOnComplete: true` would add a
      // no-op key to every job that never touched the toggle (spec/08 ## Action).
      ...(form.spawnNotifyOnComplete ? {} : { notifyOnComplete: false }),
      // Same inverted encoding: absent is the ticked, default state.
      ...(form.includePayload ? {} : { includePayload: false }),
      ...(form.actionType === 'continue' && form.ensureKey.trim() ? { key: form.ensureKey } : {}),
      // Only meaningful with a key, and written only when ticked (absent = off).
      ...(form.actionType === 'continue' && form.ensureKey.trim() && form.shareKey
        ? { shareKey: true }
        : {}),
      // Spawn-only for the same reason as `startHidden`. `auto` is what an absent
      // field already means (spec/08 § Action), so it persists as absent —
      // that keeps a job written before this field existed byte-identical
      // after an unrelated edit, instead of gaining a no-op key.
      ...(form.actionType === 'spawn' && form.spawnPermissionMode !== 'auto'
        ? { permissionMode: form.spawnPermissionMode }
        : {}),
    };
  } else if (form.actionType === 'script') {
    action = {
      type: 'script',
      hostId: form.spawnHostId,
      folder: form.spawnFolder,
      command: form.scriptCommand,
      // Empty means "the default" and must persist as an ABSENT field, the
      // same rule `model` follows above.
      ...(form.scriptTimeoutMs ? { timeoutMs: Number(form.scriptTimeoutMs) } : {}),
    };
  } else {
    action = {
      type: 'message',
      chatId: form.messageChatId,
      ...(form.messagePrompt ? { prompt: form.messagePrompt } : {}),
      ...(form.messageSkill ? { skill: form.messageSkill } : {}),
      ...(form.includePayload ? {} : { includePayload: false }),
    };
  }

  return {
    name: form.name,
    // Always sent, never omitted — same as `name`. An empty string clears a
    // job's group (spec/08 § Groups); there is no separate "leave alone"
    // state at this layer, since the editor always submits the whole form.
    group: form.group.trim(),
    // `null` when left as default — the explicit "clear back to the
    // account-wide prompt" instruction (spec/08 § Autonomy prompt) —
    // rather than omitted: the same reason `gate` writes `null` rather than
    // leaving the key off, since an omitted key on PATCH leaves a previously
    // customised job's override untouched instead of clearing it.
    autonomyPrompt:
      form.autonomyPromptCustom && form.autonomyPromptText.trim().length > 0
        ? form.autonomyPromptText
        : null,
    enabled: form.enabled,
    trigger,
    // The date range applies to every trigger type; the custom-JSONata
    // remainder does not — cron/recurrence triggers have no payload beyond
    // `{ firedAt }` to filter on, hence the raw Filter group being hidden for
    // them above (spec/08 § Filter), so leftover text from a different trigger
    // type picked earlier in this same edit is not persisted. A cron or
    // recurrence job that was LOADED with a filter (set from the CLI, say) keeps
    // it: the hidden field must not silently wipe what the form never showed.
    filter: buildFilterFromDateRange(
      dateInstant(form.dateStart, form.loadedDateStartIso),
      dateInstant(form.dateStop, form.loadedDateStopIso),
      (form.triggerType !== 'cron' && form.triggerType !== 'recurrence') ||
        form.loadedTriggerType === form.triggerType
        ? form.filter.length > 0
          ? form.filter
          : null
        : null,
    ),
    // An unticked gate, or one with nothing written in it, is written as `null`
    // rather than omitted: a PATCH that omits the field LEAVES the stored gate
    // alone, so unticking the box has to say so explicitly or it would not save
    // (spec/08 § Gate — `JobPatchBody.gate`).
    gate:
      form.gateOn && form.gateCommand.trim().length > 0
        ? {
            hostId: form.gateHostId,
            folder: form.gateFolder,
            command: form.gateCommand,
            // Empty means the default, which must persist as an ABSENT field —
            // the same rule `model` and `timeoutMs` follow above.
            ...(form.gateTimeoutMs ? { timeoutMs: Number(form.gateTimeoutMs) } : {}),
          }
        : null,
    // Unticked is `null`, not omitted: a PATCH that omits the field leaves the
    // stored window alone (spec/08 § Run window).
    // Queueing (spec/08 § Queueing). `concurrency` and `queueing` are two spellings of
    // one limit and a body carrying both is refused, so whichever is not in use is
    // cleared with `null` when the loaded job had it (an omitted key on PATCH leaves
    // the stored value alone). A keyless queue keeps the legacy `concurrency` spelling.
    ...queueingBody(form),
    ...(form.timeoutMinutes.trim() !== ''
      ? { timeoutMinutes: Number(form.timeoutMinutes) }
      : form.loadedTimeoutMinutes
        ? { timeoutMinutes: null }
        : {}),
    window: form.windowOn
      ? {
          start: form.windowStart,
          end: form.windowEnd,
          timezone: form.windowTimezone,
          ...(form.windowDays.length > 0 ? { days: [...form.windowDays].sort() } : {}),
        }
      : null,
    // Written only when ticked, or when the loaded job had it (so unticking saves
    // `false`); an untouched job serialises exactly as before the field was editable.
    ...(form.oneOff || form.loadedOneOff ? { oneOff: form.oneOff } : {}),
    ...(form.triggerType === 'cron' && (form.wakeHost || form.loadedWakeHost)
      ? { wakeHost: form.wakeHost }
      : {}),
    action,
  };
}

function minutesToMs(minutes: string): number | undefined {
  return minutes.trim() === '' ? undefined : Math.round(Number(minutes) * 60_000);
}

function queueingBody(form: FormState): {
  concurrency?: number | null;
  queueing?: Queueing | null;
} {
  const clearConcurrency = form.loadedConcurrency ? { concurrency: null } : {};
  const clearQueueing = form.loadedQueueing ? { queueing: null } : {};
  if (form.queueMode === 'parallel') return { ...clearConcurrency, ...clearQueueing };
  if (form.queueMode === 'queue') {
    const limit = form.concurrency.trim() === '' ? undefined : Number(form.concurrency);
    if (form.queueKey.trim() === '') {
      return { concurrency: limit ?? 1, ...clearQueueing };
    }
    return {
      queueing: {
        mode: 'queue',
        ...(limit !== undefined ? { concurrency: limit } : {}),
        key: form.queueKey,
      },
      ...clearConcurrency,
    };
  }
  const idle = minutesToMs(form.appendIdleMinutes);
  const reset = minutesToMs(form.appendResetAfterMinutes);
  const messages = form.appendResetAfterMessages.trim();
  return {
    queueing: {
      mode: 'append',
      ...(idle !== undefined ? { idleTimeoutMs: idle } : {}),
      ...(reset !== undefined ? { resetAfterMs: reset } : {}),
      ...(messages !== '' ? { resetAfterMessages: Number(messages) } : {}),
      ...(form.appendFollowActivity ? { followActivity: true } : {}),
    },
    ...clearConcurrency,
  };
}

export interface SectionProps {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
}

/** A typed schedule phrase that did not parse leaves `cronExpression` stale, so a cron job must not save it. */
export const scheduleUnparsed = (f: FormState): boolean =>
  f.scheduleText.trim() !== '' && parseNaturalSchedule(f.scheduleText) === null;

/** cron and recurrence fire with nothing but `{ firedAt }`, so there is no payload to include. */
export const hasTriggerPayload = (f: FormState): boolean =>
  f.triggerType !== 'cron' && f.triggerType !== 'recurrence';
