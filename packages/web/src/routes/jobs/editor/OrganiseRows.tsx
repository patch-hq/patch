import { useState, type JSX } from 'react';
import type { Job } from '@patch/wire/jobs';
import { NEW_GROUP, buildGroupOptions } from '@patch/client';
import { Select } from '../../../components/Select.js';
import { Row, SubHeading, type SectionProps } from './Field.js';

/** "Organise": the group the job is listed under. */
export function OrganiseRows({
  draft,
  update,
  problems,
  jobs,
}: SectionProps & { jobs: readonly Job[] }): JSX.Element {
  const groups = buildGroupOptions(jobs);
  const [custom, setCustom] = useState(false);
  const adHoc = custom || (draft.group !== '' && !groups.includes(draft.group));
  return (
    <>
      <SubHeading>Organise</SubHeading>
      <Row label="Group" field="group" error={problems.group}>
        <Select
          value={adHoc ? NEW_GROUP : draft.group}
          aria-label="Group"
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
            className="jf-input jf-gap-top"
            value={draft.group}
            placeholder="Group name"
            aria-label="New group name"
            data-testid="job-group-custom"
            onChange={(e) => update((d) => ({ ...d, group: e.target.value }))}
          />
        ) : null}
      </Row>
    </>
  );
}
