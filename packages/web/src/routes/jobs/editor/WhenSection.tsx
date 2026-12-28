// "When": Job (Repeats | One-off), then what each asks for. The choices and the moves
// between them are `@patch/client`'s (jobs/form.ts); this lays them out.

import type { JSX } from 'react';
import type { Job } from '@patch/wire/jobs';
import {
  choiceOf,
  setKind,
  setRun,
  setRunsWhen,
  setStartsFrom,
  showsCheck,
  showsScheduleBox,
} from '@patch/client';
import { openRef } from '../../../lib/open.js';
import { buildSequences } from '../model/sequences.js';
import { CheckBox } from './CheckBox.js';
import { Row, Segmented, type SectionProps } from './Field.js';
import { CheckEveryRow, DateRow } from './OnceRows.js';
import { ScheduleRow } from './ScheduleRow.js';
import { WebhookSection } from './WebhookSection.js';

type Props = SectionProps & { jobs: readonly Job[]; reloadKey: string; canTest(): boolean };

/** A job that runs after another has no trigger of its own to edit; it says which job. */
function FollowsRow({
  draft,
  jobs,
  error,
}: Pick<Props, 'draft' | 'jobs'> & { error?: string | undefined }): JSX.Element | null {
  const { trigger } = draft;
  if (trigger.type !== 'follows') return null;
  const step = draft.base ? buildSequences(jobs).membership.get(draft.base.id) : undefined;
  return (
    <Row label="Starts from" field="follows" error={error}>
      <div className="jf-static" data-testid="job-follows">
        {step ? (
          <>
            Step {step.number} of{' '}
            <button
              type="button"
              className="jf-link"
              onClick={() => openRef({ kind: 'jobSequence', head: step.head.id })}
            >
              {step.head.name}
            </button>
            {trigger.on === 'any' ? ', always' : ', on success'}
          </>
        ) : (
          'Parent job missing'
        )}
      </div>
    </Row>
  );
}

export function WhenSection(props: Props): JSX.Element {
  const { draft, update, ctx, problems } = props;
  const choice = choiceOf(draft);
  const follows = draft.trigger.type === 'follows';
  const webhook = draft.trigger.type === 'webhook';
  const check = showsCheck(draft);

  return (
    <section className="jf-section" data-testid="group-trigger">
      <h2>When</h2>
      <Row label="Job">
        <Segmented
          label="Job"
          testid="job-kind"
          value={choice.kind}
          options={[
            ['repeats', 'Repeats'],
            ['oneOff', 'One-off'],
          ]}
          onChange={(kind) => update((d) => setKind(d, kind, ctx))}
        />
      </Row>
      {choice.kind === 'repeats' ? (
        <>
          {follows ? (
            <FollowsRow draft={draft} jobs={props.jobs} error={problems.follows} />
          ) : (
            <Row label="Starts from">
              <Segmented
                label="Starts from"
                testid="job-starts"
                value={choice.startsFrom === 'follows' ? null : choice.startsFrom}
                options={[
                  ['schedule', 'Schedule'],
                  ['webhook', 'Webhook'],
                ]}
                onChange={(from) => update((d) => setStartsFrom(d, from, ctx))}
              />
            </Row>
          )}
          {showsScheduleBox(draft) ? <ScheduleRow {...props} /> : null}
          {webhook ? <WebhookSection {...props} /> : null}
          <Row label="Run">
            <Segmented
              label="Run"
              testid="job-run"
              value={choice.run}
              options={[
                ['always', 'Every time'],
                ['check', 'Check passes'],
              ]}
              onChange={(run) => update((d) => setRun(d, run, ctx))}
            />
          </Row>
        </>
      ) : (
        <>
          {follows ? (
            <FollowsRow draft={draft} jobs={props.jobs} error={problems.follows} />
          ) : (
            <Row label="Runs when">
              <Segmented
                label="Runs when"
                testid="job-once"
                value={choice.runsWhen === 'other' ? null : choice.runsWhen}
                options={[
                  ['time', 'Set time'],
                  ['check', 'Check passes'],
                  ['webhook', 'Webhook'],
                ]}
                onChange={(when) => update((d) => setRunsWhen(d, when, ctx))}
              />
            </Row>
          )}
          {choice.runsWhen === 'time' ? <DateRow {...props} /> : null}
          {choice.runsWhen === 'check' && !showsScheduleBox(draft) ? (
            <CheckEveryRow {...props} />
          ) : null}
          {showsScheduleBox(draft) ? <ScheduleRow {...props} /> : null}
          {webhook ? <WebhookSection {...props} /> : null}
        </>
      )}
      {check ? <CheckBox {...props} /> : null}
    </section>
  );
}
