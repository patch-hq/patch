import type { JSX } from 'react';
import { goalEditorReduce, permissionModesFor } from '@patch/wire';
import { GoalEditor } from '../../components/goal/GoalEditor.js';
import type { PermissionMode } from '@patch/wire';
import { PromptEditor } from '../../components/PromptEditor.js';
import { Toggle } from '../../components/Toggle.js';
import { PERMISSION_MODES } from '../../lib/approvalModes.js';
import { permissionModeLabel } from '../../lib/permissionModeLabel.js';
import { HostFolderPicker } from './HostFolderPicker.js';
import { hasTriggerPayload, type SectionProps } from './jobForm.js';
import { AccountField, ModelField } from './ModelFields.js';
import { SkillField } from './SkillField.js';

/** The action that creates (or continues) a chat. */
export function SpawnFields({ form, setForm }: SectionProps): JSX.Element {
  return (
    <>
      <HostFolderPicker form={form} setForm={setForm} />
      <ModelField form={form} setForm={setForm} />
      <AccountField form={form} setForm={setForm} />
      <p className="field-hint" data-testid="action-payload-hint">
        Provide a Skill, a Prompt, or both (the Skill runs with the Prompt as its input).
      </p>
      <SkillField
        value={form.spawnSkill}
        onChange={(v) => setForm((f) => ({ ...f, spawnSkill: v }))}
        testid="job-spawn-skill"
        folder={form.spawnFolder}
        hostId={form.spawnHostId}
        needs="— pick a folder first —"
      />
      {hasTriggerPayload(form) ? (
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
      <div className="field-group" data-testid="job-spawn-goal">
        Goal
        <GoalEditor
          state={form.spawnGoals}
          dispatch={(action) =>
            setForm((f) => ({ ...f, spawnGoals: goalEditorReduce(f.spawnGoals, action) }))
          }
        />
      </div>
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
          Mustache template on the fire's payload. One chat per key, reused on later fires. Empty
          means a new chat each fire.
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
              (m) => form.spawnModel === '' || permissionModesFor(form.spawnModel).includes(m),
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
  );
}
