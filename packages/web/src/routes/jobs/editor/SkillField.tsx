import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { api } from '../../../api/rest.js';
import { resolveSkillEditTarget } from '@patch/client';
import { openFile } from '../../../files/openFile.js';
import { Select } from '../../../components/Select.js';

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
  const { data: skillsData } = useQuery({
    queryKey: ['skills', folder, hostId],
    queryFn: () => api.skills(folder, hostId),
    enabled: folder.trim().length > 0 && hostId.trim().length > 0,
  });
  const availableSkills = skillsData?.skills ?? [];
  const opts =
    value && !availableSkills.includes(value) ? [value, ...availableSkills] : availableSkills;
  const target = resolveSkillEditTarget({ skill: value, paths: skillsData?.paths, hostId });
  return (
    <div className="je-field">
      <label>
        <span>Skill</span>
        <div className="je-with-action">
          <Select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid}>
            <option value="">None</option>
            {opts.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          {target === null ? null : (
            <button
              type="button"
              className="btn btn-lg"
              data-testid={`${testid}-edit`}
              disabled={'reason' in target}
              title={'reason' in target ? target.reason : undefined}
              onClick={() => {
                if (!('reason' in target)) openFile(target.hostId, target.path, { intent: 'add' });
              }}
            >
              <ExternalLink size={15} aria-hidden /> Open
            </button>
          )}
        </div>
      </label>
    </div>
  );
}
