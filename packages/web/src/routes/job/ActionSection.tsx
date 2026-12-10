import type { JSX } from 'react';
import type { JobAction } from '@patch/wire/jobs';
import { PromptEditor } from '../../components/PromptEditor.js';
import { Toggle } from '../../components/Toggle.js';
import { useChatStore } from '../../stores/chatStore.js';
import { ScriptCommandEditor } from './ScriptCommandEditor.js';
import { hasTriggerPayload, type SectionProps } from './jobForm.js';
import { SkillField } from './SkillField.js';
import { SpawnFields } from './SpawnFields.js';

function MessageFields({ form, setForm }: SectionProps): JSX.Element {
  const chatList = Object.values(useChatStore((s) => s.chats));
  const pinnedChats = chatList
    .filter((c) => c.pinned)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const otherChats = chatList.filter((c) => !c.pinned);
  const recipientOption = (c: (typeof chatList)[number]) => (
    <option key={c.chatId} value={c.chatId}>
      {(c.name ?? c.chatId) + ' · ' + c.folder}
    </option>
  );
  const recipient = chatList.find((c) => c.chatId === form.messageChatId);
  return (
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
      <SkillField
        value={form.messageSkill}
        onChange={(v) => setForm((f) => ({ ...f, messageSkill: v }))}
        testid="job-message-skill"
        folder={recipient?.folder ?? ''}
        hostId={recipient?.hostId ?? ''}
        needs="— pick a recipient chat first —"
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
          value={form.messagePrompt}
          onChange={(next) => setForm((f) => ({ ...f, messagePrompt: next }))}
          testid="job-message-prompt"
        />
      </div>
    </>
  );
}

export function ActionSection({
  form,
  setForm,
  loadedRevision,
}: SectionProps & { loadedRevision: number }): JSX.Element {
  return (
    <section className="form-group" data-testid="group-action">
      <h2 className="form-group-title">Action</h2>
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
        <SpawnFields form={form} setForm={setForm} />
      ) : (
        <MessageFields form={form} setForm={setForm} />
      )}
    </section>
  );
}
