// JobEditorRoute — /jobs/new and /jobs/:id form.
//
// One-form view per spec/14 ## Jobs view. Trigger picker (cron/recurrence/
// webhook/todoist) + JSONata filter textarea + two-axis action picker.

import { formatDateTime } from '../lib/formatDateTime.js';
import { DateTimeField } from '../components/DateTimeField.js';
import { PromptEditor } from '../components/PromptEditor.js';
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import type {
  Job,
  JobAction,
  JobCreateBody,
  JobTrigger,
  Queueing,
  WebhookScheme,
} from '@patch/wire/jobs';
import { scriptVerdictLine } from '@patch/wire/jobs';
import type { PermissionMode } from '@patch/wire';
import {
  isJunkFolder,
  isReservedSpecialThread,
  permissionModesFor,
  lockableAccounts,
  errorCopy,
} from '@patch/wire';
import { describeRecurrence, parseRecurrenceFields } from '@patch/wire';
import { api, ApiError } from '../api/rest.js';
import { Toggle } from '../components/Toggle.js';
import { PERMISSION_MODES } from '../lib/approvalModes.js';
import { permissionModeLabel } from '../lib/permissionModeLabel.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore, defaultHostId } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { jobChatId } from '../lib/jobDescribe.js';
import { openChatBeside, openChatInNewTab } from '../lib/openBeside.js';
import {
  parseDateRangeFromFilter,
  buildFilterFromDateRange,
  isoToLocalInputValue,
  localInputValueToIso,
} from '../lib/jobDateRangeFilter.js';
import { loadModels, useModelCatalog } from '../lib/models.js';
import { parseNaturalSchedule, describeCron } from '../lib/naturalCron.js';
import { MONACO_THEME } from '../lib/monacoTheme.js';
import { shortcutLabel } from '../lib/shortcuts.js';
import { isSubmitChord } from '../lib/submitChord.js';
import { UNSAVED_BADGE_LABEL, isDirty } from '../lib/unsavedChanges.js';
import { useJobDraftStore, type JobDraftForm } from '../stores/jobDraftStore.js';
import { useGoBack } from '../lib/useGoBack.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { NavHistoryControls } from '../components/NavHistoryControls.js';
import { isPlainEnter } from '../lib/submitChord.js';

/**
 * Monaco, behind the same self-hosted bootstrap the editor rail uses — the
 * bundled module is handed to `@monaco-editor/loader` before
 * `@monaco-editor/react` can reach for the CSP-blocked CDN, and it is lazy so a
 * job form that is mostly text inputs does not drag the editor into the entry
 * chunk.
 */
const ScriptMonaco = lazy(async () => {
  await import('../lib/monaco-loader.js');
  const m = await import('@monaco-editor/react');
  return { default: m.Editor };
});

/** Collapsed and expanded heights for the command editor, in px. */
const SCRIPT_EDITOR_HEIGHT = 200;
const SCRIPT_EDITOR_HEIGHT_EXPANDED = 640;

/**
 * The `script` action's command, as a code editor.
 *
 * `command` is not a one-liner: it is handed to `bash -lc` whole, so the RIGHT
 * place for a gate's logic is here, in the job, where the app that runs it can
 * show it (see `ScriptAction`). A gate kept in a file on the host instead is
 * invisible from every surface — which is how the user ended up unable to see when
 * photo-triage and foreman decide to spend money, or to change the hours they
 * keep, without going and reading bash over ssh.
 *
 * Which makes a 4-row `<textarea>` the wrong control, so this is Monaco with
 * shell highlighting, and `Edit` grows it to something you can actually work a
 * script in. Collapsed is still a real editor, not a preview — the button
 * changes the room, never the writability.
 */
function ScriptCommandEditor({
  value,
  onChange,
  name,
  heading = 'Command · run by `bash -lc` in the folder above',
  hint,
  reloadKey = 0,
}: {
  value: string;
  onChange: (next: string) => void;
  /**
   * Which command this is — `script` for the action's, `gate` for the gate's. One
   * job can carry BOTH, so each needs its own ids AND its own Monaco model path:
   * two editors left on the default path share one model, and typing in either
   * would write to both.
   */
  name: 'script' | 'gate';
  heading?: string;
  /** What this particular command is for. A gate's contract is not an action's. */
  hint?: JSX.Element;
  /**
   * Bump to reload the buffer from `value`. Monaco owns the TEXT once mounted —
   * the form owns only what gets SAVED — so this is the one thing that replaces
   * what is on screen, and the parent bumps it exactly when a DIFFERENT document
   * arrives (the job loaded from the API).
   *
   * It is an explicit key rather than "did `value` change?" because that question
   * cannot be answered here without losing keystrokes. The form's value arrives
   * back a render or two after the keystroke that caused it, so an effect
   * watching it sees a string that is already stale and re-applies it to a live
   * model, swallowing everything typed since. Comparing against the last value
   * emitted narrows the window but does not close it — the effect still runs for
   * intermediate renders. Typing `TYPED_OK=1` gave `TY_OK=1` before, and
   * `TYPED_O` after. Only the parent knows which changes are a new document.
   */
  reloadKey?: number;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="job-script-editor" data-testid={`job-${name}-editor`}>
      <div className="job-script-editor-head">
        <span>{heading}</span>
        <button
          type="button"
          className="job-script-expand"
          data-testid={`job-${name}-expand`}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Collapse' : 'Edit'}
        </button>
      </div>
      <div
        className="job-script-editor-body"
        style={{ height: expanded ? SCRIPT_EDITOR_HEIGHT_EXPANDED : SCRIPT_EDITOR_HEIGHT }}
      >
        <Suspense fallback={<div className="editor-loading">Loading editor…</div>}>
          <ScriptMonaco
            key={reloadKey}
            defaultValue={value}
            path={`job-${name}-command`}
            language="shell"
            theme={MONACO_THEME}
            options={{
              minimap: { enabled: false },
              // Monaco measures its container once at mount; without this the
              // editor keeps that height through the Edit toggle and ends up
              // drawn at 200px inside a 640px box.
              automaticLayout: true,
              scrollBeyondLastLine: false,
              lineNumbers: 'on',
              tabSize: 2,
              wordWrap: 'on',
            }}
            // Monaco reports edits from outside React, so a plain state update
            // is queued at default priority — and a click on Save (or any
            // field) can then be handled against the render before it, saving
            // the command short of its last keystrokes. Commit each edit now.
            onChange={(next) => flushSync(() => onChange(next ?? ''))}
            loading={<div className="editor-loading">Loading editor…</div>}
          />
        </Suspense>
      </div>
      {/* What this command is expected to do, stated where it gets written. */}
      <p className="job-script-hint">
        {hint ?? (
          <>
            Print what you did on every fire, last line — it becomes the run’s headline. Announce a
            chat you start with <code>patch:chat &lt;chatId&gt;</code> so the run links to it. Exit
            non-zero only for a fault.
          </>
        )}
      </p>
    </div>
  );
}

// Pull the server's real reason out of a 400 body so a generic
// "invalid body" never hides which field failed (e.g. the action's
// skill|prompt rule). Falls back to the error message.
function describeApiError(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as {
      error?: string;
      message?: string;
      issues?: Array<{ message?: string }>;
    } | null;
    const issue = body?.issues?.find((i) => i.message)?.message;
    if (issue) return body?.error ? `${body.error}: ${issue}` : issue;
    // `{ error, message }` — the server's own human-readable reason (e.g.
    // POST /api/jobs/recurrence/translate's `translation_failed`), preferred
    // over the bare host code so the toast says WHY, not just a slug.
    if (body?.message) return body.message;
    if (body?.error) return body.error;
  }
  return (e as Error).message;
}

/** Sentinel folder for the per-host "Custom path…" option. */
const CUSTOM_FOLDER = '__custom__';

/** Sentinel folder for the per-host "Browse…" option. */
const BROWSE_FOLDER = '__browse__';

/** Sentinel group value for the Group picker's "New group…" option. */
const NEW_GROUP = '__new_group__';

/**
 * The Group picker's options (spec/14 § Jobs view): every distinct group
 * already in use across the user's jobs, alphabetical.
 */
export function buildGroupOptions(jobs: readonly { group?: string }[]): string[] {
  const distinct = new Set(jobs.map((j) => j.group).filter((g): g is string => !!g));
  return [...distinct].sort((a, b) => a.localeCompare(b));
}

/** One host's folders in the picker. */
interface FolderGroup {
  hostId: string;
  /** What the user reads: the host's name, disambiguated by its id. */
  label: string;
  folders: string[];
}

/**
 * Encode a (host, folder) choice into one `<option value>`. The pair is the
 * unit the action stores (spec/08 § Action), so the option has to carry both —
 * a bare path cannot say which host it is on.
 */
export function folderChoiceValue(hostId: string, folder: string): string {
  return JSON.stringify([hostId, folder]);
}

export function parseFolderChoice(value: string): { hostId: string; folder: string } | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [hostId, folder] = parsed as [unknown, unknown];
    if (typeof hostId !== 'string' || typeof folder !== 'string') return null;
    if (hostId === '' || folder === '') return null;
    return { hostId, folder };
  } catch {
    // The only non-encoded option is the disabled "Select…" placeholder.
    return null;
  }
}

/**
 * The picker's host-grouped options: per host, that host's own published
 * folder registry (its configured roots first, then folders it has recently
 * been used in), then folders seen in existing chats ON THAT HOST
 * (spec/14 § Jobs view). Nothing is merged across hosts — the same
 * path on two hosts is two different directories.
 *
 * Everything except a host's configured ROOTS goes through the recent-folder
 * selection rule (spec/04 § Folders): reserved special threads by chatId where
 * a chat is in hand, then `isJunkFolder` on the path. Without it the editor
 * offered patch's own `threads/{manager,speakers}` working dirs as
 * projects to aim a job at. Roots are user designations and are never filtered,
 * so a root deliberately placed in scratch still shows.
 *
 * A host whose every folder is filtered out KEEPS its (now empty) group — the
 * group's `Custom path…` option is the only way to aim a job at a host patch
 * has no project history on.
 */
export function buildFolderGroups(input: {
  registry: Array<{ hostId: string; roots: string[]; recent: string[] }>;
  chats: Array<{ chatId: string; folder: string; hostId: string }>;
  hostNames: Record<string, string>;
  includeHostId?: string;
}): FolderGroup[] {
  const byHost = new Map<string, string[]>();
  const add = (hostId: string, folder?: string): void => {
    if (!hostId) return;
    const list = byHost.get(hostId) ?? [];
    if (folder && !list.includes(folder)) list.push(folder);
    byHost.set(hostId, list);
  };
  for (const host of input.registry) {
    add(host.hostId);
    for (const f of host.roots) add(host.hostId, f);
    for (const f of host.recent) if (!isJunkFolder(f)) add(host.hostId, f);
  }
  for (const c of input.chats) {
    // The host is registered either way — a host you only ever ran a
    // special thread on is still a host you can aim a job at, via its
    // Custom path… option. Only the FOLDER is withheld.
    const offerable = !isReservedSpecialThread(c.chatId) && !isJunkFolder(c.folder);
    add(c.hostId, offerable ? c.folder : undefined);
  }
  if (input.includeHostId) add(input.includeHostId);
  return Array.from(byHost.entries()).map(([hostId, folders]) => {
    const name = input.hostNames[hostId];
    return {
      hostId,
      label: name && name !== hostId ? `${name} (${hostId})` : hostId,
      folders,
    };
  });
}

/**
 * The most-recently-used (host, folder) pair across existing chats — the seed
 * a new job starts from (spec/14 § Jobs view). Returned as a PAIR because
 * either half alone is meaningless.
 *
 * Drawn from the same filtered set the picker offers (spec/04 § Folders), so
 * the editor can never preselect a folder it would refuse to list. This is the
 * half that actually mattered: a special thread is usually the most recently
 * updated chat on the account — it is where automation lands — so an unfiltered
 * MRU silently SAVED `threads/manager` onto every new job.
 *
 * NO FALLBACK: with nothing but thread/junk folders to learn from there is no
 * pair, and null leaves the picker on "Select a host and folder…" with save
 * refusing (spec/08 § Action). An empty field the user must fill beats a
 * plausible-looking wrong one.
 */
export function mostRecentPair(
  chats: Array<{ chatId: string; folder: string; hostId: string; lastUpdated: number }>,
): { folder: string; hostId: string } | null {
  let best: { folder: string; hostId: string; at: number } | null = null;
  for (const c of chats) {
    if (!c.folder || !c.hostId) continue;
    if (isReservedSpecialThread(c.chatId) || isJunkFolder(c.folder)) continue;
    if (!best || c.lastUpdated > best.at) {
      best = { folder: c.folder, hostId: c.hostId, at: c.lastUpdated };
    }
  }
  return best ? { folder: best.folder, hostId: best.hostId } : null;
}

