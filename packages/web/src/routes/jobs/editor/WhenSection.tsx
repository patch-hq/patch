import { usePreference, withTriggerType } from '@patch/client';
import type { JSX } from 'react';
import type { Job } from '@patch/wire/jobs';
import { openRef } from '../../../lib/open.js';
import { ScheduleBox } from './ScheduleBox.js';
import { Segmented, type SectionProps } from './Field.js';
import { WebhookSection } from './WebhookSection.js';
import { buildSequences } from '../model/sequences.js';

type When = 'schedule' | 'webhook';

export function WhenSection(props: SectionProps & { jobs: readonly Job[] }): JSX.Element {
  const { draft, update, jobs } = props;
  const { trigger } = draft;
  const zone = usePreference((p) => p.timezone);

  if (trigger.type === 'follows') {
    const step = draft.base ? buildSequences(jobs).membership.get(draft.base.id) : undefined;
    return (
      <section className="je-section" data-testid="group-trigger">
        <h2>When</h2>
        <div className="je-readonly" data-testid="job-follows">
          {step ? (
            <>
              <div>
                Step {step.number} of{' '}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => openRef({ kind: 'jobSequence', head: step.head.id })}
                >
                  {step.head.name}
                </button>
              </div>
              <div>{trigger.on === 'any' ? 'Always' : 'On success'}</div>
            </>
          ) : (
            'Parent job missing'
          )}
        </div>
      </section>
    );
  }

  const mode: When =
    trigger.type === 'cron' || trigger.type === 'recurrence' ? 'schedule' : 'webhook';
  return (
    <section className="je-section" data-testid="group-trigger">
      <h2>When</h2>
      <Segmented<When>
        label="When"
        testid="job-when"
        value={mode}
        options={[
          ['schedule', 'Schedule'],
          ['webhook', 'Webhook'],
        ]}
        onChange={(next) => {
          if (next === mode) return;
          const stored = draft.base?.trigger;
          const type =
            next === 'webhook' ? 'webhook' : stored?.type === 'recurrence' ? 'recurrence' : 'cron';
          update((d) => withTriggerType(d, type, zone));
        }}
      />
      {trigger.type === 'cron' || trigger.type === 'recurrence' ? (
        <ScheduleBox {...props} trigger={trigger} />
      ) : trigger.group !== undefined ? (
        <p>Listens on a group of webhooks.</p>
      ) : (
        <WebhookSection {...props} address={trigger.address ?? ''} />
      )}
    </section>
  );
}
