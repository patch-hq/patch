import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../api/rest.js';

interface SkillFieldProps {
  value: string;
  onChange: (skill: string) => void;
  testid: string;
  /** Where `.claude/skills` is read from, and the host that folder is on. */
  folder: string;
  hostId: string;
}

/** The skills of the action's target folder. */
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
  return (
    <div className="je-field">
      <label>
        <span>Skill</span>
        <div className="je-with-action">
          <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid}>
            <option value="">None</option>
            {opts.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </label>
    </div>
  );
}
