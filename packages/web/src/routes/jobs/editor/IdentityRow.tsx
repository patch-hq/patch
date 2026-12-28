import { useState, type JSX } from 'react';
import type { Job } from '@patch/wire/jobs';
import type { SectionProps } from './Field.js';
import { NEW_GROUP, buildGroupOptions } from '@patch/client';
import { Select } from '../../../components/Select.js';

/** The job's name is the page's title; its group sits under it. */
export function IdentityRow({
  draft,
  update,
  problems,
  jobs,
}: SectionProps & { jobs: readonly Job[] }): JSX.Element {
  const groups = buildGroupOptions(jobs);
  const [custom, setCustom] = useState(false);
  const adHoc = custom || (draft.group !== '' && !groups.includes(draft.group));
  return (
    <div className="je-title">
      <div className="je-title-name">
        <input
          className="je-name"
          value={draft.name}
          placeholder="Name"
          aria-label="Name"
          data-testid="job-name"
          onChange={(e) => update((d) => ({ ...d, name: e.target.value }))}
        />
        {problems.name ? <span className="je-error">{problems.name}</span> : null}
      </div>
      <label className="je-group">
        <span>Group</span>
        <Select
          value={adHoc ? NEW_GROUP : draft.group}
          data-testid="job-group"
          onChange={(e) => {
            const next = e.target.value;
            setCustom(next === NEW_GROUP);
            update((d) => ({ ...d, group: next === NEW_GROUP ? '' : next }));
          }}
        >
          <option value="">Ungrouped</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
          <option value={NEW_GROUP}>New group…</option>
        </Select>
        {adHoc ? (
          <input
            value={draft.group}
            aria-label="New group name"
            data-testid="job-group-custom"
            onChange={(e) => update((d) => ({ ...d, group: e.target.value }))}
          />
        ) : null}
      </label>
    </div>
  );
}