/**
 * Where the Edit link beside the Skill dropdown should point, or why there is
 * no link to offer (spec/14 § Jobs view).
 *
 * The file browser is rooted at a CHAT's folder — `patch.files.request` is
 * keyed on chatId and the host rejects anything escaping that chat's root.
 * So a skill is reachable only through a chat sitting on the same (host,
 * folder) as the action, and only when the skill's file lives under it. Both
 * conditions genuinely fail sometimes: a job that has never run has no chat,
 * and a host-wide skill in `~/.claude/skills` is outside every project
 * folder. NO FALLBACK — a path is never guessed and a link that would 404 is
 * never rendered; the caller shows `reason` instead.
 */
export type SkillLinkTarget =
  | { chatId: string; path: string; name: string }
  | { reason: string }
  | null;

export function resolveSkillLink(input: {
  /** The selected skill's name — empty when none is chosen. */
  skill: string;
  /** Absolute host-side file per skill name, as reported by GET /api/skills. */
  paths: Record<string, string> | undefined;
  /** The action's host + folder. */
  hostId: string;
  folder: string;
  /** Every chat the client knows about. */
  chats: Array<{ chatId: string; folder: string; hostId: string }>;
}): SkillLinkTarget {
  // No skill chosen — there is nothing to link to and nothing to explain.
  if (input.skill === '') return null;
  // An older host answers without paths at all (the field is optional
  // precisely so it can) — say so rather than construct a path from the name.
  // That is a DIFFERENT case from `paths` being present but missing just this
  // skill's key, which is the normal result for a host-level skill (e.g.
  // chrome-cdp lives only in `~/.claude/skills` on the host with Chrome) asked
  // about from a folder/host that genuinely doesn't have it — conflating the
  // two made a real "not on this host" read as "this host can't tell me".
  if (input.paths === undefined) return { reason: 'host does not report skill files' };
  const file = input.paths[input.skill];
  if (file === undefined) return { reason: 'skill not found on this host' };
  const chat = input.chats.find((c) => c.hostId === input.hostId && c.folder === input.folder);
  if (!chat) return { reason: 'no chat in this folder to open it through' };
  // The separator is part of the test: `/project-other/x` starts with
  // `/project` as a string but is a different directory.
  const root = `${chat.folder}/`;
  if (!file.startsWith(root)) return { reason: 'skill lives outside this folder' };
  const path = file.slice(root.length);
  return { chatId: chat.chatId, path, name: path.slice(path.lastIndexOf('/') + 1) };
}

/**
 * Every zone this runtime knows, with `UTC` pinned first (it is the meaning of
 * a trigger with no `timezone`, so it must always be selectable). Read once at
 * module load — the list cannot change while the page is open.
 */
export function timeZoneOptions(): string[] {
  const supported =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const rest = supported.filter((z) => z !== 'UTC');
  // A zone the list somehow lacks (an older ICU, or the browser's own zone
  // reported under an alias) still has to be selectable, or opening an
  // existing job would silently rewrite its zone on save.
  // The account's zone is always selectable, so opening a job cannot rewrite it.
  const here = usePreferencesStore.getState().preferences.timezone;
  if (here !== '' && here !== 'UTC' && !rest.includes(here)) rest.push(here);
  return ['UTC', ...rest.sort()];
}

/** Weekday codes in display order, per spec/08 § Recurrence's RRULE fields. */
const RECURRENCE_WEEKDAYS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'MO', label: 'Mon' },
  { code: 'TU', label: 'Tue' },
  { code: 'WE', label: 'Wed' },
  { code: 'TH', label: 'Thu' },
  { code: 'FR', label: 'Fri' },
  { code: 'SA', label: 'Sat' },
  { code: 'SU', label: 'Sun' },
];

const RECURRENCE_NTH_OPTIONS: ReadonlyArray<{ value: FormState['recurrenceNth']; label: string }> =
  [
    { value: '1', label: '1st' },
    { value: '2', label: '2nd' },
    { value: '3', label: '3rd' },
    { value: '4', label: '4th' },
    { value: '-1', label: 'Last' },
  ];

const RECURRENCE_MONTHS: ReadonlyArray<{ n: number; label: string }> = [
  { n: 1, label: 'Jan' },
  { n: 2, label: 'Feb' },
  { n: 3, label: 'Mar' },
  { n: 4, label: 'Apr' },
  { n: 5, label: 'May' },
  { n: 6, label: 'Jun' },
  { n: 7, label: 'Jul' },
  { n: 8, label: 'Aug' },
  { n: 9, label: 'Sep' },
  { n: 10, label: 'Oct' },
  { n: 11, label: 'Nov' },
  { n: 12, label: 'Dec' },
];

/** `"09:05"` -> `{ hour: 9, minute: 5 }`. Malformed input reads as midnight. */
function parseHHMM(hhmm: string): { hour: number; minute: number } {
  const [h, m] = hhmm.split(':').map((n) => Number(n));
  return {
    hour: Number.isFinite(h) && h !== undefined ? h : 0,
    minute: Number.isFinite(m) && m !== undefined ? m : 0,
  };
}

/**
 * Build the bare RRULE value string the structured builder's fields
 * describe. Always produces exactly the shape `parseRecurrenceFields`
 * (`@patch/wire`) accepts and `describeRecurrence` confidently phrases —
 * WEEKLY carries no BYSETPOS/BYMONTH (a weekly rule restricted to some
 * months has no clean short phrase, spec/08 § Recurrence); MONTHLY/YEARLY
 * carry exactly one weekday plus BYSETPOS. An empty weekday selection
 * produces a deliberately unparseable `BYDAY=` — the caller's own save-time
 * validation refuses that rather than the RRULE silently mis-describing.
 */
function buildRecurrenceRule(form: FormState): string {
  const { hour, minute } = parseHHMM(form.recurrenceTimeHHMM);
  const parts = [`FREQ=${form.recurrenceFrequency}`];
  if (form.recurrenceFrequency === 'WEEKLY') {
    parts.push(`BYDAY=${form.recurrenceWeekdays.join(',')}`);
  } else {
    parts.push(`BYDAY=${form.recurrenceWeekdays[0] ?? ''}`);
    parts.push(`BYSETPOS=${form.recurrenceNth}`);
    if (form.recurrenceMonths.length > 0) {
      parts.push(`BYMONTH=${[...form.recurrenceMonths].sort((a, b) => a - b).join(',')}`);
    }
  }
  parts.push(`BYHOUR=${hour}`);
  parts.push(`BYMINUTE=${minute}`);
  return parts.join(';');
}

/**
 * Apply a structured-control change and recompute `recurrenceRule` from it —
 * the one function every structured builder control's `onChange` goes
 * through, so `recurrenceRule` (the field that's actually submitted) can
 * never drift from what the controls show.
 */
function withRecurrenceRule(form: FormState, patch: Partial<FormState>): FormState {
  const merged = { ...form, ...patch };
  return { ...merged, recurrenceRule: buildRecurrenceRule(merged) };
}

/**
 * Frequency change resets what the OTHER structured fields can validly hold:
 * MONTHLY/YEARLY need exactly one weekday (WEEKLY's multi-select collapses
 * to its first choice), and WEEKLY can carry no month restriction at all
 * (`parseRecurrenceFields` refuses one — spec/08 § Recurrence).
 */
function setRecurrenceFrequency(
  form: FormState,
  freq: FormState['recurrenceFrequency'],
): FormState {
  const days = freq === 'WEEKLY' ? form.recurrenceWeekdays : form.recurrenceWeekdays.slice(0, 1);
  // YEARLY holds exactly one month: with several, BYSETPOS counts over the
  // whole year's set and the rule fires once a year, not once in each month.
  const months =
    freq === 'WEEKLY'
      ? []
      : freq === 'YEARLY'
        ? form.recurrenceMonths.slice(0, 1)
        : form.recurrenceMonths;
  return withRecurrenceRule(form, {
    recurrenceFrequency: freq,
    recurrenceWeekdays: days.length > 0 ? days : ['SU'],
    recurrenceMonths: months,
  });
}

/** WEEKLY toggles membership; MONTHLY/YEARLY replace the single selection (nth-weekday needs exactly one day). */
function toggleRecurrenceWeekday(form: FormState, code: string): FormState {
  if (form.recurrenceFrequency !== 'WEEKLY') {
    return withRecurrenceRule(form, { recurrenceWeekdays: [code] });
  }
  const has = form.recurrenceWeekdays.includes(code);
  const next = has
    ? form.recurrenceWeekdays.filter((d) => d !== code)
    : [...form.recurrenceWeekdays, code];
  return withRecurrenceRule(form, { recurrenceWeekdays: next });
}

/** MONTHLY toggles membership; YEARLY replaces the single selection (see setRecurrenceFrequency). */
function toggleRecurrenceMonth(form: FormState, month: number): FormState {
  if (form.recurrenceFrequency === 'YEARLY') {
    return withRecurrenceRule(form, { recurrenceMonths: [month] });
  }
  const has = form.recurrenceMonths.includes(month);
  const next = has
    ? form.recurrenceMonths.filter((m) => m !== month)
    : [...form.recurrenceMonths, month].sort((a, b) => a - b);
  return withRecurrenceRule(form, { recurrenceMonths: next });
}

interface FormState {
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
  spawnGoal: string;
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

const BASE_FORM: FormState = {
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
  spawnGoal: '',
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
function defaultForm(): FormState {
  const zone = usePreferencesStore.getState().preferences.timezone;
  return { ...BASE_FORM, cronTimezone: zone, recurrenceTimezone: zone };
}

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Bearer-scheme helpers: generate a secret, copy it, and show paste-ready
 *  curl / Home Assistant examples. */
function BearerHelper({
  secret,
  jobId,
  onGenerate,
}: {
  secret: string;
  jobId: string | undefined;
  onGenerate: (v: string) => void;
}): JSX.Element {
  const [copied, setCopied] = useState<string | null>(null);
  const url = `${window.location.origin}/api/webhooks/${jobId ?? '<job id, shown once saved>'}`;
  const token = secret || '<secret>';
  const curl = `curl -X POST ${url} \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{}'`;
  const ha = `rest_command:\n  patch_job:\n    url: "${url}"\n    method: POST\n    headers:\n      Authorization: "Bearer ${token}"\n    content_type: "application/json"\n    payload: '{}'`;
  const copy = (key: string, text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    });
  };
  return (
    <div data-testid="job-bearer-helper">
      <div>
        <button
          type="button"
          className="link-btn"
          data-testid="job-bearer-generate"
          onClick={() => onGenerate(randomSecret())}
        >
          Generate secret
        </button>{' '}
        <button
          type="button"
          className="link-btn"
          data-testid="job-bearer-copy-secret"
          disabled={!secret}
          onClick={() => copy('secret', secret)}
        >
          {copied === 'secret' ? 'Copied' : 'Copy secret'}
        </button>
      </div>
      <div>
        curl{' '}
        <button
          type="button"
          className="link-btn"
          data-testid="job-bearer-copy-curl"
          onClick={() => copy('curl', curl)}
        >
          {copied === 'curl' ? 'Copied' : 'Copy'}
        </button>
        <pre data-testid="job-bearer-curl">{curl}</pre>
      </div>
      <div>
        Home Assistant{' '}
        <button
          type="button"
          className="link-btn"
          data-testid="job-bearer-copy-ha"
          onClick={() => copy('ha', ha)}
        >
          {copied === 'ha' ? 'Copied' : 'Copy'}
        </button>
        <pre data-testid="job-bearer-ha">{ha}</pre>
      </div>
    </div>
  );
}

