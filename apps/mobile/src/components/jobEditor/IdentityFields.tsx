import React from 'react';
import { NEW_GROUP } from '@patch/client';
import { space } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import { Field, Input, SwitchRow, type SectionProps } from './fields';

export function IdentityFields({
  draft,
  update,
  groups,
}: SectionProps & { groups: string[] }): React.ReactElement {
  const [custom, setCustom] = React.useState(false);
  // A stored group that is not one of the options is ad hoc: the picker drops into free text.
  const adHoc = custom || (draft.group !== '' && !groups.includes(draft.group));
  const set = (fields: Partial<typeof draft>): void => update((d) => ({ ...d, ...fields }));
  return (
    <>
      <Field label="Name">
        <Input
          value={draft.name}
          onChangeText={(v) => set({ name: v })}
          placeholder="e.g. Morning brief"
          testID="job-name"
        />
      </Field>
      <Field label="Group · optional">
        <OptionPicker
          testID="job-group"
          selectedId={adHoc ? NEW_GROUP : draft.group}
          selectedLabel={adHoc ? 'New group…' : draft.group || 'Ungrouped'}
          emptyText="No groups yet."
          options={[
            { id: '', label: 'Ungrouped' },
            ...groups.map((g) => ({ id: g, label: g })),
            { id: NEW_GROUP, label: 'New group…' },
          ]}
          onSelect={(id) => {
            setCustom(id === NEW_GROUP);
            set({ group: id === NEW_GROUP ? '' : id });
          }}
        />
        {adHoc ? (
          <Input
            value={draft.group}
            onChangeText={(v) => set({ group: v })}
            placeholder="e.g. Home, Finance, Watchers"
            testID="job-group-custom"
            style={{ marginTop: space.sm }}
          />
        ) : null}
      </Field>
      <SwitchRow
        label="Enabled"
        bold
        gap={space.lg}
        value={draft.enabled}
        onChange={(v) => set({ enabled: v })}
        testID="job-enabled"
      />
    </>
  );
}
