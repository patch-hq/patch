// The job action's Prompt box (spec/08 ## Action, spec/14 § Jobs view). A prompt runs to
// several paragraphs, so the plain textarea gains: Write / Preview, bold / heading / list,
// a find bar that steps through matches, and, when the caller says what values the job
// has, an Insert value menu, values drawn as chips (unknown ones red, with the nearest real
// name under the box) and a Preview with the values filled in. The textarea stays the single
// source of truth: a copy of the text sits under it, transparent-on-top, and draws the chips.

import type { JSX } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bold, Heading, List, Maximize2, Search } from 'lucide-react';
import {
  insertValue,
  insertValues,
  previewParts,
  unknownNames,
  type ValueContext,
  type ValueItem,
} from '@patch/client';
import { bold, bullets, heading, type MarkdownEdit } from './markdownToolbar.js';
import { InsertValueMenu } from './InsertValueMenu.js';
import { Markdown } from './Markdown.js';

/** Start offsets of every case-insensitive occurrence of `query` in `text`. */
export function findMatches(text: string, query: string): number[] {
  if (query === '') return [];
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
    out.push(i);
  }
  return out;
}

const TOOLS: ReadonlyArray<readonly [string, typeof Bold, MarkdownEdit]> = [
  ['Bold', Bold, bold],
  ['Heading', Heading, heading],
  ['Bulleted list', List, bullets],
];

const TAG = /\{\{[^}]*\}\}/g;

/** The prompt cut into plain text and `{{value}}` chips; the ones in `bad` are the tags the job cannot fill. */
function chips(text: string, bad: ReadonlySet<number>): JSX.Element[] {
  const out: JSX.Element[] = [];
  let from = 0;
  for (const m of text.matchAll(TAG)) {
    const at = m.index ?? 0;
    if (at > from) out.push(<span key={`t${from}`}>{text.slice(from, at)}</span>);
    out.push(
      <span
        key={`c${at}`}
        className={bad.has(at) ? 'pe-chip bad' : 'pe-chip'}
        data-testid="pe-chip"
      >
        {m[0]}
      </span>,
    );
    from = at + m[0].length;
  }
  if (from < text.length) out.push(<span key={`t${from}`}>{text.slice(from)}</span>);
  return out;
}