export function JobEditorRoute({ jobId }: { jobId?: string } = {}): JSX.Element {
  // `jobId` (from the pane tab's own descriptor, via `JobPaneRoute`) wins
  // over the URL param: this component stays mounted as a tab's content
  // after the user navigates elsewhere (another pane, a chat), at which
  // point the address bar no longer matches `/jobs/:id` at all and
  // `useParams` alone would lose track of which job this tab is.
  const { id: paramId } = useParams<{ id?: string }>();
  const id = jobId ?? paramId;
  const isNew = !id || id === 'new';
  // Back — and saving or deleting, the other ways off the page — returns to
  // wherever the editor was opened from: the jobs list, a chat's "Open job"
  // link. The list only when there is nothing earlier to go back to (spec/14
  // § Layout (desktop), § Jobs view).
  const goBack = useGoBack('/jobs');
  // Saving or deleting closes this editor's own tab where it sits. History is
  // no guide here: sidebar and tab clicks never write to it, so `navigate(-1)`
  // lands on whatever chat URL was last pushed and `showChat` then yanks focus
  // into a different group. Only an editor with no tab (mounted outside the
  // pane layout) falls back to the Back behaviour.
  const leaveEditor = useCallback((): void => {
    const layout = useLayoutStore.getState();
    const found = layout.findTab({ kind: 'page', page: 'job', jobId: id ?? 'new' });
    if (found) layout.closeTab(found.pane.id, found.tab.id);
    else goBack();
  }, [id, goBack]);
  const pushError = useUiStore((s) => s.pushError);
  const openFileInBrowser = useUiStore((s) => s.openFileInBrowser);
  const qc = useQueryClient();
  // Unsaved edits are kept as a draft per job (`new` for the new-job form), so
  // leaving the tab — or reloading — never loses them. A new job's draft seeds
  // the first render; a saved job's is laid over the server copy when it loads.
  const draftKey = isNew ? 'new' : (id ?? 'new');
  const [form, setForm] = useState<FormState>(() => {
    const draft = isNew ? useJobDraftStore.getState().drafts.new : undefined;
    return draft ? { ...defaultForm(), ...(draft as Partial<FormState>) } : defaultForm();
  });
  // True once the server copy (with any draft over it) is in `form`. State, not
  // `data !== undefined`: the render that first sees `data` still holds the blank
  // form, and the draft sync below would read it as clean and wipe the draft.
  const [hydrated, setHydrated] = useState(false);
  const [autonomyOpen, setAutonomyOpen] = useState(false);
  const accountAutonomyPrompt = usePreferencesStore((s) => s.preferences.jobAutonomyPrompt);
  const jobDefaultModel = usePreferencesStore((s) => s.preferences.jobDefaultModel);
  const accountTimezone = usePreferencesStore((s) => s.preferences.timezone);
  // timeZoneOptions reads the account zone, so it is the dependency.
  const zoneOptions = useMemo(() => timeZoneOptions(), [accountTimezone]);
  // What the form looked like when it was last LOADED from the server or last
  // SAVED — the thing `form` is dirty against (spec/14 § Jobs view — Unsaved
  // changes). Held separately from `form` so the non-interactive writes that
  // set up the page (the server load, the most-recently-used host/folder seed)
  // can move both together and leave an untouched page clean.
  const [baseline, setBaseline] = useState<FormState>(defaultForm);
  // Raw-cron input is hidden by default — the natural-language Schedule field is
  // primary. Toggled on for advanced edits / unparseable phrases.
  const [showRawCron, setShowRawCron] = useState(false);
  // Raw-RRULE input is hidden by default — the structured builder is primary.
  // Toggled on for advanced edits, and auto-revealed when an existing job's
  // rule falls outside the structured shape (see jobToForm's parse attempt).
  const [showRawRecurrence, setShowRawRecurrence] = useState(false);
  // Natural-language recurrence translate (spec/08 § Recurrence — the third,
  // additive way to set the schedule). Local UI state, not form data: it
  // drives ONE explicit action (the Translate button / Enter), never a
  // keystroke-triggered API call.
  const [recurrenceNlTranslating, setRecurrenceNlTranslating] = useState(false);
  const [recurrenceNlError, setRecurrenceNlError] = useState<string | null>(null);
  const [recurrenceNlConfirmed, setRecurrenceNlConfirmed] = useState<string | null>(null);
  // Recipient chat picker + folder picker source: the live sidebar chats.
  const chats = useChatStore((s) => s.chats);
  const chatList = Object.values(chats);
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  // Recipient picker order: pinned chats first, most recently pinned on top
  // (spec/14 § Jobs view).
  const pinnedChats = chatList
    .filter((c) => c.pinned)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const otherChats = chatList.filter((c) => !c.pinned);
  const recipientOption = (c: (typeof chatList)[number]) => (
    <option key={c.chatId} value={c.chatId}>
      {(c.name ?? c.chatId) + ' · ' + c.folder}
    </option>
  );
  const hosts = usePresenceStore((s) => s.hosts);
  const sharedAccounts = usePreferencesStore((s) => s.shared?.secrets);
  // Folder picker source: EVERY host's own published registry, grouped by host
  // (spec/14 § Jobs view — "the same host-grouped picker the new-chat flow
  // uses: under each host name, that host's configured project folders first,
  // then folders seen in existing chats on it"). A flat union of bare paths is
  // what let the editor save a host-a folder against host-b: the pair is the
  // unit, so the option the user picks carries its host and the save stores
  // that host (spec/08 § Action — "a folder path means nothing without the
  // host it is on").
  const { data: folderData } = useQuery({ queryKey: ['folders'], queryFn: () => api.folders() });
  const folderGroups = buildFolderGroups({
    registry: folderData?.hosts ?? [],
    chats: chatList.map((c) => ({
      chatId: c.chatId,
      folder: c.folder,
      hostId: c.hostId,
    })),
    hostNames: Object.fromEntries(
      Object.entries(hosts).map(([id, h]) => [id, h.host?.hostName ?? id]),
    ),
    // Always keep the job's own host as a group, even if it is offline and
    // publishes nothing right now — an edited job must still show its host.
    includeHostId: form.spawnHostId,
  });
  // Folders offered for the CHOSEN host — the ad-hoc test is per host, since
  // the same path can be a listed folder on one host and ad-hoc on another.
  const foldersOnChosenHost =
    folderGroups.find((g) => g.hostId === form.spawnHostId)?.folders ?? [];
  // When the spawn folder isn't one of the chosen host's options it's an ad-hoc
  // path: the picker drops into a free-text "Custom path…" mode (the latch also
  // lets the user choose Custom explicitly before typing anything).
  const [folderCustom, setFolderCustom] = useState(false);
  const [folderBrowse, setFolderBrowse] = useState(false);
  const [browseDir, setBrowseDir] = useState<string | null>(null);
  const folderIsAdHoc =
    folderCustom ||
    (!folderBrowse && form.spawnFolder !== '' && !foldersOnChosenHost.includes(form.spawnFolder));
  // A path on a host patch has no history on: complete it from that host's
  // own filesystem (the directory typed so far) so a never-used folder is
  // reachable without knowing its exact spelling. A browse error just offers
  // no suggestions; the typed path is still what is saved.
  // Browse mode: the folder picker's "Browse…" option opens a directory tree on
  // the chosen host (the same listing the new-chat browser uses), so any folder
  // under that host's browsable roots is reachable, not just the listed ones.
  const {
    data: browseListing,
    isLoading: browseLoading,
    error: browseError,
  } = useQuery({
    queryKey: ['folders-browse', form.spawnHostId, 'tree', browseDir],
    queryFn: () => api.browseFolders(form.spawnHostId, browseDir ?? undefined),
    enabled: folderBrowse && form.spawnHostId !== '',
    retry: false,
  });
  const customDir = form.spawnFolder.startsWith('/')
    ? form.spawnFolder.slice(0, form.spawnFolder.lastIndexOf('/') + 1)
    : '';
  const { data: customBrowse } = useQuery({
    queryKey: ['folders-browse', form.spawnHostId, customDir],
    queryFn: () => api.browseFolders(form.spawnHostId, customDir),
    enabled: folderIsAdHoc && form.spawnHostId !== '' && customDir !== '',
    retry: false,
  });

  // Group picker source: the same live jobs list the Jobs view itself reads
  // (spec/14 § Jobs view — "every distinct group already in use"), so a group
  // typed on one job shows up as a pickable option on the next.
  const { data: jobsData } = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: Job[] }>,
  });
  const existingGroups = buildGroupOptions(jobsData?.jobs ?? []);
  // When the stored group isn't one of the known options it's ad-hoc: the
  // picker drops into "New group…" free-text mode, same rule as the folder
  // picker above.
  const [groupCustom, setGroupCustom] = useState(false);
  const groupIsAdHoc = groupCustom || (form.group !== '' && !existingGroups.includes(form.group));

  // Skill picker source: the skills in the action's target folder's
  // `.claude/skills` (spawn/ensure use the chosen folder; message uses the
  // recipient chat's folder). Fetched on demand and cached per folder.
  const messageChat = chatList.find((c) => c.chatId === form.messageChatId);
  const messageChatFolder = messageChat?.folder ?? '';
  const skillFolder = form.actionType === 'message' ? messageChatFolder : form.spawnFolder;
  // The host that folder is on — a path alone can't say which host, and the
  // Edit link has to open the file through a chat on the SAME host.
  const skillHostId =
    form.actionType === 'message' ? (messageChat?.hostId ?? '') : form.spawnHostId;
  const { data: skillsData } = useQuery({
    queryKey: ['skills', skillFolder, skillHostId],
    queryFn: () => api.skills(skillFolder, skillHostId),
    enabled: skillFolder.trim().length > 0 && skillHostId.trim().length > 0,
  });
  const availableSkills = skillsData?.skills ?? [];

  // Model picker source (spec/14 § Jobs view). The catalogue is per HOST and
  // live, so it loads once a host is chosen and RELOADS when the folder picker
  // moves the job to a different one — offering host-a's models for a job that
  // will fire on host-b is how an unrunnable model id gets stored. Only
  // spawn/ensure name a host; a `message` action has none, so nothing loads.
  const modelCatalog = useModelCatalog();
  const usesSpawnFields = form.actionType === 'spawn' || form.actionType === 'continue';
  const modelHostId = usesSpawnFields && form.spawnHostId !== '' ? form.spawnHostId : null;
  useEffect(() => {
    if (modelHostId === null) return;
    void loadModels(modelHostId);
  }, [modelHostId]);

  // Seed from the list-route cache so navigation from /jobs never shows
  // a "Loading…" spinner — the job was just visible in the list so its data
  // is already in the cache. React Query still background-refetches to pick
  // up any changes, but `isLoading` is false immediately when `initialData`
  // is present, so the form renders at once instead of showing "Loading…"
  // for the full round-trip of GET /api/jobs/:id.
  const listCache = qc.getQueryData<{ jobs: Job[] }>(['jobs']);
  const cachedJob = listCache?.jobs?.find((j) => j.id === id);

  const { data, isLoading } = useQuery({
    queryKey: ['job', id],
    /* v8 ignore next -- defensive only: `enabled: !isNew` gates this queryFn, and `isNew = !id || id === 'new'`, so whenever this can actually run, `id` is already a defined, non-'new' string — the `?? ''` fallback can never fire. */
    queryFn: () => api.getJob(id ?? ''),
    enabled: !isNew,
    // Seed from the list cache: when present, RQ v5 sets isLoading=false
    // immediately and background-refetches, so the form never shows "Loading…"
    // when the user clicked through from the jobs list.
    initialData: cachedJob as Job | undefined,
  });

  // Bumped whenever the whole form is REPLACED by a job from the server, which
  // is the only moment a code editor on this page should reload what it is
  // showing (see `ScriptCommandEditor.reloadKey`).
  const [loadedRevision, setLoadedRevision] = useState(0);
  useEffect(() => {
    if (data && !isNew) {
      const loaded = jobToForm(data as Job);
      // Edits left unsaved on this job come back over the server's copy; the
      // baseline stays the server's, so the form still reads as edited.
      const draft = useJobDraftStore.getState().drafts[draftKey];
      setForm(draft ? { ...loaded, ...(draft as Partial<FormState>) } : loaded);
      setHydrated(true);
      // A job that carries an override shows it, rather than hiding it under
      // a collapsed "Advanced".
      if (loaded.autonomyPromptCustom) setAutonomyOpen(true);
      // The server's copy is the new clean state: a background refetch that
      // re-seeds the form must not leave it looking edited.
      setBaseline(loaded);
      setLoadedRevision((r) => r + 1);
      // Auto-reveal the raw RRULE editor for a job whose rule falls outside
      // the structured builder's narrow shape — same "auto-reveal on what the
      // structured path can't show" rule the cron field's showRawCron follows
      // for an unparseable schedule phrase.
      if (
        loaded.triggerType === 'recurrence' &&
        parseRecurrenceFields(loaded.recurrenceRule) === null
      ) {
        setShowRawRecurrence(true);
      }
    }
  }, [data, isNew, draftKey]);

  // Seed a new job to the most-recently-used (host, folder) PAIR — the same
  // seed the new-chat picker uses (spec/14 § Jobs view / §8). The pair is
  // seeded together or not at all: seeding a folder from one host next to a
  // host defaulted from another is precisely how a job ends up dispatched to
  // the wrong host. With no chat to learn a pair from, both stay empty and
  // save refuses (spec/08 § Action), which is better than a silent wrong host.
  const mruPair = mostRecentPair(chatList);
  useEffect(() => {
    if (!isNew || form.spawnFolder !== '' || form.spawnHostId !== '' || folderCustom) return;
    if (!mruPair) return;
    const seed = (f: FormState): FormState =>
      f.spawnFolder === '' && f.spawnHostId === ''
        ? { ...f, spawnFolder: mruPair.folder, spawnHostId: mruPair.hostId }
        : f;
    setForm(seed);
    // The seed is the app's own doing, not the user's, so it moves the baseline
    // with it — otherwise a new-job page nobody has touched is already dirty
    // and prompts on the way out.
    setBaseline(seed);
  }, [isNew, mruPair?.folder, mruPair?.hostId, form.spawnFolder, form.spawnHostId, folderCustom]);

  // Unsaved-edit tracking (spec/14 § Jobs view — Unsaved changes): the form
  // against what the server last gave us or a save last wrote.
  const dirty = isDirty(form, baseline);

  // Keep the draft in step with the form. A saved job waits for its server copy
  // first: before that the form is blank and would look clean, wiping the draft
  // it is about to be laid over. `draftDropped` stops a deleted job's still-open
  // tab from writing its draft back.
  const draftDropped = useRef(false);
  const draftReady = isNew || hydrated;
  useEffect(() => {
    if (!draftReady || draftDropped.current) return;
    const drafts = useJobDraftStore.getState();
    if (dirty) drafts.set(draftKey, form as unknown as JobDraftForm);
    else drafts.clear(draftKey);
  }, [form, dirty, draftKey, draftReady]);

  const createMut = useMutation({
    mutationFn: (body: JobCreateBody) => api.createJob(body),
    onSuccess: () => {
      // Saved: this form IS what the server holds now, so nothing is unsaved.
      // Cleared through the ref as well as the state because the navigate on
      // the next line runs before React has re-rendered with the new baseline.
      useJobDraftStore.getState().clear(draftKey);
      setBaseline(form);
      qc.invalidateQueries({ queryKey: ['jobs'] });
      leaveEditor();
    },
    onError: (e) => pushError(errorCopy.failed('create'), { detail: describeApiError(e) }),
  });

  const patchMut = useMutation({
    /* v8 ignore next -- defensive only: patchMut is only ever `.mutate()`d from the `!isNew` branch of `handleSubmit`, and `isNew = !id || id === 'new'`, so `id` is always defined here — the `?? ''` fallback can never fire. */
    mutationFn: (body: unknown) => api.patchJob(id ?? '', body),
    onSuccess: () => {
      // Saved — see createMut above.
      useJobDraftStore.getState().clear(draftKey);
      setBaseline(form);
      qc.invalidateQueries({ queryKey: ['jobs'] });
      qc.invalidateQueries({ queryKey: ['job', id] });
      leaveEditor();
    },
    onError: (e) => pushError(errorCopy.failed('update'), { detail: describeApiError(e) }),
  });

  const deleteMut = useMutation({
    /* v8 ignore next -- defensive only: the Delete button (which is the only caller of `deleteMut.mutate`) is rendered solely inside `{!isNew ? (...) : null}`, and `isNew = !id || id === 'new'`, so `id` is always defined whenever this can run — the `?? ''` fallback can never fire. */
    mutationFn: () => api.deleteJob(id ?? ''),
    onSuccess: () => {
      // The job is gone, so there is nothing left to save and nothing to warn
      // about — the user already confirmed the destructive thing.
      draftDropped.current = true;
      useJobDraftStore.getState().clear(draftKey);
      qc.invalidateQueries({ queryKey: ['jobs'] });
      leaveEditor();
    },
    onError: (e) => pushError(errorCopy.failed('delete'), { detail: (e as Error).message }),
  });

  // Run now (spec/08 ## Manual run): fires the action once, immediately, for
  // trying it out without waiting for the real trigger or enabling the job
  // first. No success toast — the Recent runs panel refetching on its own
  // interval is the confirmation, same as any other fire (14-design-web.md §
  // Jobs view).
  const runMut = useMutation({
    /* v8 ignore next -- defensive only: the Run now button (the only caller of `runMut.mutate`) is rendered solely inside `{!isNew ? (...) : null}`, and `isNew = !id || id === 'new'`, so `id` is always defined whenever this can run — the `?? ''` fallback can never fire. */
    // Unsaved edits on screen run as the draft; a clean form runs the saved job.
    mutationFn: (draft?: unknown) => api.runJob(id ?? '', draft),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['job-runs', id] });
    },
    onError: (e) => pushError(errorCopy.failed('run'), { detail: describeApiError(e) }),
  });

  /** A create/patch is in flight — the Save button is dead for its duration. */
  const saving = createMut.isPending || patchMut.isPending;

  /**
   * The natural-language recurrence path (spec/08 § Recurrence — additive to
   * the structured builder and the raw RRULE field, never a replacement).
   * Fires ONLY on explicit user action (the Translate button / Enter in the
   * field) — never per keystroke, to keep this personal tool's API spend to
   * what the user actually asked for.
   *
   * The server has already re-validated the rrule (`RRule.fromString`) and
   * re-described it (`describeRecurrence`) before this ever resolves — a
   * translation that failed either check comes back as a thrown `ApiError`,
   * never a 200 with something unconfirmed. On success this writes the
   * result straight into `recurrenceRule` (the one field that's actually
   * submitted) and reveals the raw editor, since a model-produced rule may
   * fall outside the structured builder's own narrower shape.
   */
  async function handleTranslateRecurrence(): Promise<void> {
    const phrase = form.recurrenceNlText.trim();
    if (!phrase) return;
    const hostId = form.spawnHostId || defaultHostId(hosts);
    if (!hostId) {
      setRecurrenceNlError('No host is available to run the translation on yet.');
      return;
    }
    setRecurrenceNlTranslating(true);
    setRecurrenceNlError(null);
    setRecurrenceNlConfirmed(null);
    try {
      const result = await api.translateRecurrenceRule(hostId, phrase);
      setForm((f) => ({ ...f, recurrenceRule: result.rrule }));
      setRecurrenceNlConfirmed(result.description);
      setShowRawRecurrence(true);
    } catch (err) {
      setRecurrenceNlError(describeApiError(err));
    } finally {
      setRecurrenceNlTranslating(false);
    }
  }

  // The natural-language phrase the user typed didn't parse → reveal the raw
  // cron input so they can still set it directly. Computed here (rather than
  // just above the JSX return) so `handleSubmit` below can gate on it: a
  // schedule phrase that never parsed left `cronExpression` at its old/default
  // value, and until this existed Save shipped that stale cron with no error —
  // the server has no way to tell "unparsed" from "deliberately set" cron.
  const scheduleUnparsed =
    form.scheduleText.trim() !== '' && parseNaturalSchedule(form.scheduleText) === null;
  // Only a cron trigger ever sends `cronExpression` (see `formToBody`'s
  // `case 'cron'` below) — switching the trigger type away from cron doesn't
  // clear `scheduleText`, so a stale unparsed phrase must not block saving a
  // webhook/todoist job that never reads it.
  const scheduleBlocksSave = form.triggerType === 'cron' && scheduleUnparsed;
  // cron/recurrence fire with nothing but `{ firedAt }`, so there is no payload to send.
  const hasTriggerPayload = form.triggerType !== 'cron' && form.triggerType !== 'recurrence';
  // A recurrence trigger with no RRULE text has nothing to save — the
  // structured builder always writes SOMETHING into `recurrenceRule` (even
  // an unparseable `BYDAY=` when no weekday is picked), so an empty field
  // only happens via the raw-RRULE textarea being cleared by hand.
  const recurrenceBlocksSave =
    form.triggerType === 'recurrence' && form.recurrenceRule.trim() === '';
  const appendBlocksSave = form.queueMode === 'append' && form.actionType !== 'continue';

  function handleSubmit(e: React.FormEvent): void {
    e.preventDefault();
    // `⌘↵` reaches this function without going through the button, so it
    // re-checks what the button's `disabled` encodes. Otherwise the chord can
    // force a second submit the control itself is refusing.
    if (saving) return;
    // A schedule phrase that didn't parse means `cronExpression` is stale (the
    // old/default value, not what was typed) — the raw cron field is already
    // revealed for the user to fix it directly (see `scheduleUnparsed` above).
    // Refuse the save rather than silently shipping that stale cron, which the
    // server would accept without complaint since it's valid cron.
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
    // Name is server-required (min 1 char). On the wizard the Name field lives
    // on step 1 (trigger), so when Create is clicked from the Action step the
    // input is not in the DOM and native `required` can't fire — the POST would
    // 400 with a generic "invalid body" the user never sees. Validate it here,
    // surface a clear message, and jump the user back to the step that holds
    // the field so they can fix it.
    if (!form.name.trim()) {
      pushError(errorCopy.title('nameNeeded'), { detail: 'Give this job a name' });
      return;
    }
    // An action needs AT LEAST ONE of skill|prompt (server-enforced in
    // @patch/wire JobAction). BOTH is allowed — the skill runs with the prompt
    // as its input (server `renderPrompt`). Validate client-side so the empty
    // case names the field instead of a generic "invalid body" 400.
    //
    // `script` is exempt — it has no chat, so no skill/prompt (@patch/wire
    // JobAction's refinement returns early for it too). Command is its
    // required payload, enforced by the field's own `required` attribute.
    // Checking skill/prompt against it anyway (both always empty, since
    // neither field is ever rendered for `script`) refused every script
    // save with "Add a Skill or a Prompt" regardless of Command (reported
    // 11 Sep 2026, screenshot on a Foreman gate job with Command filled in).
    if (form.actionType !== 'script') {
      const skill = (usesSpawnFields ? form.spawnSkill : form.messageSkill).trim();
      const prompt = (usesSpawnFields ? form.spawnPrompt : form.messagePrompt).trim();
      if (!skill && !prompt) {
        pushError(errorCopy.title('promptNeeded'), { detail: 'Add a Skill or a Prompt' });
        return;
      }
    }
    // A loop is an interval AND its own prompt; half of one would either arm
    // nothing silently or make the agent invent the other half.
    if (usesSpawnFields && !!form.spawnLoopEvery.trim() !== !!form.spawnLoopMessage.trim()) {
      pushError(errorCopy.title('loopIncomplete'), {
        detail: 'A loop needs an interval and a loop prompt',
      });
      return;
    }
    // spawn + ensure need a folder (the picker no longer carries a native
    // `required`, since it's a select with a Custom-path escape hatch).
    if (usesSpawnFields && !form.spawnFolder.trim()) {
      pushError(errorCopy.title('chooseFolder'), { detail: 'For the chat' });
      return;
    }
    // A job fires while nobody is watching, so a host it cannot name is a job
    // that would dispatch nowhere. Refuse at save time, where there is someone
    // to tell (spec/08 § Action).
    if (usesSpawnFields && !form.spawnHostId.trim()) {
      pushError(errorCopy.title('chooseHost'), { detail: 'For the chat' });
      return;
    }
    // A gate with no host or folder would dispatch nowhere, and the server's own
    // `JobGate` refuses it — say so here, where there is someone to tell, rather
    // than as a 400 about a field name (spec/08 § Gate).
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
    // `concurrency: null` is only ever written for a loaded job, never a new one.
    if (isNew) createMut.mutate(body as JobCreateBody);
    else patchMut.mutate(body);
  }

  // Skill is a dropdown of the folder's available skills (`.claude/skills`).
  // The current value is always kept as an option (edit mode, or the list
  // hasn't loaded) so a saved skill is never silently dropped.
  function skillField(value: string, onChange: (v: string) => void, testid: string): JSX.Element {
    const opts =
      value && !availableSkills.includes(value) ? [value, ...availableSkills] : availableSkills;
    const placeholder =
      skillFolder.trim() === ''
        ? form.actionType === 'message'
          ? '— pick a recipient chat first —'
          : '— pick a folder first —'
        : availableSkills.length === 0
          ? '— no skills in this folder —'
          : '— none —';
    return (
      <label>
        Skill
        <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid}>
          <option value="">{placeholder}</option>
          {opts.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        {skillLink(value, `${testid}-edit`)}
      </label>
    );
  }

  // Model is a dropdown of the CHOSEN HOST's live catalogue (spec/14 § Jobs
  // view). Unlike the new-chat picker it leads with `Account default`, because a
  // job is stored configuration that fires for months: storing no model — so
  // each fire takes the account's `defaultModel`, changeable in one place for
  // every job at once — is a real, persistent choice the user has to be able to
  // make and come back to.
  //
  // It used to read `Host default`, and meant the host's `lastUsedModel`: the
  // model the last chat on that host happened to run on. That made every
  // job's model a side effect of the last human choice at that keyboard, and it
  // drifted — silently putting deploys and purchases on whatever cheap model
  // someone had picked for one throwaway chat.
  //
  // The current value is always kept as an option, as with Skill: the catalogue
  // may be empty, still loading, or the host offline, and an edit to an
  // unrelated field must never silently unpin a saved model.
  /**
   * The account the job's chat is locked to (spec/08 § Action, spec/10 § Backend
   * credentials — preferred account): a spent account is waited on, not walked
   * past. Fixed when the chat is created, like the model.
   */
  function accountField(): JSX.Element | null {
    const accounts = lockableAccounts(sharedAccounts, form.spawnModel, form.spawnHostId);
    const value = form.spawnAccount;
    const extra =
      value && !accounts.some((a) => a.id === value)
        ? [{ id: value, label: `${value} (not held)` }]
        : [];
    if (accounts.length < 2 && extra.length === 0) return null;
    return (
      <label>
        Start on account
        <select
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            setForm((f) => ({ ...f, spawnAccount: next }));
          }}
          data-testid="job-spawn-account"
        >
          <option value="">By strategy</option>
          {[...extra, ...accounts].map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  function modelField(): JSX.Element {
    const ids = modelCatalog.models.map((m) => m.id);
    const value = form.spawnModel;
    const extra = value && !ids.includes(value) ? [{ id: value, label: value }] : [];
    const opts = [...extra, ...modelCatalog.models];
    // Which model the job default actually is, so choosing it isn't a leap of
    // faith. It is the account's `jobDefaultModel`, set in Settings → Jobs.
    const defaultModelLabel =
      modelCatalog.models.find((m) => m.id === jobDefaultModel)?.label ?? jobDefaultModel;
    const defaultOptionLabel = `Job default (${defaultModelLabel})`;
    return (
      <label>
        Model
        <select
          value={value}
          onChange={(e) => {
            const model = e.target.value;
            // A mode the new model cannot run is reset to `default` in view,
            // not left to be degraded silently when the job fires.
            setForm((f) => ({
              ...f,
              spawnModel: model,
              spawnPermissionMode:
                model === '' || permissionModesFor(model).includes(f.spawnPermissionMode)
                  ? f.spawnPermissionMode
                  : 'default',
            }));
          }}
          data-testid="job-spawn-model"
        >
          <option value="">{defaultOptionLabel}</option>
          {opts.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        {modelHostId === null ? (
          <p className="field-hint">Pick a folder first. Models are per host.</p>
        ) : modelCatalog.status === 'error' ? (
          <p className="field-hint" data-testid="job-spawn-model-error">
            Couldn’t load this host’s models: {modelCatalog.error ?? 'unknown error'}
          </p>
        ) : null}
      </label>
    );
  }

  // The Edit link beside a chosen skill — what the job DOES, one click from the
  // job that does it (spec/14 § Jobs view). The rail renders whichever chat is
  // active, so opening the file means making the host chat active first.
  function skillLink(value: string, testid: string): JSX.Element | null {
    const target = resolveSkillLink({
      skill: value,
      paths: skillsData?.paths,
      hostId: skillHostId,
      folder: skillFolder,
      chats: chatList,
    });
    if (target === null) return null;
    if ('reason' in target) {
      return (
        <span className="skill-edit-reason" data-testid={`${testid}-unavailable`}>
          {target.reason}
        </span>
      );
    }
    return (
      <button
        type="button"
        className="link-btn skill-edit"
        data-testid={testid}
        onClick={() => {
          setActiveChat(target.chatId);
          // A new tab: the default would replace this job editor tab.
          openFileInBrowser(target, { placement: 'tab' });
        }}
      >
        Edit
      </button>
    );
  }

  if (!isNew && isLoading) return <p>Loading…</p>;

  // Single-page form (spec/14 ## Jobs view: "one form view — no JSON tab,
  // no wizard"). All groups are always visible; the previous three-step wizard
  // contradicted the spec and hid the Name field on submit.
  const cronPreview = describeCron(form.cronExpression);
  const recurrencePreview = describeRecurrence(form.recurrenceRule);

  return (
    <main className="job-editor" data-testid="job-editor">
      <header className="route-head">
        <NavHistoryControls />
        <h1 className="display">{isNew ? 'New job' : `Edit · ${form.name || id}`}</h1>
        {/* The job's END CONDITION (spec/08 § One-off jobs) — invisible
            everywhere on this page until now, even though the list groups a
            one-off job into its own section and the row disables its Toggle
            once expired. A `oneOff` job retires itself after its first fire
            settles `ok`; `expiredAt`'s presence IS "already has" (there is no
            separate flag to fall out of step with it — see `isExpiredJob`).
            Read-only here:
            both are real stored fields with no editable control on this page,
            set instead through the agent tools (`patch_job_create`/`update`). */}
        {!isNew && (data as Job | undefined)?.oneOff ? (
          <span
            className="job-lifecycle-chip job-lifecycle-chip-oneoff"
            data-testid="job-editor-oneoff"
            title="Disables after one successful fire"
          >
            One-off
          </span>
        ) : null}
        {!isNew && (data as Job | undefined)?.expiredAt !== undefined ? (
          <span
            className="job-lifecycle-chip job-lifecycle-chip-expired"
            data-testid="job-editor-expired"
            title={`Expired ${formatDateTime((data as Job).expiredAt as number)} — enable to fire once more`}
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
      {/* spec/14 § Keyboard shortcuts — `⌘↵` commits the field you are typing in.
          Bound on the FORM rather than on each field: every box in here saves the
          same job, and a `<textarea>` (Prompt, Filter, the gate script) takes no
          part in a form's own Enter-to-submit, which is why the long prompt
          fields were the ones with no way out but the mouse. */}
      <form
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (!isSubmitChord(e)) return;
          handleSubmit(e);
        }}
      >
        {/* Name and group say what the job IS, so they lead the form under no
            heading of their own rather than sitting under Trigger. */}
        <section className="form-group" data-testid="group-name">
          <label>
            Name
            {/* No native `required`: we validate in handleSubmit so a blank
                name surfaces the same toast error path as the other fields,
                rather than a browser tooltip that bypasses our handler. */}
            <input
              value={form.name}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, name: next }));
              }}
              data-testid="job-name"
            />
          </label>
          <label>
            <span>
              Group <span className="form-group-opt">· optional</span>
            </span>
            <select
              value={groupIsAdHoc ? NEW_GROUP : form.group}
              onChange={(e) => {
                const v = e.target.value;
                if (v === NEW_GROUP) {
                  setGroupCustom(true);
                  setForm((f) => ({ ...f, group: '' }));
                } else {
                  setGroupCustom(false);
                  setForm((f) => ({ ...f, group: v }));
                }
              }}
              data-testid="job-group"
            >
              <option value="">Ungrouped</option>
              {existingGroups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
              <option value={NEW_GROUP}>New group…</option>
            </select>
            {groupIsAdHoc ? (
              <input
                value={form.group}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, group: next }));
                }}
                placeholder="e.g. Home, Finance, Watchers"
                data-testid="job-group-custom"
                aria-label="new group name"
              />
            ) : null}
          </label>
        </section>

        <section className="form-group" data-testid="group-trigger">
          <h2 className="form-group-title">Trigger</h2>
          <label>
            Trigger type
            <select
              value={form.triggerType}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, triggerType: next as JobTrigger['type'] }));
              }}
              data-testid="job-trigger-type"
            >
              <option value="cron">Cron</option>
              <option value="recurrence">Recurrence</option>
              <option value="webhook">Incoming request</option>
              <option value="follows">After another job</option>
              <option value="tap">Another job's webhook</option>
            </select>
          </label>

          {form.triggerType === 'tap' ? (
            <label>
              Tapped webhook job id
              <input
                value={form.tapJobId}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, tapJobId: next }));
                }}
                data-testid="job-tap-id"
              />
            </label>
          ) : null}

          {form.triggerType === 'follows' ? (
            <>
              <label>
                Followed job id
                <input
                  value={form.followsJobId}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, followsJobId: next }));
                  }}
                  data-testid="job-follows-id"
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={form.followsAny}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setForm((f) => ({ ...f, followsAny: on }));
                  }}
                  data-testid="job-follows-any"
                />
                Also after failures
              </label>
            </>
          ) : null}

          {form.triggerType === 'cron' ? (
            <>
              <label>
                Schedule
                <input
                  value={form.scheduleText}
                  placeholder="e.g. every weekday at 9am"
                  data-testid="job-schedule-nl"
                  onChange={(e) => {
                    const scheduleText = e.target.value;
                    const cron = parseNaturalSchedule(scheduleText);
                    setForm((f) => ({
                      ...f,
                      scheduleText,
                      ...(cron ? { cronExpression: cron } : {}),
                    }));
                  }}
                />
              </label>
              {/* The zone the expression is evaluated in. The expression is
                  stored exactly as typed — nothing is rewritten into UTC — so
                  a DST change moves the fire time with the user, not past it. */}
              <label>
                Timezone
                <select
                  value={form.cronTimezone}
                  data-testid="job-cron-timezone"
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, cronTimezone: next }));
                  }}
                >
                  {zoneOptions.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </select>
              </label>
              {/* One schedule field. The computed cron is shown read-only
                  beneath (not a second editable input). Raw cron is available
                  behind an "edit directly" toggle for phrases the parser can't
                  express, and is auto-revealed when the phrase doesn't parse. */}
              <div className="cron-computed" data-testid="job-cron-computed">
                {scheduleUnparsed ? (
                  <span className="cron-warn">
                    Couldn’t read “{form.scheduleText.trim()}”. Set the cron directly below.
                  </span>
                ) : (
                  <span>
                    Runs <strong>{cronPreview || form.cronExpression}</strong> ·{' '}
                    <code data-testid="job-cron-value">{form.cronExpression}</code> ·{' '}
                    <span data-testid="job-cron-timezone-value">{form.cronTimezone}</span>
                  </span>
                )}
                <button
                  type="button"
                  className="link-btn"
                  data-testid="job-cron-edit-toggle"
                  onClick={() => setShowRawCron((v) => !v)}
                >
                  {showRawCron ? 'hide cron' : 'edit cron directly'}
                </button>
              </div>
              {showRawCron || scheduleUnparsed ? (
                <label>
                  Cron expression
                  <input
                    value={form.cronExpression}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, cronExpression: next }));
                    }}
                    data-testid="job-cron"
                  />
                </label>
              ) : null}
            </>
          ) : null}
          {form.triggerType === 'recurrence' ? (
            <>
              <label>
                Frequency
                <select
                  value={form.recurrenceFrequency}
                  data-testid="job-recurrence-frequency"
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) =>
                      setRecurrenceFrequency(f, next as FormState['recurrenceFrequency']),
                    );
                  }}
                >
                  <option value="WEEKLY">Weekly</option>
                  <option value="MONTHLY">Monthly</option>
                  <option value="YEARLY">Yearly</option>
                </select>
              </label>
              {/* A plain <div>, not <label> — wrapping a <label> around several
                  buttons makes the browser implicitly associate its whole text
                  with the FIRST one (real HTML label semantics: one label,
                  one control), which corrupts every chip's accessible name. */}
              <div className="field-group">
                <span>{form.recurrenceFrequency === 'WEEKLY' ? 'Days' : 'Day'}</span>
                <div className="chip-row" data-testid="job-recurrence-weekdays">
                  {RECURRENCE_WEEKDAYS.map((d) => (
                    <button
                      key={d.code}
                      type="button"
                      aria-pressed={form.recurrenceWeekdays.includes(d.code)}
                      onClick={() => setForm((f) => toggleRecurrenceWeekday(f, d.code))}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
              {form.recurrenceFrequency !== 'WEEKLY' ? (
                <label>
                  Occurrence
                  <select
                    value={form.recurrenceNth}
                    data-testid="job-recurrence-nth"
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) =>
                        withRecurrenceRule(f, {
                          recurrenceNth: next as FormState['recurrenceNth'],
                        }),
                      );
                    }}
                  >
                    {RECURRENCE_NTH_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {form.recurrenceFrequency !== 'WEEKLY' ? (
                <div className="field-group">
                  <span>
                    Months{' '}
                    <span className="form-group-opt">
                      ·{' '}
                      {form.recurrenceFrequency === 'YEARLY'
                        ? 'required'
                        : 'optional — every month if none picked'}
                    </span>
                  </span>
                  <div className="chip-row" data-testid="job-recurrence-months">
                    {RECURRENCE_MONTHS.map((m) => (
                      <button
                        key={m.n}
                        type="button"
                        aria-pressed={form.recurrenceMonths.includes(m.n)}
                        onClick={() => setForm((f) => toggleRecurrenceMonth(f, m.n))}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <label>
                Time
                <input
                  type="time"
                  value={form.recurrenceTimeHHMM}
                  data-testid="job-recurrence-time"
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => withRecurrenceRule(f, { recurrenceTimeHHMM: next }));
                  }}
                />
              </label>
              {/* The zone the RRULE is evaluated in — required, unlike cron's
                  optional one (spec/08 § Recurrence). Reuses cron's own
                  timezone list. */}
              <label>
                Timezone
                <select
                  value={form.recurrenceTimezone}
                  data-testid="job-recurrence-timezone"
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, recurrenceTimezone: next }));
                  }}
                >
                  {zoneOptions.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </select>
              </label>
              <div className="recurrence-computed" data-testid="job-recurrence-computed">
                {recurrencePreview ? (
                  <span>
                    Runs <strong>{recurrencePreview}</strong> ·{' '}
                    <code data-testid="job-recurrence-value">{form.recurrenceRule}</code>
                  </span>
                ) : (
                  <span className="cron-warn">
                    Raw RRULE — couldn’t phrase this one in English:{' '}
                    <code data-testid="job-recurrence-value">{form.recurrenceRule}</code>
                  </span>
                )}
                <button
                  type="button"
                  className="link-btn"
                  data-testid="job-recurrence-edit-toggle"
                  onClick={() => setShowRawRecurrence((v) => !v)}
                >
                  {showRawRecurrence ? 'hide RRULE' : 'edit RRULE directly'}
                </button>
              </div>
              {showRawRecurrence ? (
                <label>
                  RRULE
                  <input
                    value={form.recurrenceRule}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, recurrenceRule: next }));
                    }}
                    data-testid="job-recurrence-rule"
                  />
                </label>
              ) : null}
              {/* Third, additive way to set the schedule (spec/08 § Recurrence):
                  translate free text via the host's one-shot Claude call.
                  Fires only on explicit action (button / Enter), never on
                  keystroke. The result always drives the SAME live preview
                  above via recurrenceRule, so what Tom confirms is exactly
                  what gets saved. */}
              <label>
                Or describe it in words
                <div className="recurrence-nl-row">
                  <input
                    value={form.recurrenceNlText}
                    placeholder="e.g. every 3rd Sunday between May and August"
                    data-testid="job-recurrence-nl"
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, recurrenceNlText: next }));
                    }}
                    onKeyDown={(e) => {
                      if (isPlainEnter(e)) {
                        e.preventDefault();
                        void handleTranslateRecurrence();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="link-btn"
                    data-testid="job-recurrence-translate"
                    disabled={recurrenceNlTranslating || form.recurrenceNlText.trim() === ''}
                    onClick={() => void handleTranslateRecurrence()}
                  >
                    {recurrenceNlTranslating ? 'Translating…' : 'Translate'}
                  </button>
                </div>
              </label>
              {recurrenceNlError ? (
                <div className="recurrence-nl-error" data-testid="job-recurrence-nl-error">
                  {recurrenceNlError}
                </div>
              ) : null}
              {recurrenceNlConfirmed && !recurrenceNlError ? (
                <div className="recurrence-nl-confirm" data-testid="job-recurrence-nl-confirm">
                  → {recurrenceNlConfirmed}
                </div>
              ) : null}
            </>
          ) : null}

          {form.triggerType === 'webhook' ? (
            <>
              <label>
                Scheme
                <select
                  data-testid="job-webhook-scheme"
                  value={form.webhookScheme}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, webhookScheme: next as WebhookScheme }));
                  }}
                >
                  <option value="none">none</option>
                  <option value="bearer">bearer</option>
                  <option value="hmac-sha256">hmac-sha256</option>
                  <option value="github">github</option>
                  <option value="stripe">stripe</option>
                  <option value="todoist">todoist</option>
                </select>
              </label>
              <label>
                Secret
                <input
                  data-testid="job-webhook-secret"
                  value={form.webhookSecret}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, webhookSecret: next }));
                  }}
                />
              </label>
              {form.webhookScheme === 'bearer' ? (
                <BearerHelper
                  secret={form.webhookSecret}
                  jobId={isNew ? undefined : id}
                  onGenerate={(v) => setForm((f) => ({ ...f, webhookSecret: v }))}
                />
              ) : null}
            </>
          ) : null}
        </section>

        {/* Starts/Stops (spec/08 § Filter) — a date bound is meaningful on
            every trigger type, cron and recurrence included, unlike the raw
            payload filter below. Backed by the SAME `filter` field under the
            hood (a `now >= "..."`/`now <= "..."` clause), just presented as
            real dates instead of JSONata. */}
        <section className="form-group" data-testid="group-date-range">
          <h2 className="form-group-title">
            Starts / stops <span className="form-group-opt">· optional</span>
          </h2>
          <DateTimeField
            label="Starts"
            value={form.dateStart}
            onChange={(v) => setForm((f) => ({ ...f, dateStart: v }))}
            testId="job-date-start"
          />
          <DateTimeField
            label="Stops"
            value={form.dateStop}
            onChange={(v) => setForm((f) => ({ ...f, dateStop: v }))}
            testId="job-date-stop"
          />
        </section>

        {/* Filter only applies to payload-bearing triggers (webhook /
            todoist) — cron and recurrence triggers have no event to filter,
            they just fire on schedule. */}
        {form.triggerType !== 'cron' && form.triggerType !== 'recurrence' ? (
          <section className="form-group" data-testid="group-filter">
            <h2 className="form-group-title">
              Filter <span className="form-group-opt">· optional</span>
            </h2>
            <label>
              JSONata filter on the trigger payload
              <textarea
                value={form.filter}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, filter: next }));
                }}
                rows={3}
                data-testid="job-filter"
              />
            </label>
          </section>
        ) : null}

        {/* The GATE (spec/08 § Gate) — a shell command that decides whether each
            fire proceeds. Beside Filter because it is the same kind of thing: a
            precondition on the fire. Filter asks about the trigger's payload,
            which is why it is cron-only-hidden; a gate asks about the WORLD, so
            it applies to every trigger including cron, where it is most useful. */}
        <section className="form-group" data-testid="group-gate">
          <h2 className="form-group-title">
            Gate <span className="form-group-opt">· optional</span>
          </h2>
          <Toggle
            checked={form.gateOn}
            onChange={(on) =>
              setForm((f) => ({
                ...f,
                gateOn: on,
                // Seed the host and folder from the action, which is where the
                // work happens and so almost always where the question belongs.
                ...(on && f.gateHostId === '' ? { gateHostId: f.spawnHostId } : {}),
                ...(on && f.gateFolder === '' ? { gateFolder: f.spawnFolder } : {}),
              }))
            }
            label="Ask a command first, and only run the action if it says to"
            testid="job-gate-on"
          />
          {form.gateOn ? (
            <>
              <label>
                Host
                <input
                  value={form.gateHostId}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, gateHostId: next }));
                  }}
                  data-testid="job-gate-daemon"
                />
              </label>
              <label>
                Folder
                <input
                  value={form.gateFolder}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, gateFolder: next }));
                  }}
                  data-testid="job-gate-folder"
                />
              </label>
              <ScriptCommandEditor
                value={form.gateCommand}
                onChange={(next) => setForm((f) => ({ ...f, gateCommand: next }))}
                reloadKey={loadedRevision}
                name="gate"
                heading="Gate command · run by `bash -lc` in the folder above"
                hint={
                  <>
                    <strong>exit 0</strong> runs the action. <strong>exit 1</strong> holds it — and
                    must print why on stdout, which becomes the run’s headline. Any other exit, no
                    reason, or a timeout is a fault, and says so loudly in Recent runs. What a
                    passing gate printed reaches the action’s prompt as{' '}
                    <code>{'{{gate.stdout}}'}</code> (its last line alone as{' '}
                    <code>{'{{gate.verdict}}'}</code>), so what the gate found is not looked up
                    twice.
                  </>
                }
              />
              <label>
                Timeout (ms)
                <input
                  value={form.gateTimeoutMs}
                  placeholder="60000"
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, gateTimeoutMs: next }));
                  }}
                  data-testid="job-gate-timeout"
                />
              </label>
            </>
          ) : null}
        </section>

        <section className="form-group" data-testid="group-concurrency">
          <h2 className="form-group-title">
            Queueing <span className="form-group-opt">· optional</span>
          </h2>
          <label>
            When fires overlap
            <select
              value={form.queueMode}
              onChange={(e) => {
                const next = e.target.value as FormState['queueMode'];
                setForm((f) => ({ ...f, queueMode: next }));
              }}
              data-testid="job-queue-mode"
            >
              <option value="parallel">Run every fire at once</option>
              <option value="queue">Queue — limit how many run at once</option>
              <option value="append">Append — deliver every fire into one chat</option>
            </select>
          </label>
          {form.queueMode === 'queue' ? (
            <>
              <label>
                Max fires running at once
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={form.concurrency}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, concurrency: next }));
                  }}
                  placeholder="1"
                  data-testid="job-concurrency"
                />
                <p className="field-hint">Further fires wait until a slot frees. Empty means 1.</p>
              </label>
              <label>
                Queue per subject
                <input
                  value={form.queueKey}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, queueKey: next }));
                  }}
                  placeholder="{{payload.event_data.id}}"
                  data-testid="job-queue-key"
                />
                <p className="field-hint">
                  Optional. With a key the limit applies to each subject separately: two subjects
                  run side by side, two fires for one subject run in turn.
                </p>
              </label>
            </>
          ) : null}
          {form.queueMode === 'append' ? (
            <>
              <p className="field-hint">
                Needs the “continue” action. A new chat starts when any limit below is reached; with
                none, the chat is never reset.
              </p>
              <label>
                Start a new chat after idle for (minutes)
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={form.appendIdleMinutes}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, appendIdleMinutes: next }));
                  }}
                  data-testid="job-append-idle"
                />
              </label>
              <label>
                Start a new chat once it is this old (minutes)
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={form.appendResetAfterMinutes}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, appendResetAfterMinutes: next }));
                  }}
                  data-testid="job-append-reset-after"
                />
              </label>
              <label>
                Start a new chat after this many fires
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={form.appendResetAfterMessages}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, appendResetAfterMessages: next }));
                  }}
                  data-testid="job-append-messages"
                />
              </label>
              <Toggle
                checked={form.appendFollowActivity}
                onChange={(on) => setForm((f) => ({ ...f, appendFollowActivity: on }))}
                label="Follow the chat: append while it is working, start a new one once it has finished"
                testid="job-append-follow-activity"
              />
              {form.actionType !== 'continue' ? (
                <p className="error" data-testid="job-append-needs-continue">
                  Append only works with the “continue” action.
                </p>
              ) : null}
            </>
          ) : null}
        </section>

        <section className="form-group" data-testid="group-timeout">
          <h2 className="form-group-title">
            Timeout <span className="form-group-opt">· optional</span>
          </h2>
          <label>
            Minutes before a fire is stopped
            <input
              type="number"
              min={1}
              step={1}
              value={form.timeoutMinutes}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, timeoutMinutes: next }));
              }}
              placeholder="240"
              data-testid="job-timeout-minutes"
            />
            <p className="field-hint">Empty means 240 (4 hours).</p>
          </label>
        </section>

        <section className="form-group" data-testid="group-lifecycle">
          <h2 className="form-group-title">
            Lifecycle <span className="form-group-opt">· optional</span>
          </h2>
          <Toggle
            checked={form.oneOff}
            onChange={(on) => setForm((f) => ({ ...f, oneOff: on }))}
            label="One-off: disable the job after its first successful fire"
            testid="job-one-off"
          />
          {form.triggerType === 'cron' ? (
            <Toggle
              checked={form.wakeHost}
              onChange={(on) => setForm((f) => ({ ...f, wakeHost: on }))}
              label="Wake the host a minute before each fire (macOS on power only)"
              testid="job-wake-host"
            />
          ) : null}
        </section>

        <section className="form-group" data-testid="group-window">
          <h2 className="form-group-title">
            Run window <span className="form-group-opt">· optional</span>
          </h2>
          <Toggle
            checked={form.windowOn}
            onChange={(on) => setForm((f) => ({ ...f, windowOn: on }))}
            label="Only start fires between these hours; hold the rest until it opens"
            testid="job-window-on"
          />
          {form.windowOn ? (
            <>
              <label>
                From
                <input
                  type="time"
                  value={form.windowStart}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, windowStart: next }));
                  }}
                  data-testid="job-window-start"
                />
              </label>
              <label>
                Until
                <input
                  type="time"
                  value={form.windowEnd}
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, windowEnd: next }));
                  }}
                  data-testid="job-window-end"
                />
              </label>
              <div role="group" aria-label="Days" data-testid="job-window-days">
                {(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const).map((name, i) => {
                  const day = i + 1;
                  return (
                    <label key={day}>
                      <input
                        type="checkbox"
                        checked={form.windowDays.includes(day)}
                        data-testid={`job-window-day-${day}`}
                        onChange={(e) => {
                          const on = e.target.checked;
                          setForm((f) => ({
                            ...f,
                            windowDays: on
                              ? [...f.windowDays, day]
                              : f.windowDays.filter((d) => d !== day),
                          }));
                        }}
                      />
                      {name}
                    </label>
                  );
                })}
              </div>
              <p className="field-hint">No days ticked means every day.</p>
              <label>
                Timezone
                <select
                  value={form.windowTimezone}
                  data-testid="job-window-timezone"
                  onChange={(e) => {
                    const next = e.target.value;
                    setForm((f) => ({ ...f, windowTimezone: next }));
                  }}
                >
                  {zoneOptions.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
        </section>

        <section className="form-group" data-testid="group-action">
          <h2 className="form-group-title">Action</h2>
          <>
            <label>
              Action type
              <select
                value={form.actionType === 'continue' ? 'spawn' : form.actionType}
                data-testid="job-action-type"
                onChange={(e) => {
                  const next = e.target.value;
                  // "Create a new chat" covers spawn and continue: a
                  // deduplication key makes it `continue`, none makes it `spawn`.
                  setForm((f) => ({
                    ...f,
                    actionType:
                      next === 'spawn' && f.ensureKey.trim() !== ''
                        ? 'continue'
                        : (next as JobAction['type']),
                  }));
                }}
              >
                <option value="spawn">Create a new chat</option>
                <option value="message">Message an existing chat</option>
                <option value="script">Run a script</option>
              </select>
            </label>
            {form.actionType === 'script' ? (
              <>
                <label>
                  Host
                  <input
                    value={form.spawnHostId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, spawnHostId: next }));
                    }}
                    data-testid="job-script-daemon"
                    required
                  />
                </label>
                <label>
                  Folder
                  <input
                    value={form.spawnFolder}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, spawnFolder: next }));
                    }}
                    data-testid="job-script-folder"
                    required
                  />
                </label>
                <ScriptCommandEditor
                  value={form.scriptCommand}
                  onChange={(next) => setForm((f) => ({ ...f, scriptCommand: next }))}
                  reloadKey={loadedRevision}
                  name="script"
                />
                <label>
                  Timeout (ms)
                  <input
                    value={form.scriptTimeoutMs}
                    placeholder="60000"
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, scriptTimeoutMs: next }));
                    }}
                    data-testid="job-script-timeout"
                  />
                </label>
              </>
            ) : form.actionType === 'spawn' || form.actionType === 'continue' ? (
              <>
                <label>
                  Host
                  <select
                    value={form.spawnHostId}
                    onChange={(e) => {
                      // Choosing a host clears the folder: a path means
                      // nothing without the host it is on (spec/08 § Action).
                      setFolderCustom(false);
                      setFolderBrowse(false);
                      setBrowseDir(null);
                      setForm((f) => ({ ...f, spawnHostId: e.target.value, spawnFolder: '' }));
                    }}
                    data-testid="job-spawn-host-select"
                  >
                    <option value="" disabled>
                      {folderGroups.length === 0 ? 'No hosts connected' : 'Select a host…'}
                    </option>
                    {folderGroups.map((g) => (
                      <option key={g.hostId} value={g.hostId}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Folder
                  <select
                    disabled={form.spawnHostId === ''}
                    value={
                      form.spawnHostId === ''
                        ? ''
                        : folderBrowse
                          ? folderChoiceValue(form.spawnHostId, BROWSE_FOLDER)
                          : form.spawnFolder === '' && !folderCustom
                            ? ''
                            : folderChoiceValue(
                                form.spawnHostId,
                                folderIsAdHoc ? CUSTOM_FOLDER : form.spawnFolder,
                              )
                    }
                    onChange={(e) => {
                      const picked = parseFolderChoice(e.target.value);
                      if (!picked) return;
                      if (picked.folder === BROWSE_FOLDER) {
                        setFolderCustom(false);
                        setFolderBrowse(true);
                        setBrowseDir(null);
                        setForm((f) => ({ ...f, spawnHostId: picked.hostId }));
                      } else if (picked.folder === CUSTOM_FOLDER) {
                        setFolderBrowse(false);
                        setFolderCustom(true);
                        setForm((f) => ({ ...f, spawnHostId: picked.hostId, spawnFolder: '' }));
                      } else {
                        setFolderBrowse(false);
                        setFolderCustom(false);
                        setForm((f) => ({
                          ...f,
                          spawnHostId: picked.hostId,
                          spawnFolder: picked.folder,
                        }));
                      }
                    }}
                    data-testid="job-spawn-folder"
                  >
                    {form.spawnHostId === '' ||
                    (form.spawnFolder === '' && !folderCustom && !folderBrowse) ? (
                      <option value="" disabled>
                        {form.spawnHostId === '' ? 'Select a host first' : 'Select a folder…'}
                      </option>
                    ) : null}
                    {folderGroups
                      .filter((g) => g.hostId === form.spawnHostId)
                      .map((g) => (
                        <optgroup key={g.hostId} label={g.label}>
                          {g.folders.map((f) => (
                            <option key={f} value={folderChoiceValue(g.hostId, f)}>
                              {f}
                            </option>
                          ))}
                          <option value={folderChoiceValue(g.hostId, BROWSE_FOLDER)}>
                            Browse {g.label}…
                          </option>
                          <option value={folderChoiceValue(g.hostId, CUSTOM_FOLDER)}>
                            Custom path on {g.label}…
                          </option>
                        </optgroup>
                      ))}
                  </select>
                  <p className="field-hint" data-testid="job-spawn-host">
                    {form.spawnHostId
                      ? `Runs on ${folderGroups.find((g) => g.hostId === form.spawnHostId)?.label ?? form.spawnHostId}`
                      : 'No host chosen. Pick the host the folder lives on.'}
                  </p>
                  {folderBrowse ? (
                    <div className="folder-browser" data-testid="job-folder-browser">
                      {browseListing?.dir ? (
                        <p className="field-hint mono" data-testid="job-folder-browser-dir">
                          {browseListing.dir}
                        </p>
                      ) : null}
                      {browseListing?.dir ? (
                        <button
                          type="button"
                          data-testid="job-folder-browser-up"
                          onClick={() => {
                            const parent = browseListing.parent;
                            setBrowseDir(parent);
                            if (parent) setForm((f) => ({ ...f, spawnFolder: parent }));
                          }}
                        >
                          Up
                        </button>
                      ) : null}
                      {browseLoading ? (
                        <p className="field-hint">Loading…</p>
                      ) : browseError ? (
                        <p className="error" data-testid="job-folder-browser-error">
                          {(browseError as Error).message}
                        </p>
                      ) : (browseListing?.entries.length ?? 0) === 0 ? (
                        <p className="field-hint">No subfolders.</p>
                      ) : (
                        <ul data-testid="job-folder-browser-list">
                          {browseListing?.entries.map((entry) => (
                            <li key={entry.path}>
                              <button
                                type="button"
                                data-testid="job-folder-browser-entry"
                                onClick={() => {
                                  setBrowseDir(entry.path);
                                  setForm((f) => ({ ...f, spawnFolder: entry.path }));
                                }}
                              >
                                {entry.name}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="field-hint" data-testid="job-folder-browser-chosen">
                        {form.spawnFolder ? `Selected: ${form.spawnFolder}` : 'Pick a folder.'}
                      </p>
                    </div>
                  ) : null}
                  {folderIsAdHoc ? (
                    <input
                      value={form.spawnFolder}
                      onChange={(e) => {
                        const next = e.target.value;
                        setForm((f) => ({ ...f, spawnFolder: next }));
                      }}
                      data-testid="job-spawn-folder-custom"
                      placeholder="/home/tom/projects/example"
                      aria-label="custom folder path"
                      list="job-spawn-folder-suggestions"
                    />
                  ) : null}
                  {folderIsAdHoc ? (
                    <datalist
                      id="job-spawn-folder-suggestions"
                      data-testid="job-spawn-folder-suggestions"
                    >
                      {(customBrowse?.entries ?? []).map((e) => (
                        <option key={e.path} value={e.path} />
                      ))}
                    </datalist>
                  ) : null}
                </label>
                {modelField()}
                {accountField()}
                <p className="field-hint" data-testid="action-payload-hint">
                  Provide a Skill, a Prompt, or both (the Skill runs with the Prompt as its input).
                </p>
                {skillField(
                  form.spawnSkill,
                  (v) => setForm((f) => ({ ...f, spawnSkill: v })),
                  'job-spawn-skill',
                )}
                {hasTriggerPayload ? (
                  <Toggle
                    checked={form.includePayload}
                    onChange={(next) => setForm((f) => ({ ...f, includePayload: next }))}
                    label="Include trigger payload in prompt"
                    testid="job-include-payload"
                  />
                ) : null}
                <div className="field-group">
                  Prompt
                  <PromptEditor
                    value={form.spawnPrompt}
                    onChange={(next) => setForm((f) => ({ ...f, spawnPrompt: next }))}
                    testid="job-spawn-prompt"
                  />
                </div>
                <label>
                  Goal
                  <textarea
                    rows={2}
                    value={form.spawnGoal}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, spawnGoal: next }));
                    }}
                    data-testid="job-spawn-goal"
                  />
                </label>
                <label>
                  Loop every
                  <input
                    value={form.spawnLoopEvery}
                    placeholder="10m"
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, spawnLoopEvery: next }));
                    }}
                    data-testid="job-spawn-loop-every"
                  />
                </label>
                <label>
                  Loop prompt
                  <textarea
                    rows={2}
                    value={form.spawnLoopMessage}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, spawnLoopMessage: next }));
                    }}
                    data-testid="job-spawn-loop-message"
                  />
                </label>
                <label>
                  Deduplication key
                  <input
                    value={form.ensureKey}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({
                        ...f,
                        ensureKey: next,
                        actionType: next.trim() !== '' ? 'continue' : 'spawn',
                      }));
                    }}
                    data-testid="job-ensure-key"
                    placeholder="{{payload.event_data.id}}"
                  />
                  <p className="field-hint" data-testid="job-ensure-key-hint">
                    Mustache template on the fire's payload. One chat per key, reused on later
                    fires. Empty means a new chat each fire.
                  </p>
                </label>
                {form.actionType === 'continue' ? (
                  <Toggle
                    checked={form.shareKey}
                    onChange={(next) => setForm((f) => ({ ...f, shareKey: next }))}
                    label="Share chat with other jobs using the same key"
                    testid="job-share-key"
                  />
                ) : null}
                {form.actionType === 'spawn' ? (
                  <label>
                    Permission mode
                    <select
                      value={form.spawnPermissionMode}
                      onChange={(e) => {
                        const next = e.target.value;
                        setForm((f) => ({
                          ...f,
                          spawnPermissionMode: next as PermissionMode,
                        }));
                      }}
                      data-testid="job-spawn-permission-mode"
                    >
                      {/* The SDK's own mode names (spec/02 § Permission
                            mode), read out in sentence case — this value is
                            stamped onto the chat the job spawns and passed
                            through verbatim. */}
                      {PERMISSION_MODES.filter(
                        (m) =>
                          form.spawnModel === '' || permissionModesFor(form.spawnModel).includes(m),
                      ).map((m) => (
                        <option key={m} value={m}>
                          {permissionModeLabel(m)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <Toggle
                  checked={form.spawnHidden}
                  onChange={(next) => setForm((f) => ({ ...f, spawnHidden: next }))}
                  label="Hide chat from sidebar"
                  testid="job-spawn-hidden"
                />
                <Toggle
                  checked={form.spawnNotifyOnComplete}
                  onChange={(next) => setForm((f) => ({ ...f, spawnNotifyOnComplete: next }))}
                  label="Notify when job completes"
                  testid="job-spawn-notify-on-complete"
                />
              </>
            ) : (
              <>
                <label>
                  Recipient chat
                  <select
                    value={form.messageChatId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm((f) => ({ ...f, messageChatId: next }));
                    }}
                    data-testid="job-message-chat"
                    required
                  >
                    <option value="">— pick a chat —</option>
                    <optgroup label="Pinned">{pinnedChats.map(recipientOption)}</optgroup>
                    <optgroup label="Other chats">{otherChats.map(recipientOption)}</optgroup>
                  </select>
                </label>
                <p className="field-hint" data-testid="action-payload-hint">
                  Provide a Skill, a Prompt, or both (the Skill runs with the Prompt as its input).
                </p>
                {skillField(
                  form.messageSkill,
                  (v) => setForm((f) => ({ ...f, messageSkill: v })),
                  'job-message-skill',
                )}
                {hasTriggerPayload ? (
                  <Toggle
                    checked={form.includePayload}
                    onChange={(next) => setForm((f) => ({ ...f, includePayload: next }))}
                    label="Include trigger payload in prompt"
                    testid="job-include-payload"
                  />
                ) : null}
                <div className="field-group">
                  Prompt
                  <PromptEditor
                    value={form.messagePrompt}
                    onChange={(next) => setForm((f) => ({ ...f, messagePrompt: next }))}
                    testid="job-message-prompt"
                  />
                </div>
              </>
            )}
            {/* No Enabled checkbox: a job is created enabled. Enable/disable an
                existing job from the per-row toggle on the Jobs list. */}
          </>
        </section>

        {/* The autonomy prompt (spec/08 § Autonomy prompt). The account-wide
            prompt is edited once in Settings → Jobs; a job only shows it here
            under a collapsed "Advanced", where it can be overridden for this
            job alone. Opens by itself when the job already carries an
            override, so a customised job never hides its own text. The toggle
            switches the box between read-only (showing the account prompt) and
            editable; there is no "off" state. */}
        <details
          className="form-group"
          data-testid="group-autonomy-prompt"
          open={autonomyOpen}
          onToggle={(e) => setAutonomyOpen(e.currentTarget.open)}
        >
          <summary className="form-group-title" data-testid="job-advanced-toggle">
            Advanced
          </summary>
          <Toggle
            checked={form.autonomyPromptCustom}
            onChange={(on) =>
              setForm((f) => ({
                ...f,
                autonomyPromptCustom: on,
                // Starting an override from the account prompt (rather than
                // blank) makes this an EDIT of it — ticking back off and on
                // keeps whatever was typed, same as `gateCommand`.
                ...(on && f.autonomyPromptText === ''
                  ? { autonomyPromptText: accountAutonomyPrompt }
                  : {}),
              }))
            }
            label="Override autonomy prompt for this job"
            testid="job-autonomy-prompt-custom"
          />
          <textarea
            value={form.autonomyPromptCustom ? form.autonomyPromptText : accountAutonomyPrompt}
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) => ({ ...f, autonomyPromptText: next }));
            }}
            disabled={!form.autonomyPromptCustom}
            data-testid="job-autonomy-prompt-text"
            rows={2}
          />
        </details>

        <div className="form-actions">
          {/* Dead while its own request is in flight, like Run now beside it.
              Both the click and `⌘↵` reach `handleSubmit`, and without this a
              second press before the POST returns creates the job twice — the
              navigate() that ends the first one only happens on success. */}
          <button
            type="submit"
            className="primary-btn"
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
              className="secondary-btn"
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
              className="danger-btn"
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
      {/* The gate's queue (spec/08 § Concurrency). Only a job WITH a limit
          has one: without a limit every fire goes out the moment it arrives,
          so the panel would be permanently empty and say nothing. */}
      {!isNew &&
      data &&
      ((data as Job).concurrency !== undefined || (data as Job).queueing?.mode === 'queue') ? (
        <JobQueuePanel job={data as Job} />
      ) : null}
      {!isNew && data ? <RecentRunsPanel job={data as Job} /> : null}
    </main>
  );
}

