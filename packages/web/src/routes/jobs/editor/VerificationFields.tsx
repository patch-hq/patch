import type { JSX } from 'react';
import type { WebhookCheck } from '@patch/wire/jobs';
import { Field, Segmented } from './Field.js';
import { MoreCheckOptions } from './MoreCheckOptions.js';
import { type AddressSettings, type CheckType, withCheck, withCheckType } from '@patch/client';
import { Select } from '../../../components/Select.js';

/** Verification: the kind of check, its essential fields stacked, then the rest under More options. */
export function VerificationFields<T extends AddressSettings>({
  trigger,
  setTrigger,
}: {
  trigger: T;
  setTrigger(next: T): void;
}): JSX.Element {
  const { check } = trigger;
  const setCheck = (next: WebhookCheck): void => setTrigger(withCheck(trigger, next));
  return (
    <details className="je-fold" data-testid="job-verification">
      <summary>Verification</summary>
      <Field label="Check" group>
        <Segmented<CheckType>
          label="Check"
          testid="job-check-type"
          value={check.type}
          options={[
            ['none', 'None'],
            ['token', 'Token'],
            ['signature', 'Signature'],
          ]}
          onChange={(next) => setTrigger(withCheckType(trigger, next))}
        />
      </Field>
      {check.type === 'token' ? (
        <>
          <Field label="Read from">
            <Select
              value={check.from.in}
              data-testid="job-check-token-in"
              onChange={(e) =>
                setCheck({
                  ...check,
                  from: { ...check.from, in: e.target.value as 'header' | 'query' | 'body' },
                })
              }
            >
              <option value="header">A header</option>
              <option value="query">A query value</option>
              <option value="body">A body field</option>
            </Select>
          </Field>
          <Field label="Name">
            <input
              value={check.from.name}
              data-testid="job-check-token-name"
              onChange={(e) =>
                setCheck({ ...check, from: { ...check.from, name: e.target.value } })
              }
            />
          </Field>
          <Field label="Starts with">
            <input
              value={check.prefix ?? ''}
              data-testid="job-check-token-prefix"
              onChange={(e) => {
                const { prefix: _p, ...rest } = check;
                setCheck(e.target.value === '' ? rest : { ...rest, prefix: e.target.value });
              }}
            />
          </Field>
        </>
      ) : null}
      {check.type === 'signature' ? (
        <>
          <Field label="Signature header">
            <input
              value={check.header}
              data-testid="job-check-header"
              onChange={(e) => setCheck({ ...check, header: e.target.value })}
            />
          </Field>
          <MoreCheckOptions
            check={check}
            edit={setCheck}
            handshake={trigger.handshake}
            onHandshake={(h) => {
              const { handshake: _h, ...rest } = trigger;
              setTrigger((h ? { ...rest, handshake: h } : rest) as T);
            }}
          />
        </>
      ) : null}
    </details>
  );
}
