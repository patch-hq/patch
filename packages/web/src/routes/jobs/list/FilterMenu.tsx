// The one Filter menu: sort, status, trigger and model in a popup under its button.
// The rules live in @patch/wire (job-filter, job-sort); this only draws the choices.

import { type JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  activeJobFilters,
  ALL_MODELS,
  JOB_SORTS,
  JOB_STATUS_FILTERS,
  JOB_TRIGGER_FILTERS,
  NO_JOB_FILTER,
  type jobModelOptions,
  type JobFilter,
  type JobSort,
} from '@patch/wire';
import { MenuButton } from '../../../components/MenuButton.js';
import { Tag } from '../../../components/Tag.js';
import { Select } from '../../../components/Select.js';

interface Props {
  filter: JobFilter;
  setFilter(next: JobFilter): void;
  sort: JobSort;
  setSort(next: JobSort): void;
  models: ReturnType<typeof jobModelOptions>;
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onPick(v: T): void;
}): JSX.Element {
  return (
    <div className="jf-group">
      <span className="jf-label">{label}</span>
      <div className="set-seg" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={o.value === value ? 'on' : ''}
            data-testid={`jobs-${label.toLowerCase()}-${o.value}`}
            onClick={() => onPick(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function FilterMenu({ filter, setFilter, sort, setSort, models }: Props): JSX.Element {
  const active = activeJobFilters(filter);

  return (
    <MenuButton
      triggerProps={{ className: 'btn btn-lg', 'data-testid': 'jobs-filter' }}
      popup="dialog"
      popupClassName="jf-menu"
      popupTestId="jobs-filter-menu"
      popupLabel="Filter jobs"
      trigger={
        <>
          Filter
          {active > 0 ? <Tag tone="accent">{active}</Tag> : null}
          <ChevronDown size={16} aria-hidden />
        </>
      }
    >
      {() => (
        <>
          <Segmented label="Sort" options={JOB_SORTS} value={sort} onPick={setSort} />
          <Segmented
            label="Status"
            options={JOB_STATUS_FILTERS}
            value={filter.status}
            onPick={(status) => setFilter({ ...filter, status })}
          />
          <Segmented
            label="Trigger"
            options={JOB_TRIGGER_FILTERS}
            value={filter.trigger}
            onPick={(trigger) => setFilter({ ...filter, trigger })}
          />
          <div className="jf-group">
            <label className="jf-label" htmlFor="jobs-filter-model">
              Model
            </label>
            <Select
              id="jobs-filter-model"
              data-testid="jobs-filter-model"
              value={filter.model}
              onChange={(e) => setFilter({ ...filter, model: e.target.value })}
            >
              <option value={ALL_MODELS}>All</option>
              {models.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          {active > 0 ? (
            <button
              type="button"
              className="jf-clear"
              data-testid="jobs-filter-clear"
              onClick={() => setFilter(NO_JOB_FILTER)}
            >
              Clear
            </button>
          ) : null}
        </>
      )}
    </MenuButton>
  );
}