/**
 * What the job is running right now and what is waiting behind its limit
 * (spec/08 § Concurrency). The runs panel below is history; this is the live
 * backlog, so it polls faster — a queue read half a minute late is a queue you
 * cannot watch drain.
 */
function JobQueuePanel({ job }: { job: Job }): JSX.Element {
  const { data, error } = useQuery({
    queryKey: ['job-queue', job.id],
    queryFn: () => api.jobQueue(job.id),
    refetchInterval: 5_000,
  });
  const limit = data?.concurrency ?? job.concurrency ?? null;
  return (
    <section className="recent-runs job-queue route-card" data-testid="job-queue">
      <div className="recent-runs-head">
        <h3>Queue</h3>
        {limit !== null ? (
          <span className="job-queue-limit" data-testid="job-queue-limit">
            {limit} at a time
          </span>
        ) : null}
      </div>
      {error ? (
        <p className="error">failed to load queue: {(error as Error).message}</p>
      ) : !data || (data.inFlight.length === 0 && data.queued.length === 0) ? (
        <p className="empty">Nothing running or queued.</p>
      ) : (
        <ul onKeyDown={(e) => runListKeyDown(e, job.id)}>
          {data.inFlight.map((e) => (
            <li key={`f-${e.chatId}-${e.localId}`} data-testid="job-queue-running">
              <span>{formatDateTime(e.startedAt)}</span>
              <span className="status status-running">running</span>
              <RunChatLink jobId={job.id} chatId={e.chatId} />
            </li>
          ))}
          {data.queued.map((e) => (
            <li key={`q-${e.fireId}`} data-testid="job-queue-waiting">
              <span>{formatDateTime(e.queuedAt)}</span>
              <span className="status status-queued">waiting</span>
              {/* No chat link: a queued fire has not been sent, so the chat it
                  names does not exist yet and the link would dead-end. */}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** How many runs the panel asks for first, and how many each "Show more" adds. */
const RUNS_PAGE = 25;
/** The server's own ceiling (`/api/jobs/:id/runs` clamps to 200). */
const RUNS_MAX = 200;

/**
 * A fire the job's own filter turned away. On a Todoist-triggered job these are
 * almost all of them — every unrelated task edit in the account is a fire — so
 * five rows of `filter-rejected` was the whole panel, and the run you came to
 * look at was never on screen (the user, Patch Updates — "recent runs should filter
 * out rejected by default (add toggle). it should show everything (paginated if
 * necessary)").
 *
 * `filter-error` is deliberately NOT one of these: the filter THREW, which is a
 * fault to see, not a decision to hide.
 */
function isRejectedRun(status: string): boolean {
  // `gate-held` belongs here for exactly the same reason (spec/08 § Gate): on a
  // watcher that fires every five minutes, nearly every row is a hold, and a
  // panel that is 280 holds deep is a panel in which the launch you came to find
  // is not on screen. Hidden is not buried — the toggle is COUNTED, so the count
  // itself says the gate is alive and deciding, and one click shows every hold
  // with the reason it gave.
  //
  // `gate-error` is deliberately NOT one of these, for the same reason
  // `filter-error` is not: the gate BROKE. That is the one thing about a watcher
  // that must never need a click to notice.
  return status === 'filter-rejected' || status === 'gate-held';
}

function RecentRunsPanel({ job }: { job: Job }): JSX.Element {
  const [limit, setLimit] = useState(RUNS_PAGE);
  const [showRejected, setShowRejected] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['job-runs', job.id, limit],
    queryFn: () => api.jobRuns(job.id, limit),
    refetchInterval: 30_000,
    // Growing the page re-runs the query; without this the list empties back to
    // "No runs yet." for the round trip, which reads as the history vanishing.
    placeholderData: keepPreviousData,
  });
  const runs = data?.runs ?? [];
  const rejected = runs.filter((r) => isRejectedRun(r.status)).length;
  // A gate's holds and a filter's rejections are both fires turned away, but a
  // reader wants different words for them: "held" is what a watcher DOES all day
  // and is the count that proves it is alive, where "rejected" is the noise of a
  // busy Todoist account. Whichever kind this job actually has, name it.
  const heldWord = runs.some((r) => r.status === 'gate-held') ? 'held' : 'rejected';
  const visible = showRejected ? runs : runs.filter((r) => !isRejectedRun(r.status));
  // A full page back means the log probably has more behind it. At the server's
  // ceiling there is nothing left to ask for.
  const more = runs.length >= limit && limit < RUNS_MAX;
  const chatId = jobChatId(job, data?.runs?.[0]?.action?.chatId);
  return (
    <section className="recent-runs route-card" data-testid="recent-runs">
      <div className="recent-runs-head">
        <h3>Recent runs</h3>
        {rejected > 0 ? (
          <button
            type="button"
            className="recent-runs-toggle"
            data-testid="recent-runs-rejected-toggle"
            aria-pressed={showRejected}
            onClick={() => setShowRejected((v) => !v)}
          >
            {showRejected ? `Hide ${heldWord}` : `Show ${rejected} ${heldWord}`}
          </button>
        ) : null}
        {chatId ? (
          <Link to={`/chats/${chatId}`} className="job-chat-link" data-testid="recent-runs-chat">
            Open chat
          </Link>
        ) : null}
      </div>
      {error ? (
        <p className="error">Couldn't load runs: {(error as Error).message}</p>
      ) : runs.length === 0 ? (
        <p className="empty">No runs yet.</p>
      ) : visible.length === 0 ? (
        // Not the same as "no runs": every one of them was turned away by the
        // filter, and saying so is the answer to "why is nothing happening?".
        <p className="empty" data-testid="recent-runs-all-rejected">
          {heldWord === 'held'
            ? 'Every fire was held by the gate — which is a gate doing its job. Show them to see why.'
            : 'Every run was rejected by the filter.'}
        </p>
      ) : (
        <ul onKeyDown={(e) => runListKeyDown(e, job.id)}>
          {visible.map((r, i) => (
            <RunRow key={`${r.ts}-${i}`} run={r} jobId={job.id} />
          ))}
        </ul>
      )}
      {more ? (
        <button
          type="button"
          className="recent-runs-more"
          data-testid="recent-runs-more"
          onClick={() => setLimit((n) => Math.min(RUNS_MAX, n + RUNS_PAGE))}
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}

/** One row of `api.jobRuns`. */
type JobRun = Awaited<ReturnType<typeof api.jobRuns>>['runs'][number];

/**
 * A run's "open chat" link (spec/14 § Panes and tabs § Opening things — runs
 * open beside the job). A plain click opens the run's chat in the pane to the
 * right of the job instead of navigating away, so the list stays in view;
 * a middle click is a new tab, and a modified click or the browser's own
 * context menu keep the anchor's href (new window / new tab).
 */
function RunChatLink({ jobId, chatId }: { jobId: string; chatId: string }): JSX.Element {
  return (
    <Link
      className="run-chat-link"
      to={`/chats/${chatId}`}
      data-chat-id={chatId}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openChatBeside({ kind: 'page', page: 'job', jobId }, chatId);
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        openChatInNewTab(chatId);
      }}
    >
      open chat
    </Link>
  );
}

/**
 * ↑/↓ in a runs list steps to the previous/next run that has a chat, moving
 * focus and updating the chat pane beside the job to it.
 */
function runListKeyDown(e: ReactKeyboardEvent<HTMLElement>, jobId: string): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const links = Array.from(e.currentTarget.querySelectorAll<HTMLAnchorElement>('a.run-chat-link'));
  const row = (e.target as HTMLElement).closest('li');
  const at = links.findIndex((a) => a.closest('li') === row);
  if (at === -1) return;
  const next = links[at + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
  openChatBeside({ kind: 'page', page: 'job', jobId }, next.dataset['chatId'] ?? '');
}

/** The instant a date input stands for: the loaded one, if the input still shows it untouched. */
function dateInstant(inputValue: string, loadedIso: string | null): string | null {
  if (loadedIso !== null && inputValue === isoToLocalInputValue(loadedIso)) return loadedIso;
  return localInputValueToIso(inputValue);
}

/**
 * One fire in the Recent runs list.
 *
 * A `script` fire needs more than a status word, and is the reason this is a
 * component rather than a `<li>` inline. Those jobs are GATES: they fire on a
 * tight cron, decide whether there is work, and mostly decide there is not —
 * so an honest run of held fires and a gate that broke three days ago produce
 * the same row, `ok` after `ok` after `ok`, and "why has nothing happened?"
 * has no answer anywhere in the app (the user — "i cant actually dig into when the
 * job gets launched because its in code"). The exit code and output tail were
 * already being recorded; they were simply never rendered.
 *
 * So a script row shows the gate's VERDICT — its last printed line, per the
 * stdout contract on `ScriptAction` — with the rest of the output behind an
 * expander, and links the chat the fire announced. Which makes the two
 * outcomes tell themselves apart at a glance: a launch has a chat link.
 */
function RunRow({ run, jobId }: { run: JobRun; jobId: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  // A notification links here with `?run=<ts>`: scroll that fire into view and mark it.
  const [params] = useSearchParams();
  const linked = params.get('run') === String(run.ts);
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (linked) rowRef.current?.scrollIntoView({ block: 'center' });
  }, [linked]);
  const output = run.action?.output ?? '';
  const verdict = scriptVerdictLine(output);
  // Only a script fire has an exit code, and only a non-zero one is worth the
  // space: `exit 0` on every held fire is the noise this row exists to cut.
  // `null` is a real value — the command was killed before it could report one.
  const code = run.action?.exitCode;
  const badCode = code !== undefined && code !== 0;
  // Worth expanding only when there is more than the headline already on screen.
  const hasMore = output.length > 0 && output.trim() !== verdict;
  return (
    <li className={linked ? 'run-row run-row-linked' : 'run-row'} ref={rowRef} data-linked={linked}>
      <div className="run-row-head">
        <span>{formatDateTime(run.ts)}</span>
        <span className={`status status-${run.status}`}>{run.status}</span>
        {badCode ? (
          <span className="run-exit" data-testid="run-exit">
            {code === null ? 'killed' : `exit ${code}`}
          </span>
        ) : null}
        {run.action?.chatId ? <RunChatLink jobId={jobId} chatId={run.action.chatId} /> : null}
        {run.error ? <span className="run-error">{run.error}</span> : null}
        {hasMore ? (
          <button
            type="button"
            className="run-output-toggle"
            data-testid="run-output-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'less' : 'output'}
          </button>
        ) : null}
      </div>
      {verdict !== null ? (
        <p className="run-verdict" data-testid="run-verdict">
          {verdict}
        </p>
      ) : null}
      {open ? (
        <pre className="run-output" data-testid="run-output">
          {output}
        </pre>
      ) : null}
    </li>
  );
}

function jobToForm(job: Job): FormState {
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
    f.spawnGoal = job.action.goal ?? '';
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

function formToBody(form: FormState): Omit<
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

  let action: JobAction;
  if (form.actionType === 'spawn' || form.actionType === 'continue') {
    // spawn (fresh chat each fire) and ensure (one durable chat) share shape.
    action = {
      type: form.actionType,
      hostId: form.spawnHostId,
      folder: form.spawnFolder,
      ...(form.spawnPrompt ? { prompt: form.spawnPrompt } : {}),
      // Creation-time chat goal (spec/08 ## Action); absent when empty.
      ...(form.spawnGoal.trim() ? { goal: form.spawnGoal.trim() } : {}),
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
