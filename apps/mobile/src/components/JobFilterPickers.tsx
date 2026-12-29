// The Jobs tab's filter pills (spec/15 § Jobs screen). The rules live in @patch/wire (job-filter).
import React from 'react';
import {
  ALL_MODELS,
  JOB_STATUS_FILTERS,
  JOB_TRIGGER_FILTERS,
  jobModelOptions,
  type FilterableJob,
  type JobFilter,
} from '@patch/wire';
import { OptionPicker } from './OptionPicker';

interface Props {
  jobs: readonly FilterableJob[];
  filter: JobFilter;
  setFilter: (next: JobFilter) => void;
}

/** One pill per axis. With no heading beside it, "All" has to say all of what. */
function AxisPicker<K extends keyof JobFilter>({
  axis,
  options,
  filter,
  setFilter,
}: Omit<Props, 'jobs'> & {
  axis: K;
  options: ReadonlyArray<{ value: JobFilter[K]; label: string }>;
}): React.ReactElement {
  const named = options.map((o) => ({
    id: o.value,
    label: o.value === 'all' ? `Any ${axis}` : o.label,
  }));
  return (
    <OptionPicker
      testID={`jobs-filter-${axis}`}
      selectedId={filter[axis]}
      selectedLabel={named.find((o) => o.id === filter[axis])!.label}
      emptyText="No filters"
      options={named}
      onSelect={(id) => setFilter({ ...filter, [axis]: id })}
    />
  );
}

export function JobFilterPickers({ jobs, filter, setFilter }: Props): React.ReactElement {
  const models = React.useMemo(
    () => [{ value: ALL_MODELS, label: 'All' }, ...jobModelOptions(jobs, filter.model)],
    [jobs, filter.model],
  );
  const shared = { filter, setFilter };
  return (
    <>
      <AxisPicker axis="status" options={JOB_STATUS_FILTERS} {...shared} />
      <AxisPicker axis="trigger" options={JOB_TRIGGER_FILTERS} {...shared} />
      <AxisPicker axis="model" options={models} {...shared} />
    </>
  );
}
