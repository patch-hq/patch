import { candidates, keyText } from '@patch/client';
import { useState, type JSX } from 'react';
import type { WebhookLast } from '@patch/wire/jobs';
import { Field } from './Field.js';
import { Tag } from '../../../components/Tag.js';

/** "Item is": the field one chat per item is keyed on, picked from the last request. */
export function FieldPicker({
  value,
  last,
  onChange,
}: {
  value: string;
  last: WebhookLast | undefined;
  onChange(key: string): void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const all = candidates(last);
  const shown = all.filter((c) => c.label.toLowerCase().includes(query.toLowerCase())).slice(0, 12);
  return (
    <Field label="Item is" group>
      <div className="je-picker-row">
        <Tag className="je-fieldchip" data-testid="job-item-chip">
          {keyText(value)}
        </Tag>
        <button
          type="button"
          className="link-btn"
          data-testid="job-item-change"
          onClick={() => setOpen(!open)}
        >
          Change
        </button>
      </div>
      {open ? (
        <div className="je-picker" data-testid="job-item-picker">
          <input
            autoFocus
            value={query}
            placeholder="Search fields"
            aria-label="Search fields"
            data-testid="job-item-search"
            onChange={(e) => setQuery(e.target.value)}
          />
          {all.length === 0 ? (
            <p className="je-muted">No request received yet.</p>
          ) : (
            <>
              <p className="je-picker-head">From the last request</p>
              {shown.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  className="je-picker-item"
                  data-testid="job-item-option"
                  onClick={() => {
                    onChange(c.key);
                    setOpen(false);
                    setQuery('');
                  }}
                >
                  <code>{c.label}</code>
                  <span>{c.value.slice(0, 40)}</span>
                </button>
              ))}
            </>
          )}
        </div>
      ) : null}
    </Field>
  );
}
