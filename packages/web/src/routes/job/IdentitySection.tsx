import { useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Job } from '@patch/wire/jobs';
import { api } from '../../api/rest.js';
import type { SectionProps } from './jobForm.js';
import { NEW_GROUP, buildGroupOptions } from './pickers.js';

export function IdentitySection({ form, setForm }: SectionProps): JSX.Element {
  const { data: jobsData } = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: Job[] }>,
  });
  const existingGroups = buildGroupOptions(jobsData?.jobs ?? []);
  const [groupCustom, setGroupCustom] = useState(false);
  const groupIsAdHoc = groupCustom || (form.group !== '' && !existingGroups.includes(form.group));
  return (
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
  );
}
