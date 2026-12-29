// "If already running": one control over how a fire that finds the job busy is handled.

import { useEffect, useRef, useState, type JSX } from 'react';
import {
  appendSettings,
  insertValue,
  insertValues,
  queueSettings,
  runningMode,
  runningOptions,
  setAgeMinutes,
  setAtATime,
  setIdleMinutes,
  setQueueKey,
  setRunningMode,
  setRuns,
  setWhenFinished,
  skipsWhenRunning,
  usePreference,
  type RunningMode,
  type ValueItem,
} from '@patch/client';
import { InsertValueMenu } from '../../../components/InsertValueMenu.js';
import { Toggle } from '../../../components/Toggle.js';
import { NumberBox, Row, Segmented, SubHeading, type SectionProps } from './Field.js';
import { useValueContext } from './useValueContext.js';

/** A count that is a whole number of one or more; the text stays as typed until it is one. */
function CountBox({
  value,
  onChange,
  label,
  testid,
}: {
  value: number;
  onChange(n: number): void;
  label: string;
  testid: string;
}): JSX.Element {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((t) => (Number(t) === value ? t : String(value)));
  }, [value]);
  return (
    <input
      type="number"
      min={1}
      step={1}
      className="jf-input jf-num"
      value={text}
      aria-label={label}
      data-testid={testid}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isInteger(n) && n >= 1) onChange(n);
      }}
    />
  );
}

/** "for each": the template that says what a fire is about, with the values to pick from beside it. */
function ForEach({ draft, update, last }: SectionProps): JSX.Element {
  const zone = usePreference((p) => p.timezone);
  const values = useValueContext(draft, last, zone);
  const queue = queueSettings(draft);
  const input = useRef<HTMLInputElement>(null);
  const sel = useRef<[number, number] | null>(null);
  const key = queue?.key ?? '';
  const remember = (): void => {
    const el = input.current;
    if (el) sel.current = [el.selectionStart ?? key.length, el.selectionEnd ?? key.length];
  };
  const pick = (item: ValueItem): void => {
    const [start, end] = sel.current ?? [key.length, key.length];
    const out = insertValue(key, { start, end }, item, false);
    sel.current = [out.cursor, out.cursor];
    update((d) => setQueueKey(d, out.text));
    // The input holds the new text on the next render; put the cursor after the value then.
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(out.cursor, out.cursor);
    });
  };
  return (
    <div className="jf-foreach">
      <span className="jf-unit">for each</span>
      <input
        ref={input}
        className="jf-input jf-mono jf-grow"
        value={key}
        placeholder="{{payload.event_data.id}}"
        aria-label="For each"
        data-testid="job-queue-key"
        onSelect={remember}
        onBlur={remember}
        onChange={(e) => update((d) => setQueueKey(d, e.target.value))}
      />
      <InsertValueMenu
        groups={insertValues(values)}
        onPick={pick}
        onClose={() => {
          const el = input.current;
          if (el && sel.current) {
            el.focus();
            el.setSelectionRange(...sel.current);
          }
        }}
        skipOption={false}
        testid="job-queue-key"
      />
    </div>
  );
}

export function RunningRows(props: SectionProps): JSX.Element {
  const { draft, update, problems } = props;
  const mode = runningMode(draft);
  const queue = queueSettings(draft);
  const append = appendSettings(draft);
  return (
    <>
      <SubHeading>Runs</SubHeading>
      <Row
        label="If already running"
        field="queueing"
        error={problems.queueing ?? problems.concurrency}
      >
        <Segmented<RunningMode>
          label="If already running"
          testid="job-running"
          value={mode}
          options={runningOptions(draft).map((o) => [o.id, o.label] as const)}
          onChange={(next) => update((d) => setRunningMode(d, next))}
        />
        {queue ? (
          <>
            <div className="jf-inline jf-gap-top">
              <span className="jf-unit">Run</span>
              <CountBox
                value={queue.atATime}
                label="Run at a time"
                testid="job-queue-limit"
                onChange={(n) => update((d) => setAtATime(d, n))}
              />
              <span className="jf-unit">at a time</span>
            </div>
            {/* A job that skips a fire has no value to be "for each" of; a stored one still shows. */}
            {skipsWhenRunning(draft) && queue.key === '' ? null : (
              <div className="jf-gap-top" data-field="queueKey">
                <ForEach {...props} />
                {problems.queueKey ? (
                  <div className="jf-problem" role="alert">
                    {problems.queueKey}
                  </div>
                ) : null}
              </div>
            )}
          </>
        ) : null}
      </Row>
      {append ? (
        <Row label="New chat after">
          <div className="jf-stack">
            <div className="jf-inline">
              <NumberBox
                value={append.idleMinutes}
                step="any"
                label="Minutes idle"
                testid="job-append-idle"
                onChange={(n) => update((d) => setIdleMinutes(d, n))}
              />
              <span className="jf-unit">minutes idle</span>
            </div>
            <div className="jf-inline">
              <NumberBox
                value={append.ageMinutes}
                step="any"
                label="Minutes old"
                testid="job-append-reset-after"
                onChange={(n) => update((d) => setAgeMinutes(d, n))}
              />
              <span className="jf-unit">minutes old</span>
            </div>
            <div className="jf-inline">
              <NumberBox
                value={append.runs}
                label="Runs"
                testid="job-append-messages"
                onChange={(n) => update((d) => setRuns(d, n))}
              />
              <span className="jf-unit">runs</span>
            </div>
            <div className="jf-inline">
              <Toggle
                checked={append.whenFinished}
                ariaLabel="Its work is finished"
                testid="job-append-follow-activity"
                onChange={(on) => update((d) => setWhenFinished(d, on))}
              />
              <span className="jf-unit">its work is finished</span>
            </div>
          </div>
        </Row>
      ) : null}
    </>
  );
}
