import type { JSX } from 'react';
import type { WebhookHandshake, WebhookSource } from '@patch/wire/jobs';
import { Field } from './Field.js';
import { type Signature } from '@patch/client';
import { Select } from '../../../components/Select.js';

type Edit = (next: Signature) => void;
type Where = 'none' | 'sigkey' | 'header' | 'query' | 'body';

const AGES: ReadonlyArray<readonly [number | '', string]> = [
  ['', 'Never'],
  [60, '1 minute'],
  [300, '5 minutes'],
  [900, '15 minutes'],
  [3600, '1 hour'],
];

function whereOf(check: Signature): Where {
  const src = check.timestamp?.source;
  if (!src) return 'none';
  return src.key !== undefined &&
    src.in === 'header' &&
    src.name.toLowerCase() === check.header.toLowerCase()
    ? 'sigkey'
    : src.in;
}

function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
  testid,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange(next: T): void;
  testid: string;
}): JSX.Element {
  return (
    <Field label={label}>
      <Select value={value} data-testid={testid} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function Text({
  label,
  value,
  onChange,
  testid,
  placeholder,
}: {
  label: string;
  value: string;
  onChange(next: string): void;
  testid: string;
  placeholder?: string;
}): JSX.Element {
  return (
    <Field label={label}>
      <input
        value={value}
        placeholder={placeholder ?? ''}
        data-testid={testid}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** Drop a key, so an emptied optional setting is absent rather than blank. */
function without<T extends object>(o: T, key: keyof T): T {
  const { [key]: _drop, ...rest } = o;
  return rest as T;
}

function TimestampFields({ check, edit }: { check: Signature; edit: Edit }): JSX.Element {
  const where = whereOf(check);
  const ts = check.timestamp;
  const set = (source: WebhookSource): void =>
    edit({ ...check, timestamp: { source, unit: ts?.unit ?? 'seconds' } });
  return (
    <>
      <Pick<Where>
        label="Timestamp comes from"
        testid="job-check-timestamp"
        value={where}
        options={[
          ['none', 'Not used'],
          ['sigkey', 'Signature header, the t= part'],
          ['header', 'A header'],
          ['query', 'A query value'],
          ['body', 'A body field'],
        ]}
        onChange={(next) => {
          if (next === 'none') return edit(without(check, 'timestamp'));
          if (next === 'sigkey') return set({ in: 'header', name: check.header, key: 't' });
          set({ in: next, name: '' });
        }}
      />
      {ts && where !== 'none' ? (
        <>
          <Text
            label={where === 'sigkey' ? 'Timestamp entry' : 'Timestamp name'}
            testid="job-check-timestamp-name"
            value={where === 'sigkey' ? (ts.source.key ?? '') : ts.source.name}
            onChange={(v) =>
              set(where === 'sigkey' ? { ...ts.source, key: v } : { ...ts.source, name: v })
            }
          />
          <Pick<'seconds' | 'milliseconds'>
            label="Timestamp unit"
            testid="job-check-timestamp-unit"
            value={ts.unit}
            options={[
              ['seconds', 'Seconds'],
              ['milliseconds', 'Milliseconds'],
            ]}
            onChange={(unit) => edit({ ...check, timestamp: { ...ts, unit } })}
          />
          <Pick<string>
            label="Reject if older than"
            testid="job-check-tolerance"
            value={String(check.tolerance ?? '')}
            options={AGES.map(([v, t]) => [String(v), t] as const)}
            onChange={(v) =>
              edit(v === '' ? without(check, 'tolerance') : { ...check, tolerance: Number(v) })
            }
          />
        </>
      ) : null}
    </>
  );
}

function HandshakeFields({
  value,
  onChange,
}: {
  value: WebhookHandshake | undefined;
  onChange(next: WebhookHandshake | undefined): void;
}): JSX.Element {
  const kind = value?.type ?? 'none';
  return (
    <>
      <Pick<'none' | 'echo' | 'saveSecret'>
        label="Handshake"
        testid="job-handshake"
        value={kind}
        options={[
          ['none', 'None'],
          ['echo', 'Echo a value back'],
          ['saveSecret', 'Save the first value as the secret'],
        ]}
        onChange={(next) =>
          onChange(
            next === 'none'
              ? undefined
              : next === 'echo'
                ? {
                    type: 'echo',
                    when: { field: 'type', is: '' },
                    value: 'challenge',
                    reply: 'text',
                  }
                : { type: 'saveSecret', field: 'verification_token' },
          )
        }
      />
      {value?.type === 'echo' ? (
        <>
          <Text
            label="When this field"
            testid="job-handshake-field"
            value={value.when.field}
            onChange={(field) => onChange({ ...value, when: { ...value.when, field } })}
          />
          <Text
            label="Is"
            testid="job-handshake-is"
            value={value.when.is}
            onChange={(is) => onChange({ ...value, when: { ...value.when, is } })}
          />
          <Text
            label="Send back this field"
            testid="job-handshake-value"
            value={value.value}
            onChange={(v) => onChange({ ...value, value: v })}
          />
          <Pick<'text' | 'json'>
            label="Send it as"
            testid="job-handshake-reply"
            value={value.reply}
            options={[
              ['text', 'Plain text'],
              ['json', 'JSON'],
            ]}
            onChange={(reply) => onChange({ ...value, reply })}
          />
        </>
      ) : null}
      {value?.type === 'saveSecret' ? (
        <Text
          label="Secret is in this field"
          testid="job-handshake-secret-field"
          value={value.field}
          onChange={(field) => onChange({ ...value, field })}
        />
      ) : null}
    </>
  );
}

/** The rarely-changed settings of a signature check, one per line. */
export function MoreCheckOptions({
  check,
  edit,
  handshake,
  onHandshake,
}: {
  check: Signature;
  edit: Edit;
  handshake: WebhookHandshake | undefined;
  onHandshake(next: WebhookHandshake | undefined): void;
}): JSX.Element {
  const fmt = check.secretFormat;
  const needsId = (check.content ?? '').includes('{id}');
  return (
    <details className="je-fold" data-testid="job-check-more">
      <summary>More options</summary>
      <Pick<Signature['hash']>
        label="Hash"
        testid="job-check-hash"
        value={check.hash}
        options={[
          ['sha256', 'SHA-256'],
          ['sha1', 'SHA-1'],
          ['sha512', 'SHA-512'],
        ]}
        onChange={(hash) => edit({ ...check, hash })}
      />
      <Pick<Signature['encoding']>
        label="Encoding"
        testid="job-check-encoding"
        value={check.encoding}
        options={[
          ['hex', 'Hex'],
          ['base64', 'Base64'],
        ]}
        onChange={(encoding) => edit({ ...check, encoding })}
      />
      <Text
        label="Signature starts with"
        testid="job-check-prefix"
        value={check.prefix ?? ''}
        onChange={(v) => edit(v === '' ? without(check, 'prefix') : { ...check, prefix: v })}
      />
      <Text
        label="Signed text"
        testid="job-check-content"
        placeholder="{body}"
        value={check.content ?? ''}
        onChange={(v) => edit(v === '' ? without(check, 'content') : { ...check, content: v })}
      />
      {needsId ? (
        <Text
          label="Id header"
          testid="job-check-id"
          value={check.id?.name ?? ''}
          onChange={(name) => edit({ ...check, id: { in: 'header', name } })}
        />
      ) : null}
      <TimestampFields check={check} edit={edit} />
      {check.separator !== undefined || check.prefix !== undefined ? (
        <Text
          label="Several signatures separator"
          testid="job-check-separator"
          value={check.separator ?? ''}
          onChange={(v) =>
            edit(v === '' ? without(check, 'separator') : { ...check, separator: v })
          }
        />
      ) : null}
      <Pick<'text' | 'base64'>
        label="Secret format"
        testid="job-check-secret-format"
        value={fmt?.encoding ?? 'text'}
        options={[
          ['text', 'Text'],
          ['base64', 'Base64'],
        ]}
        onChange={(encoding) =>
          edit(
            encoding === 'text' && fmt?.strip === undefined
              ? without(check, 'secretFormat')
              : { ...check, secretFormat: { ...fmt, encoding } },
          )
        }
      />
      {fmt ? (
        <Text
          label="Remove from the secret first"
          testid="job-check-secret-strip"
          value={fmt.strip ?? ''}
          onChange={(v) =>
            edit({
              ...check,
              secretFormat: v === '' ? { encoding: fmt.encoding } : { ...fmt, strip: v },
            })
          }
        />
      ) : null}
      <HandshakeFields value={handshake} onChange={onHandshake} />
    </details>
  );
}
