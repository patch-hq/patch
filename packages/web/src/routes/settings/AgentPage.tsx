// Settings → Agent: what a new chat starts with, how questions expire, and the
// layers Patch adds on top of bare Claude Code.
//
// Every row is a shared setting (spec/01 § Settings): written to the server,
// which sends it to every host. A row settles on the server's answer.

import type { JSX } from 'react';
import { useState } from 'react';
import {
  QUESTION_EXPIRY_SECONDS_MAX,
  QUESTION_EXPIRY_SECONDS_MIN,
  DEFAULT_PROVIDER_ID,
  DEFAULT_LINK_SUMMARY_PROMPT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
  HARNESS_PERMISSION_MODES,
  LIMIT_BEHAVIOUR_LABELS,
  LimitBehaviour,
  PROVIDERS,
  type PermissionMode,
  permissionModeOptionLabel,
  errorCopy,
} from '@patch/wire';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Toggle } from '../../components/Toggle.js';
import { PERMISSION_MODES } from '../../components/Composer.js';
import { permissionModeLabel } from '../../lib/permissionModeLabel.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutLabel } from '../../lib/shortcuts.js';
import { patchShared } from './sharedWrite.js';
import { useModelOptions } from './modelOptions.js';
import { Group, Pills, Row, SettingsPage } from './ui.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '@patch/wire/jobs';
import { PromptRow } from './PromptRow.js';
import { PositiveNumberInput } from './PositiveNumberInput.js';

type Verbosity = 'off' | 'summary' | 'full';
const VERBOSITY: readonly Verbosity[] = ['off', 'summary', 'full'];

export function AgentPage(): JSX.Element {
  return (
    <SettingsPage
      title="Agent"
      intro="What every new chat starts with, and how agents ask, wait and carry on."
      testid="settings-agent"
    >
      <Group label="Defaults" testid="settings-default-model">
        <DefaultModelRow />
        <PermissionModeRow />
        {PROVIDERS.filter((p) => p.id !== DEFAULT_PROVIDER_ID).map((p) => (
          <ProviderPermissionModeRow key={p.id} id={p.id} label={p.label} />
        ))}
      </Group>
      <QuestionsGroup />
      <ChatsGroup />
      <BackgroundTasksGroup />
      <JobsGroup />
      <LinkSummaryGroup />
      <LayersGroup />
    </SettingsPage>
  );
}

/**
 * The account's default model (spec/02 § Agent backends, spec/14 § `/settings`).
 *
 * The model EVERY new chat starts on — opened from a surface, fired by a job, or
 * started on a host — unless it names its own. One decision, in one place.
 *
 * It used to resolve through each HOST's last-used model: whatever the last chat
 * on that host happened to pick. So one throwaway cheap-model chat silently
 * moved every later model-less spawn onto it, unattended jobs included, through
 * deploys and purchases, until someone happened to pick something else.
 */
