import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { api } from '../../../api/rest.js';
import { resolveSkillEditTarget, waitWords } from '@patch/client';
import { errorCopy, STEP_LABEL } from '@patch/wire';
import { useQueryView } from '../../../lib/useQueryView.js';
import { openFile } from '../../../files/openFile.js';
import { Select } from '../../../components/Select.js';
import { Row } from './Field.js';

interface SkillFieldProps {
  value: string;
  onChange: (skill: string) => void;
  testid: string;
  /** Where `.claude/skills` is read from, and the host that folder is on. */
  folder: string;
  hostId: string;
}

/** The skills of the action's target folder, with Open for the file the chosen one lives in. */
export function SkillField({
  value,
  onChange,
  testid,
  folder,
  hostId,
}: SkillFieldProps): JSX.Element {
  const queryKey = ['skills', folder, hostId];
  const read = useQuery({
    queryKey,
    queryFn: () => api.skills(folder, hostId),
    enabled: folder.trim().length > 0 && hostId.trim().length > 0,
  });
  const { data: skillsData, error, isLoading, errorUpdateCount } = read;
  const { view, retry } = useQueryView(read, queryKey);
  const askedAgain = isLoading && errorUpdateCount > 0;
  const availableSkills = skillsData?.skills ?? [];
  const opts =
    value && !availableSkills.includes(value) ? [value, ...availableSkills] : availableSkills;
  const target = resolveSkillEditTarget({ skill: value, paths: skillsData?.paths, hostId });
  return (
    <Row label="Skill">
      <div className="jf-with-action">
        <Select
          value={value}
          aria-label="Skill"
          onChange={(e) => onChange(e.target.value)}
          data-testid={testid}
        >
          <option value="">None</option>
          {opts.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
          {isLoading ? <option disabled>{waitWords(view, 'Loading skills…')}</option> : null}
          {skillsData?.skills.length === 0 ? (
            <option disabled>No skills in this folder</option>
          ) : null}
        </Select>
        {target === null ? null : (
          <button
            type="button"
            className="jf-tb"
            data-testid={`${testid}-edit`}
            disabled={'reason' in target}
            title={'reason' in target ? target.reason : undefined}
            onClick={() => {
              if (!('reason' in target)) openFile(target.hostId, target.path, { intent: 'add' });
            }}
          >
            <ExternalLink size={14} aria-hidden /> Open
          </button>
        )}
      </div>
      {error !== null || askedAgain ? (
        <div className="jf-problem jf-with-retry" role="alert" data-testid={`${testid}-error`}>
          {errorCopy.title('loadSkillsFailed').text}
          <button type="button" className="set-link" disabled={view === 'loading'} onClick={retry}>
            {view === 'loading' ? 'Retrying…' : STEP_LABEL.retry}
          </button>
        </div>
      ) : null}
    </Row>
  );
}
