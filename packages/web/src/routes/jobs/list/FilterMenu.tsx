// The one Filter menu: sort, status, trigger and model in a popup under its button.
// The rules live in lib/jobFilter and lib/jobSort; this only draws the choices.

import { useRef, useState, type JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import { compactModelLabel, JOB_SORTS, type JobSort } from '@patch/wire';
import { Popover } from '../../../components/Popover.js';
import {
  ALL_MODELS,
  JOB_STATUS_FILTERS,
  JOB_TRIGGER_FILTERS,
  UNSET_MODEL,
  NO_JOB_FILTER,
  type JobFilter,
} from '../../../lib/jobFilter.js';
import { useModelCatalog } from '@patch/client';
import { Tag } from '../../../components/Tag.js';

interface Props {
  filter: JobFilter;
  setFilter(next: JobFilter): void;
  sort: JobSort;
  setSort(next: JobSort): void;
  models: readonly string[];
  hasUnsetModel: boolean;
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
      <div className="sidebar-sort-seg" role="radiogroup" aria-label={label}>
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

export function FilterMenu({
  filter,
  setFilter,
  sort,
  setSort,
  models,
  hasUnsetModel,
}: Props): JSX.Element {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const catalog = useModelCatalog();

  const active = [
    filter.status !== NO_JOB_FILTER.status,
    filter.trigger !== NO_JOB_FILTER.trigger,
    filter.model !== NO_JOB_FILTER.model,
  ].filter(Boolean).length;
  const modelIds =
    filter.model === ALL_MODELS || filter.model === UNSET_MODEL || models.includes(filter.model)
      ? models
      : [...models, filter.model];

  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn btn-lg"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="jobs-filter"
        onClick={() => setOpen((o) => !o)}
      >
        Filter
        {active > 0 ? <Tag tone="accent">{active}</Tag> : null}
        <ChevronDown size={16} aria-hidden />
      </button>
      {open ? (
        <Popover
          anchorRef={button}
          onClose={() => setOpen(false)}
          role="dialog"
          label="Filter jobs"
          testId="jobs-filter-menu"
          className="jf-menu"
        >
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
            <select
              id="jobs-filter-model"
              className="jf-select"
              data-testid="jobs-filter-model"
              value={filter.model}
              onChange={(e) => setFilter({ ...filter, model: e.target.value })}
            >
              <option value={ALL_MODELS}>All</option>
              {modelIds.map((id) => (
                <option key={id} value={id}>
                  {compactModelLabel(id, catalog.models.find((m) => m.id === id)?.label)}
                </option>
              ))}
              {hasUnsetModel || filter.model === UNSET_MODEL ? (
                <option value={UNSET_MODEL}>None set</option>
              ) : null}
            </select>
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
        </Popover>
      ) : null}
    </>
  );
}
