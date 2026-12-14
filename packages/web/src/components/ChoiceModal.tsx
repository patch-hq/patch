// ChoiceModal — the one modal for "pick one of these" (spec/14 § Choice modal).
// Driven by `choose()` in stores/choiceStore. Arrow keys move the highlight,
// ⏎ picks it, Esc or the backdrop cancels. With a search field, typing filters
// the options and, when the caller allows it, offers to create what was typed.

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Check, Plus, Search } from 'lucide-react';
import { useChoiceStore, type ChoiceResult } from '../stores/choiceStore.js';
import { ModalOverlay } from './ModalOverlay.js';

type Row =
  | { kind: 'option'; id: string; label: string; section?: string; current: boolean }
  | { kind: 'create'; name: string; label: string }
  | { kind: 'add'; label: string };

export function ChoiceModal(): JSX.Element | null {
  const dialog = useChoiceStore((s) => s.dialog);
  const resolve = useChoiceStore((s) => s.resolve);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  const rows = useMemo((): Row[] => {
    if (!dialog) return [];
    const q = query.trim().toLowerCase();
    const opts: Row[] = dialog.options
      .filter((o) => q === '' || o.label.toLowerCase().includes(q))
      .map((o) => ({
        kind: 'option',
        id: o.id,
        label: o.label,
        ...(o.section !== undefined ? { section: o.section } : {}),
        current: o.current === true,
      }));
    const create = dialog.search?.createLabel;
    const exact = dialog.options.some((o) => o.label.trim().toLowerCase() === q);
    if (q !== '' && create && !exact) {
      opts.push({ kind: 'create', name: query.trim(), label: create(query.trim()) });
    } else if (q === '' && dialog.addLabel !== undefined) {
      opts.push({ kind: 'add', label: dialog.addLabel });
    }
    return opts;
  }, [dialog, query]);

  useEffect(() => {
    if (!dialog) return;
    setQuery('');
    // Start on the first option that is not the current one: that is the move people make.
    const first = dialog.options.findIndex((o) => o.current !== true);
    setActive(first === -1 ? 0 : first);
    (inputRef.current ?? cardRef.current)?.focus();
  }, [dialog?.id, dialog]);

  useEffect(() => {
    setActive((a) => Math.min(a, Math.max(rows.length - 1, 0)));
  }, [rows.length]);

  if (!dialog) return null;

  const pick = (row: Row | undefined): void => {
    if (!row) return;
    const r: ChoiceResult =
      row.kind === 'option'
        ? { kind: 'option', id: row.id }
        : row.kind === 'create'
          ? { kind: 'create', name: row.name }
          : { kind: 'add' };
    resolve(r);
  };

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      resolve(null);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(rows[active]);
    }
  };

  return (
    <ModalOverlay testId="choice-modal-overlay">
      <div
        className="modal-backdrop"
        data-testid="choice-modal-backdrop"
        onClick={() => resolve(null)}
      />
      <div
        ref={cardRef}
        className="modal-card choice-modal"
        data-testid="choice-modal"
        role="dialog"
        aria-modal="true"
        aria-label={dialog.title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <h2 className="modal-title">{dialog.title}</h2>
        {dialog.subtitle !== undefined ? (
          <p className="choice-sub" data-testid="choice-subtitle">
            {dialog.subtitle}
          </p>
        ) : null}
        {dialog.search !== undefined ? (
          <label className="choice-search">
            <Search size={15} aria-hidden />
            <input
              ref={inputRef}
              className="prompt-modal-input"
              data-testid="choice-search"
              type="text"
              value={query}
              placeholder={dialog.search.placeholder}
              aria-label={dialog.search.placeholder}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
            />
          </label>
        ) : null}
        <div className="choice-list" role="listbox" aria-label={dialog.title}>
          {rows.map((row, i) => {
            const prev = rows[i - 1];
            const heading =
              row.kind === 'option' &&
              row.section !== undefined &&
              (prev?.kind !== 'option' || prev.section !== row.section) ? (
                <div className="choice-sec" key={`sec/${row.section}/${i}`} role="presentation">
                  {row.section}
                </div>
              ) : null;
            const id = row.kind === 'option' ? row.id : row.kind;
            return [
              heading,
              <button
                key={`row/${id}`}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`choice-opt${row.kind !== 'option' ? ' choice-create' : ''}${row.kind === 'option' && row.current ? ' is-current' : ''}${i === active ? ' is-active' : ''}`}
                data-testid={`choice-${id}`}
                onMouseMove={() => setActive(i)}
                onClick={() => pick(row)}
              >
                {row.kind !== 'option' ? <Plus size={14} aria-hidden /> : null}
                <span>{row.label}</span>
                {row.kind === 'option' && row.current ? (
                  <Check size={14} className="menu-tick" aria-hidden />
                ) : null}
              </button>,
            ];
          })}
          {rows.length === 0 ? <div className="choice-none">No matches</div> : null}
        </div>
        <div className="modal-actions choice-actions">
          {(dialog.actions ?? []).map((a) => (
            <button
              key={a.id}
              type="button"
              className="btn btn-lg"
              data-testid={`choice-action-${a.id}`}
              onClick={() => resolve({ kind: 'action', id: a.id })}
            >
              {a.label}
            </button>
          ))}
          <span className="choice-spacer" />
          <button
            type="button"
            className="btn btn-lg"
            data-testid="choice-cancel"
            onClick={() => resolve(null)}
          >
            Cancel
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
