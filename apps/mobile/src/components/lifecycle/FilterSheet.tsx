// The filter sheet (spec/15 ## Lifecycle screens): each filter the view offers
// with what it is set to; choosing one opens its editor in the same sheet. A
// change applies at once, so the list behind the sheet follows it.
import React from 'react';
import { View } from 'react-native';
import {
  FILTER_FIELDS,
  SECTION_VIEWS,
  activeFilters,
  automationOfTicks,
  automationTicks,
  withFilter,
  withoutFilter,
  type ChatQuery,
  type ChatQueryFilters,
  type FilterKey,
  type ViewKind,
} from '@patch/wire';
import { useChoiceOptions, useOptionLabel, type Option } from '../../lib/filterOptions';
import { space } from '../../lib/theme';
import { Sheet } from '../ui/Sheet';
import { CountRangeStep, TimeRangeStep } from './RangeStep';
import { Chip, PickRow, SheetTitle } from './SheetParts';

const YES_NO: readonly Option[] = [
  { id: 'yes', label: 'Yes' },
  { id: 'no', label: 'No' },
];

/** The ids ticked for a choice or flag filter's value. */
function ticked(key: FilterKey, v: unknown): string[] {
  if (v === undefined) return [];
  if (key === 'pinned') return [v === true ? 'yes' : 'no'];
  if (key === 'automation') return automationTicks(v as ChatQueryFilters['automation']);
  return Array.isArray(v) ? (v as string[]) : [];
}

/** The filter value the ticked ids make; none ticked clears the filter. */
function valueOf(key: FilterKey, ids: string[]): ChatQueryFilters[FilterKey] {
  if (ids.length === 0) return undefined;
  if (key === 'pinned') return ids[0] === 'yes';
  return key === 'automation' ? automationOfTicks(ids) : ids;
}

function ChoiceStep({
  fieldKey,
  query,
  onChange,
}: {
  fieldKey: FilterKey;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
}): React.ReactElement {
  const fetched = useChoiceOptions(fieldKey);
  const options = FILTER_FIELDS[fieldKey].kind === 'flag' ? YES_NO : fetched;
  const multi = fieldKey !== 'pinned';
  const selected = ticked(fieldKey, query.filters?.[fieldKey]);
  const toggle = (id: string): void => {
    const next = !selected.includes(id)
      ? multi
        ? [...selected, id]
        : [id]
      : selected.filter((s) => s !== id);
    const value = valueOf(fieldKey, next);
    onChange(
      value === undefined
        ? withoutFilter(query, fieldKey)
        : withFilter(query, fieldKey, value as never),
    );
  };
  return (
    <>
      {options.map((o) => (
        <PickRow
          key={o.id}
          testID={`option-${o.id}`}
          label={o.label}
          checked={selected.includes(o.id)}
          onPress={() => toggle(o.id)}
        />
      ))}
    </>
  );
}

function Editor({
  fieldKey,
  query,
  onChange,
}: {
  fieldKey: FilterKey;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
}): React.ReactElement {
  const set = (v: unknown): void =>
    onChange(
      v === undefined ? withoutFilter(query, fieldKey) : withFilter(query, fieldKey, v as never),
    );
  switch (FILTER_FIELDS[fieldKey].kind) {
    case 'time':
      return <TimeRangeStep value={query.filters?.[fieldKey] as never} onChange={set} />;
    case 'count':
      return <CountRangeStep value={query.filters?.messages} onChange={set} />;
    default:
      return <ChoiceStep fieldKey={fieldKey} query={query} onChange={onChange} />;
  }
}

export function FilterSheet({
  kind,
  query,
  onChange,
  onClose,
}: {
  kind: ViewKind;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
  onClose: () => void;
}): React.ReactElement {
  const label = useOptionLabel();
  const [editing, setEditing] = React.useState<FilterKey | null>(null);
  const values = new Map(activeFilters(query, Date.now(), label).map((f) => [f.key, f.value]));
  if (editing !== null) {
    return (
      <Sheet testID="filter-sheet" onClose={onClose}>
        <SheetTitle title={FILTER_FIELDS[editing].label} onDone={() => setEditing(null)} />
        <Editor fieldKey={editing} query={query} onChange={onChange} />
      </Sheet>
    );
  }
  return (
    <Sheet testID="filter-sheet" onClose={onClose}>
      <SheetTitle title="Filter" onDone={onClose} />
      {SECTION_VIEWS[kind].filters.map((key) => (
        <PickRow
          key={key}
          testID={`filter-${key}`}
          label={FILTER_FIELDS[key].label}
          value={values.get(key) ?? 'Any'}
          onPress={() => setEditing(key)}
        />
      ))}
      {values.size === 0 ? null : (
        <View style={{ flexDirection: 'row', paddingTop: space.sm }}>
          <Chip
            testID="filter-clear"
            label="Clear all"
            onPress={() => {
              const { filters: _gone, ...rest } = query;
              onChange(rest);
            }}
          />
        </View>
      )}
    </Sheet>
  );
}