export function PromptEditor({
  value,
  onChange,
  testid,
  values,
  onExpand,
  rows = 12,
}: {
  value: string;
  onChange: (next: string) => void;
  testid: string;
  /** What the job has to fill a prompt with. Without it the box is plain text with no Insert value. */
  values?: ValueContext;
  /** Opens the prompt full size, somewhere else. */
  onExpand?: () => void;
  /** The least height, in lines. */
  rows?: number;
}): JSX.Element {
  const [preview, setPreview] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const selection = useRef<[number, number] | null>(null);
  // Where the cursor was when focus last left the box: Insert value puts the value there.
  const lastSelection = useRef<[number, number] | null>(null);

  const unknown = useMemo(() => (values ? unknownNames(value, values) : []), [value, values]);
  const bad = useMemo(() => new Set(unknown.map((u) => u.start)), [unknown]);
  const groups = useMemo(() => (values ? insertValues(values) : []), [values]);
  const filled = useMemo(
    () => (preview && values ? previewParts(value, values) : null),
    [preview, values, value],
  );

  const run = (edit: MarkdownEdit): void => {
    const area = areaRef.current;
    if (area === null) return;
    const out = edit(value, area.selectionStart, area.selectionEnd);
    selection.current = [out.start, out.end];
    onChange(out.text);
  };

  const pick = (item: ValueItem, skipIfEmpty: boolean): void => {
    const [start, end] = lastSelection.current ?? [value.length, value.length];
    const out = insertValue(value, { start, end }, item, skipIfEmpty);
    selection.current = [out.cursor, out.cursor];
    onChange(out.text);
  };

  const backToText = (): void => {
    const area = areaRef.current;
    if (area === null) return;
    const [s, e] = lastSelection.current ?? [value.length, value.length];
    area.focus();
    area.setSelectionRange(s, e);
  };

  // The selection can only be set once the new text is in the textarea.
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (area === null || selection.current === null) return;
    area.focus();
    area.setSelectionRange(...selection.current);
    selection.current = null;
  }, [value]);

  const matches = useMemo(() => findMatches(value, query), [value, query]);
  const current = matches.length === 0 ? -1 : Math.min(index, matches.length - 1);

  const select = (i: number): void => {
    const area = areaRef.current;
    const at = matches[i];
    if (area === null || at === undefined) return;
    area.setSelectionRange(at, at + query.length);
    // A selection scrolls into view only while the textarea has focus.
    area.focus();
    findRef.current?.focus();
  };

  const step = (dir: 1 | -1): void => {
    if (matches.length === 0) return;
    const next = (current + dir + matches.length) % matches.length;
    setIndex(next);
    select(next);
  };

  useEffect(() => {
    if (findOpen) findRef.current?.focus();
  }, [findOpen]);

  const closeFind = (): void => {
    setFindOpen(false);
    setQuery('');
    setIndex(0);
  };

  const remember = (): void => {
    const area = areaRef.current;
    if (area) lastSelection.current = [area.selectionStart, area.selectionEnd];
  };

  return (
    <div className="prompt-editor" data-testid={`${testid}-editor`}>
      <div className="pe-bar">
        <div role="tablist" className="jf-seg pe-tabs">
          <button
            type="button"
            role="tab"
            className={preview ? undefined : 'on'}
            aria-selected={!preview}
            data-testid={`${testid}-write`}
            onClick={() => setPreview(false)}
          >
            Write
          </button>
          <button
            type="button"
            role="tab"
            className={preview ? 'on' : undefined}
            aria-selected={preview}
            data-testid={`${testid}-preview-tab`}
            onClick={() => setPreview(true)}
          >
            Preview
          </button>
        </div>
        {preview
          ? null
          : TOOLS.map(([label, Icon, edit]) => (
              <button
                key={label}
                type="button"
                className="jf-icon pe-format"
                aria-label={label}
                title={label}
                // Keep the textarea's selection: a button takes focus on mousedown.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(edit)}
              >
                <Icon size={16} aria-hidden />
              </button>
            ))}
        <span className="jf-bar-gap" />
        {!preview ? (
          <button
            type="button"
            className="jf-icon"
            aria-label="Find"
            title="Find"
            aria-expanded={findOpen}
            data-testid={`${testid}-find-toggle`}
            onClick={() => (findOpen ? closeFind() : setFindOpen(true))}
          >
            <Search size={16} aria-hidden />
          </button>
        ) : null}
        {values ? (
          <InsertValueMenu groups={groups} onPick={pick} onClose={backToText} testid={testid} />
        ) : null}
        {onExpand ? (
          <button
            type="button"
            className="jf-icon"
            aria-label="Open in a tab"
            title="Open in a tab"
            data-testid={`${testid}-expand`}
            onClick={onExpand}
          >
            <Maximize2 size={16} aria-hidden />
          </button>
        ) : null}
      </div>
      {findOpen && !preview ? (
        <div className="pe-find" data-testid={`${testid}-find`}>
          <input
            ref={findRef}
            className="jf-input"
            value={query}
            placeholder="Find in prompt"
            aria-label="Find in prompt"
            data-testid={`${testid}-find-input`}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                // Enter steps through matches; it must not submit the job form.
                e.preventDefault();
                e.stopPropagation();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeFind();
              }
            }}
          />
          <span className="pe-count" data-testid={`${testid}-find-count`}>
            {query === ''
              ? ''
              : matches.length === 0
                ? 'No matches'
                : `${current + 1} of ${matches.length}`}
          </span>
          <button
            type="button"
            className="jf-tb"
            aria-label="Previous match"
            data-testid={`${testid}-find-prev`}
            onClick={() => step(-1)}
          >
            Prev
          </button>
          <button
            type="button"
            className="jf-tb"
            aria-label="Next match"
            data-testid={`${testid}-find-next`}
            onClick={() => step(1)}
          >
            Next
          </button>
        </div>
      ) : null}
      {/* The textarea stays mounted under Preview so its selection survives. */}
      <div className="pe-field" style={{ minHeight: `${rows * 1.65 + 2.4}em` }} hidden={preview}>
        <div className="pe-mirror" aria-hidden>
          {chips(value, bad)}
          {'\n'}
        </div>
        <textarea
          ref={areaRef}
          className="job-prompt pe-area"
          value={value}
          spellCheck
          onChange={(e) => onChange(e.target.value)}
          onSelect={remember}
          onBlur={remember}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
              e.preventDefault();
              e.stopPropagation();
              setFindOpen(true);
              findRef.current?.focus();
            }
          }}
          data-testid={testid}
        />
      </div>
      {preview ? (
        <div className="pe-preview" data-testid={`${testid}-preview`}>
          {filled ? (
            filled.map((p, i) =>
              p.filled ? (
                <span key={i} className="pe-filled" data-testid="pe-filled">
                  {p.text}
                </span>
              ) : (
                <span key={i}>{p.text}</span>
              ),
            )
          ) : values ? (
            <span className="jf-problem">This prompt cannot be read as a template</span>
          ) : value.trim() === '' ? null : (
            <Markdown content={value} />
          )}
        </div>
      ) : null}
      {unknown.length > 0 && !preview ? (
        <div className="pe-unknown" role="alert" data-testid={`${testid}-unknown`}>
          {unknown.map((u) => (
            <div key={u.start}>{u.message}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
