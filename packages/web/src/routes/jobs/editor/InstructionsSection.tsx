import type { JSX } from 'react';
import { Maximize2 } from 'lucide-react';
import { PromptEditor } from '../../../components/PromptEditor.js';
import { openRef } from '../../../lib/open.js';
import { useChatStore } from '../../../stores/chatStore.js';
import { withAction } from './actionEdit.js';
import { Field, type SectionProps } from './Field.js';
import { PromptToolbar } from './PromptToolbar.js';
import { SkillField } from './SkillField.js';

/** The skill and prompt a chat is started with; a script has neither. */
export function InstructionsSection({ draft, update, problems }: SectionProps): JSX.Element | null {
  const { action } = draft;
  const recipient = useChatStore((s) =>
    action.type === 'message' ? s.chats[action.chatId] : undefined,
  );
  if (action.type === 'script') return null;
  const where =
    action.type === 'message'
      ? { hostId: recipient?.hostId ?? '', folder: recipient?.folder ?? '' }
      : action;
  const jobId = draft.base?.id ?? 'new';
  return (
    <section className="je-section" data-testid="group-instructions">
      <h2>Instructions</h2>
      <SkillField
        value={action.skill ?? ''}
        onChange={(skill) => update((d) => withAction(d, { skill: skill || undefined }))}
        testid="job-spawn-skill"
        folder={where.folder}
        hostId={where.hostId}
      />
      <Field label="Prompt" error={problems.instructions} group>
        <PromptEditor
          value={action.prompt ?? ''}
          onChange={(prompt) => update((d) => withAction(d, { prompt }))}
          testid="job-spawn-prompt"
          rows={9}
          toolbar={(run) => (
            <PromptToolbar run={run}>
              <button
                type="button"
                aria-label="Open in a tab"
                title="Open in a tab"
                data-testid="job-prompt-expand"
                onClick={() => openRef({ kind: 'jobPrompt', jobId })}
              >
                <Maximize2 size={15} aria-hidden />
              </button>
            </PromptToolbar>
          )}
        />
      </Field>
    </section>
  );
}
