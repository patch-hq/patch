// A choice. Few options are pills, many a select; an entry that names its look
// (`control.web`) gets it: a slider steps through the options in order.

import { useState, type JSX } from 'react';
import { chooseOption } from '@patch/client';
import { choiceOptions, type ChoiceEntry } from '@patch/wire/settings';
import { useUiStore } from '../../../stores/uiStore.js';
import { Pills, Row } from '../ui.js';
import type { EntryState } from './useEntry.js';
import { Select } from '../../../components/Select.js';

const PILLS_UP_TO = 4;

export function ChoiceRow(state: EntryState<ChoiceEntry>): JSX.Element {
  const { id, entry, settings, value, hint, disabled, save } = state;
  const ask = useUiStore((s) => s.confirm);
  const options = choiceOptions(entry, settings);
  const keys = options.map((o) => String(o.value));
  const current = String(value);
  const pick = (key: string): void => {
    const option = options[keys.indexOf(key)];
    if (option === undefined) return;
    void chooseOption(
      option,
      value,
      ({ title, message, action }) =>
        ask({ title, message, confirmLabel: action, danger: true, startOn: 'cancel' }),
      save,
    );
  };
  const look = entry.control?.web ?? (options.length <= PILLS_UP_TO ? 'pills' : 'select');
  return (
    <Row
      title={entry.label}
      sub={
        options[keys.indexOf(current)]?.confirm && hint ? (
          <span className="set-sub-error">{hint}</span>
        ) : (
          hint
        )
      }
      testid={`${id}-row`}
    >
      {look === 'pills' ? (
        <Pills
          label={entry.label}
          testid={id}
          options={keys}
          value={current}
          disabled={disabled}
          labels={Object.fromEntries(options.map((o) => [String(o.value), o.label]))}
          titles={Object.fromEntries(options.map((o) => [String(o.value), o.hint ?? '']))}
          onChange={pick}
        />
      ) : look === 'slider' ? (
        <OptionSlider
          id={id}
          label={entry.label}
          labels={options.map((o) => o.label)}
          index={Math.max(0, keys.indexOf(current))}
          disabled={disabled}
          onCommit={(i) => pick(keys[i]!)}
        />
      ) : (
        <Select
          aria-label={entry.label}
          data-testid={id}
          value={current}
          disabled={disabled}
          onChange={(e) => pick(e.target.value)}
        >
          {options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </Select>
      )}
    </Row>
  );
}

function OptionSlider({
  id,
  label,
  labels,
  index,
  disabled,
  onCommit,
}: {
  id: string;
  label: string;
  labels: string[];
  index: number;
  disabled: boolean;
  onCommit: (index: number) => void;
}): JSX.Element {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? index;
  const finish = (): void => {
    if (dragging !== null && dragging !== index) onCommit(dragging);
    setDragging(null);
  };
  return (
    <span className="set-slider">
      <input
        type="range"
        aria-label={label}
        aria-valuetext={labels[shown]}
        data-testid={id}
        min={0}
        max={labels.length - 1}
        step={1}
        value={shown}
        disabled={disabled}
        onChange={(e) => setDragging(Number(e.target.value))}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
      />
      <span className="set-unit" data-testid={`${id}-value`}>
        {labels[shown]}
      </span>
    </span>
  );
}