function DefaultModelRow(): JSX.Element {
  const value = usePreferencesStore((s) => s.preferences.defaultModel);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const { options, problem } = useModelOptions(value);
  return (
    <Row
      title="Model for new chats"
      sub={
        problem ? (
          <span
            data-testid={
              problem.kind === 'no-host' ? 'default-model-no-host' : 'default-model-error'
            }
          >
            {problem.text}
          </span>
        ) : undefined
      }
    >
      <select
        id="default-model"
        aria-label="Model for new chats"
        value={value}
        disabled={!loaded}
        data-testid="default-model"
        onChange={(e) => {
          void update({ defaultModel: e.target.value }).catch((err: Error) =>
            pushError(errorCopy.title('settingsNotSaved'), { detail: err.message }),
          );
        }}
      >
        {options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * The mode new chats are stamped with (spec/02 § Permission mode) — a change
 * here never reaches back into a chat already running.
 *
 * Each option is named by what it does, not by one provider's vocabulary, and
 * says which providers can run it where that is not all of them.
 */
function PermissionModeRow(): JSX.Element {
  const value = usePreferencesStore((s) => s.preferences.permissionModeDefault);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Row title="Permission mode" testid="permission-default-row">
      <select
        aria-label="Permission mode"
        data-testid="permission-default"
        value={value}
        disabled={!loaded}
        onChange={(e) =>
          void patchShared('permission mode', {
            permissionModeDefault: e.target.value as PermissionMode,
          })
        }
      >
        {PERMISSION_MODES.map((m) => (
          <option key={m} value={m}>
            {permissionModeOptionLabel(
              m,
              PROVIDERS.map((p) => p.id),
            )}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * A provider's own default mode (spec/02 § Permission mode), for a provider
 * that cannot run the account default. Until one is chosen it shows what a new
 * chat on it is stamped with: the account default where the provider can run
 * it, else `default`.
 */
function ProviderPermissionModeRow({ id, label }: { id: string; label: string }): JSX.Element {
  const account = usePreferencesStore((s) => s.preferences.permissionModeDefault);
  const own = usePreferencesStore((s) => s.preferences.providerPermissionDefaults[id]);
  const loaded = usePreferencesStore((s) => s.loaded);
  const modes = (HARNESS_PERMISSION_MODES as Record<string, readonly PermissionMode[]>)[id] ?? [];
  const value = own ?? (modes.includes(account) ? account : 'default');
  return (
    <Row title={`Permission mode (${label})`} testid={`permission-default-${id}-row`}>
      <select
        aria-label={`Permission mode (${label})`}
        data-testid={`permission-default-${id}`}
        value={value}
        disabled={!loaded}
        onChange={(e) =>
          void patchShared('permission mode', {
            providerPermissionDefaults: {
              ...usePreferencesStore.getState().preferences.providerPermissionDefaults,
              [id]: e.target.value as PermissionMode,
            },
          })
        }
      >
        {PERMISSION_MODES.filter((m) => modes.includes(m)).map((m) => (
          <option key={m} value={m}>
            {permissionModeLabel(m)}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * Whether an unanswered question expires, and the window it gets (spec/02 §
 * Questions are not approvals).
 */
function QuestionsGroup(): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const questionExpiry = usePreferencesStore((s) => s.preferences.questionExpiry);
  const questionExpirySeconds = usePreferencesStore((s) => s.preferences.questionExpirySeconds);
  const loaded = usePreferencesStore((s) => s.loaded);

  function setSeconds(raw: string): void {
    const n = parseInt(raw, 10);
    if (
      isNaN(n) ||
      !Number.isInteger(n) ||
      n < QUESTION_EXPIRY_SECONDS_MIN ||
      n > QUESTION_EXPIRY_SECONDS_MAX
    ) {
      // Said here rather than sent and refused: a silently-ignored keystroke
      // would leave the field showing a number no host is running.
      pushError(errorCopy.title('invalidValue'), {
        detail: `Question timeout: ${QUESTION_EXPIRY_SECONDS_MIN}–${QUESTION_EXPIRY_SECONDS_MAX} seconds`,
      });
      return;
    }
    if (n === questionExpirySeconds) return;
    void patchShared('question timeout', { questionExpirySeconds: n });
  }

  return (
    <Group label="Questions" testid="question-expiry">
      <Row title="Expire unanswered questions">
        <Toggle
          checked={questionExpiry}
          disabled={!loaded}
          onChange={() => void patchShared('question expiry', { questionExpiry: !questionExpiry })}
          testid="question-expiry-toggle"
        />
      </Row>
      <Row title="Expire after">
        <input
          type="number"
          className="set-num"
          aria-label="Expire after (seconds)"
          min={QUESTION_EXPIRY_SECONDS_MIN}
          max={QUESTION_EXPIRY_SECONDS_MAX}
          // Keyed on the committed value so a fresh answer re-seeds the field.
          key={questionExpirySeconds}
          defaultValue={questionExpirySeconds}
          data-testid="question-expiry-seconds"
          onBlur={(e) => setSeconds(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setSeconds((e.target as HTMLInputElement).value);
          }}
        />
        <span className="set-unit">s</span>
      </Row>
      <QuestionExpiredPromptRow />
    </Group>
  );
}

function QuestionExpiredPromptRow(): JSX.Element {
  const current = usePreferencesStore((s) => s.preferences.questionExpiredPrompt);
  return (
    <PromptRow
      id="question-expired"
      title="When a question times out"
      sub="What the agent is told when nobody answers. {seconds} is the wait."
      defaultText={DEFAULT_QUESTION_EXPIRED_PROMPT}
      current={current}
      onSave={(text) => patchShared('question timeout prompt', { questionExpiredPrompt: text })}
      onDefault={() =>
        patchShared('question timeout prompt', {
          questionExpiredPrompt: DEFAULT_QUESTION_EXPIRED_PROMPT,
        })
      }
    />
  );
}

/** How an agent is nudged while its background task runs (spec/02 § Background tasks). */
function BackgroundTasksGroup(): JSX.Element {
  const p = usePreferencesStore((s) => s.preferences);
  return (
    <Group label="Background tasks" testid="settings-background-tasks">
      <Row title="Check in every">
        <PositiveNumberInput
          integer
          ariaLabel="Minutes between background task check-ins"
          value={p.watchCheckInMinutes}
          testid="watch-check-in-minutes"
          onCommit={(next) => void patchShared('check-in interval', { watchCheckInMinutes: next })}
        />
        <span className="set-unit">minutes</span>
      </Row>
      <PromptRow
        id="watch-check-in"
        title="Check-in message"
        sub="Sent to the agent while its task runs. {description}, {running}, {lastOutput} and {taskId} are filled in."
        defaultText={DEFAULT_WATCH_CHECK_IN_PROMPT}
        current={p.watchCheckInPrompt}
        onSave={(text) => patchShared('check-in prompt', { watchCheckInPrompt: text })}
        onDefault={() =>
          patchShared('check-in prompt', { watchCheckInPrompt: DEFAULT_WATCH_CHECK_IN_PROMPT })
        }
      />
    </Group>
  );
}

/** What starts every job's first message (spec/08 § Autonomy prompt). */
function JobsGroup(): JSX.Element {
  const current = usePreferencesStore((s) => s.preferences.jobAutonomyPrompt);
  return (
    <Group label="Jobs" testid="settings-jobs">
      <PromptRow
        id="job-autonomy"
        title="How jobs work on their own"
        sub="Starts every job's first message, unless the job has its own."
        defaultText={DEFAULT_JOB_AUTONOMY_PROMPT}
        current={current}
        onSave={(text) => patchShared('autonomy prompt', { jobAutonomyPrompt: text })}
        onDefault={() =>
          patchShared('autonomy prompt', { jobAutonomyPrompt: DEFAULT_JOB_AUTONOMY_PROMPT })
        }
      />
    </Group>
  );
}

/** The prompt the Summarise button beside a message link runs with. */
function LinkSummaryGroup(): JSX.Element {
  const prompt = usePreferencesStore((s) => s.preferences.linkSummaryPrompt);
  return (
    <Group label="Link summaries" testid="settings-link-summary">
      <PromptRow
        id="link-summary"
        title="Summarise prompt"
        sub="What the Summarise button beside a link in a message runs with."
        defaultText={DEFAULT_LINK_SUMMARY_PROMPT}
        current={prompt}
        onSave={(text) => patchShared('link summary prompt', { linkSummaryPrompt: text })}
        onDefault={() =>
          patchShared('link summary prompt', { linkSummaryPrompt: DEFAULT_LINK_SUMMARY_PROMPT })
        }
      />
    </Group>
  );
}

/** Account-wide chat preferences. */
function ChatsGroup(): JSX.Element {
  const preferences = usePreferencesStore((s) => s.preferences);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const write = (patch: Parameters<typeof update>[0]): void => {
    void update(patch).catch((e: Error) =>
      pushError(errorCopy.title('settingsNotSaved'), { detail: e.message }),
    );
  };
  return (
    <Group label="Chats" testid="settings-transcript">
      {/* spec/10 § Limits — what a turn does after it pauses on a temporary
          limit. Out of credit and signed out always wait for the user. */}
      <Row title="When a turn hits a usage limit" testid="limit-behaviour">
        <select
          aria-label="When a turn hits a usage limit"
          value={preferences.limitBehaviour}
          disabled={!loaded}
          data-testid="limit-behaviour-select"
          onChange={(e) => write({ limitBehaviour: LimitBehaviour.parse(e.target.value) })}
        >
          {LimitBehaviour.options.map((b) => (
            <option key={b} value={b}>
              {LIMIT_BEHAVIOUR_LABELS[b]}
            </option>
          ))}
        </select>
      </Row>
      {/* spec/12 § Continue — a turn cut off by its machine going down waits for
          Continue unless this is on. */}
      <Row title="Continue interrupted turns automatically">
        <Toggle
          checked={preferences.autoContinueInterrupted}
          disabled={!loaded}
          onChange={(next) => write({ autoContinueInterrupted: next })}
          testid="auto-continue-interrupted"
        />
      </Row>
      {/* Default expand state a chat's provider-level context panel opens with
          (spec/02-host.md § Provider-level context). Does not touch Patch's
          own `<system-reminder>` disclosures, which stay collapsed regardless. */}
      <Row title="Provider-level context">
        <Pills
          label="Provider-level context"
          options={VERBOSITY}
          value={preferences.providerContextVerbosity}
          disabled={!loaded}
          testid="provider-context-verbosity"
          onChange={(next) => write({ providerContextVerbosity: next })}
        />
      </Row>
    </Group>
  );
}

/**
 * The layers Patch adds on top of bare Claude Code (spec/14 § Agent behavior),
 * each opened in an editor from its row.
 */
function LayersGroup(): JSX.Element {
  const preferences = usePreferencesStore((s) => s.preferences);
  // The built-in tools guidance is the host's own text; any host that has
  // reported can show it. A default nobody can read is a hidden directive
  // (`principles.md § No system-prompt injection`), so the row shows it.
  const toolsDefault = usePresenceStore(
    (s) =>
      Object.values(s.hosts).find((h) => h.host?.harnessToolsPromptDefault !== undefined)?.host
        ?.harnessToolsPromptDefault ?? '',
  );
  return (
    <Group label="Added to Claude Code" testid="harness-config">
      <PromptRow
        id="tools"
        title="Patch tools guidance"
        sub="How agents are told to use Patch's own tools. Empty turns it off."
        defaultText={toolsDefault}
        current={preferences.harnessToolsPrompt ?? toolsDefault}
        onSave={(text) => patchShared('tools prompt', { harnessToolsPrompt: text })}
        onDefault={() => patchShared('tools prompt', { harnessToolsPrompt: null })}
        allowEmpty
        emptyLabel="Off: agents get no guidance on Patch's tools."
      />
      <PromptRow
        id="system"
        title="System prompt"
        sub="Replaces Claude Code's own system prompt in every chat. Default leaves it alone."
        defaultText=""
        current={preferences.harnessSystemPrompt}
        onSave={(text) => patchShared('system prompt', { harnessSystemPrompt: text })}
        onDefault={() => patchShared('system prompt', { harnessSystemPrompt: '' })}
        emptyLabel="Claude Code's own system prompt."
      />
    </Group>
  );
}

/** A row whose Edit button opens a text editor under it: Save, Cancel, ⌘↵. */
export function LayerEditor({
  title,
  sub,
  initial,
  testid,
  placeholder,
  onSave,
  onReset,
}: {
  title: string;
  sub: string;
  initial: string;
  testid: string;
  placeholder: string;
  onSave: (text: string) => Promise<boolean>;
  onReset?: () => Promise<boolean>;
}): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const save = (): void => {
    if (draft === null) return;
    void onSave(draft).then((ok) => {
      if (ok) setDraft(null);
    });
  };
  return (
    <div className={`set-row${draft === null ? '' : ' stack'}`} data-testid={`${testid}-row`}>
      <div className="set-row-head">
        <div className="set-row-text">
          <span className="set-row-title">{title}</span>
          <span className="set-sub" data-testid={`${testid}-state`}>
            {sub}
          </span>
        </div>
        {draft === null ? (
          <button
            type="button"
            className="set-btn"
            data-testid={`${testid}-edit`}
            onClick={() => setDraft(initial)}
          >
            Edit
          </button>
        ) : null}
      </div>
      {draft !== null ? (
        <>
          <textarea
            aria-label={title}
            data-testid={testid}
            value={draft}
            rows={10}
            placeholder={placeholder}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // spec/14 § Keyboard shortcuts — `⌘↵` commits the field.
              if (!isSubmitChord(e)) return;
              e.preventDefault();
              save();
            }}
          />
          <div className="set-actions">
            {onReset ? (
              <button
                type="button"
                className="set-btn ghost"
                data-testid={`${testid}-reset`}
                onClick={() => {
                  void onReset().then((ok) => {
                    if (ok) setDraft(null);
                  });
                }}
              >
                Reset to default
              </button>
            ) : null}
            <button
              type="button"
              className="set-btn ghost"
              onClick={() => setDraft(null)}
              data-testid={`${testid}-cancel`}
            >
              Cancel
            </button>
            <button
              type="button"
              className="set-btn primary"
              data-testid={`${testid}-save`}
              title={shortcutLabel('⌘↵')}
              onClick={save}
            >
              Save
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
