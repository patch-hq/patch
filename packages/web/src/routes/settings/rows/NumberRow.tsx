// A number. Typed into a draft, committed on Enter or on leaving the field;
// a value out of range is said inline and the saved one comes back.

import { useState, type JSX } from 'react';
import { validateNumber, type NumberEntry, type Unit } from '@patch/wire/settings';
import { Toggle } from '../../../components/Toggle.js';
import { Row } from '../ui.js';
import { useDraft } from './useDraft.js';
import type { EntryState } from './useEntry.js';

const UNIT_WORDS: Record<Unit, string> = {
  seconds: 'seconds',
  minutes: 'minutes',
  days: 'days',
  messages: 'messages',
  USD: 'USD',
  ms: 'milliseconds',
  '%': '%',
};

export function NumberRow(state: EntryState<NumberEntry>): JSX.Element {
  const { id, entry, value, hint, disabled, save } = state;
  const saved = Number(value);
  const draft = useDraft(
    String(saved),
    (text) => validateNumber(entry, text),
    save,
    (next) => next === saved,
  );
  const unit = entry.unit === undefined ? null : UNIT_WORDS[entry.unit];
  const slider = entry.control?.web === 'slider';
  const off = entry.off !== undefined && !slider ? entry.off : null;
  const isOff = off !== null && saved === off.value;
  return (
    <Row
      title={entry.label}
      sub={
        draft.problem === null ? hint : <span data-testid={`${id}-invalid`}>{draft.problem}</span>
      }
      testid={`${id}-row`}
    >
      {off !== null ? (
        <Toggle
          checked={!isOff}
          disabled={disabled}
          ariaLabel={`${entry.label}: ${off.label}`}
          testid={`${id}-on`}
          onChange={(on) => void save(on ? onValue(entry) : off.value)}
        />
      ) : null}
      {slider ? (
        <NumberSlider {...state} entry={entry} saved={saved} unit={unit} />
      ) : isOff ? (
        <span className="set-unit" data-testid={`${id}-off`}>
          {off.label}
        </span>
      ) : (
        <>
          <input
            type="text"
            inputMode="decimal"
            className="set-num"
            aria-label={entry.label}
            aria-invalid={draft.problem !== null}
            data-testid={id}
            value={draft.text}
            disabled={disabled}
            onChange={(e) => draft.edit(e.target.value)}
            onBlur={draft.commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') draft.commit();
            }}
          />
          {unit !== null ? (
            <span className="set-unit" data-testid={`${id}-unit`}>
              {unit}
            </span>
          ) : null}
        </>
      )}
    </Row>
  );
}

/** The value a switched-off number takes when it is switched on again. */
function onValue(entry: NumberEntry): number {
  const value = entry.default ?? entry.min;
  if (value === undefined) {
    throw new Error(`settings: ${entry.path} has an off value, so it needs a default or a min`);
  }
  return value;
}

function NumberSlider({
  id,
  entry,
  saved,
  unit,
  disabled,
  save,
}: EntryState<NumberEntry> & { saved: number; unit: string | null }): JSX.Element {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? saved;
  const finish = (): void => {
    if (dragging !== null && dragging !== saved) void save(dragging).then(() => setDragging(null));
    else setDragging(null);
  };
  return (
    <span className="set-slider">
      <input
        type="range"
        aria-label={entry.label}
        data-testid={id}
        min={entry.min}
        max={entry.max}
        step={entry.step ?? 1}
        value={shown}
        disabled={disabled}
        onChange={(e) => setDragging(Number(e.target.value))}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
      />
      <span className="set-unit" data-testid={`${id}-value`}>
        {entry.off?.value === shown
          ? entry.off.label
          : `${shown}${unit === null ? '' : ` ${unit}`}`}
      </span>
    </span>
  );
}
