import type { JSX } from 'react';
import { unknownNames, useChatStore, usePreference, withAction } from '@patch/client';
import { PromptEditor } from '../../../components/PromptEditor.js';
import { openRef } from '../../../lib/open.js';
import { Row, type SectionProps } from './Field.js';
import { SkillField } from './SkillField.js';
import { useValueContext } from './useValueContext.js';

/** The skill and prompt a chat is started with; a script has neither. */
export function InstructionsSection({
  draft,
  update,
  problems,
  last,
}: SectionProps): JSX.Element | null {
  const { action } = draft;
  const zone = usePreference((p) => p.timezone);
  const values = useValueContext(draft, last, zone);
  const recipient = useChatStore((s) =>
    action.type === 'message' ? s.chats[action.chatId] : undefined,
  );
  if (action.type === 'script') return null;
  const where =
    action.type === 'message'
      ? { hostId: recipient?.hostId ?? '', folder: recipient?.folder ?? '' }
      : action;
  const jobId = draft.base?.id ?? 'new';
  // The box already says which name is wrong, under the text; saying it twice would shout.
  const said = new Set(unknownNames(action.prompt ?? '', values).map((u) => u.message));
  const problem =
    problems.instructions !== undefined && !said.has(problems.instructions)
      ? problems.instructions
      : undefined;
  return (
    <section className="jf-section" data-testid="group-instructions">
      <h2>Instructions</h2>
      <SkillField
        value={action.skill ?? ''}
        onChange={(skill) => update((d) => withAction(d, { skill: skill || undefined }))}
        testid="job-spawn-skill"
        folder={where.folder}
        hostId={where.hostId}
      />
      <Row wide field="instructions" error={problem}>
        <PromptEditor
          value={action.prompt ?? ''}
          onChange={(prompt) => update((d) => withAction(d, { prompt }))}
          testid="job-spawn-prompt"
          rows={9}
          values={values}
          onExpand={() => openRef({ kind: 'jobPrompt', jobId })}
        />
      </Row>
    </section>
  );
}
