// Settings → Prompts: every instruction Patch gives an AI, in one place. A row is one prompt (a
// tool and its parameters are one row); Edit opens the text with the slots the code fills in, a
// word diff against the default, and Reset. An edit is one stored override per prompt id in the
// shared settings, so it reaches every host from the next turn. Each prompt has an anchor
// (`?prompt=<id>`), which the feature pages, chat notes and goal rows link to.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { PromptEntry, PromptOverrides } from '@patch/wire';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutLabel } from '../../lib/shortcuts.js';
import {
  hashText,
  isEdited,
  notSentTo,
  promptGroups,
  promptRows,
  promptText,
  rowEdited,
  rowIdFor,
  rowMatches,
  wordDiff,
  type PromptRowModel,
} from '../../lib/prompts.js';
import { savePrompts } from './sharedWrite.js';
import { Chip, Group, Pills, SettingsPage, useRequestedPrompt } from './ui.js';

type Filter = 'All' | 'Edited';
/** A group longer than this shows its first rows and "N more". */
const SHOWN = 3;

const ROWS = promptRows();

export function PromptsPage(): JSX.Element {
  const overrides = usePreferencesStore((s) => s.preferences.promptOverrides);
  const loaded = usePreferencesStore((s) => s.loaded);
  const target = useRequestedPrompt();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('All');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const edited = ROWS.filter((r) => rowEdited(r, overrides)).length;
  const targetRow = target === undefined ? undefined : rowIdFor(target);
  const visible = useMemo(
    () =>
      ROWS.filter(
        (r) => (filter === 'All' || rowEdited(r, overrides)) && rowMatches(r, overrides, query),
      ),
    [filter, overrides, query],
  );
  const searching = query.trim() !== '' || filter === 'Edited';

  return (
    <SettingsPage title="Prompts" testid="settings-prompts-page">
      <div className="set-mem-filter">
        <input
          type="search"
          aria-label="Search prompts"
          data-testid="prompts-search"
          placeholder="Search prompts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Pills
          label="Show"
          testid="prompts-filter"
          options={['All', 'Edited'] as const}
          value={filter}
          labels={{ All: `All ${ROWS.length}`, Edited: `Edited ${edited}` }}
          onChange={setFilter}
        />
      </div>
      {!loaded ? null : visible.length === 0 ? (
        <Group>
          <p className="set-note" data-testid="prompts-none">
            No prompts match.
          </p>
        </Group>
      ) : (
        promptGroups(visible).map(({ group, rows }) => {
          const open =
            searching ||
            rows.length <= SHOWN + 1 ||
            expanded.has(group) ||
            rows.some((r) => r.id === targetRow);
          const shown = open ? rows : rows.slice(0, SHOWN);
          return (
            <Group label={group} key={group} testid={`prompts-group-${group}`}>
              {shown.map((row) => (
                <PromptItem
                  key={row.id}
                  row={row}
                  overrides={overrides}
                  target={row.id === targetRow ? target : undefined}
                />
              ))}
              {open ? null : (
                <button
                  type="button"
                  className="set-row set-row-open prompts-more"
                  data-testid={`prompts-more-${group}`}
                  onClick={() => setExpanded(new Set([...expanded, group]))}
                >
                  <span>{rows.length - SHOWN} more</span>
                  <span aria-hidden>›</span>
                </button>
              )}
            </Group>
          );
        })
      )}
    </SettingsPage>
  );
}

/** One prompt as a row: title, whether it is edited, where it is read, a preview, and Edit. */
function PromptItem({
  row,
  overrides,
  target,
}: {
  row: PromptRowModel;
  overrides: PromptOverrides;
  /** Set when the page was opened from a link to this row (or to one of its parameters). */
  target: string | undefined;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const main = row.entries[0]!;
  const isTarget = target !== undefined;

  useEffect(() => {
    if (isTarget) ref.current?.scrollIntoView({ block: 'center' });
  }, [isTarget, target]);

  const edited = rowEdited(row, overrides);
  const moved = useDefaultMoved(row, overrides);
  const preview = promptText(main, overrides).split('\n')[0] ?? '';
  const missing = [...new Set(row.entries.flatMap(notSentTo))];

  return (
    <div
      ref={ref}
      id={row.id}
      className={`set-row${editing ? ' stack' : ''}${isTarget ? ' selected' : ''}`}
      data-testid={`prompt-${row.id}`}
      aria-current={isTarget ? 'location' : undefined}
    >
      <div className="set-row-head">
        <div className="set-row-text">
          <span className="set-row-title prompts-title">
            <span>{row.title}</span>
            <Chip state={edited ? 'on' : undefined} testid={`prompt-${row.id}-state`}>
              {edited ? 'Edited' : 'Default'}
            </Chip>
            {moved ? (
              <>
                {' '}
                <Chip testid={`prompt-${row.id}-moved`}>Default has changed since</Chip>
              </>
            ) : null}
            {missing.map((name) => (
              <span key={name}>
                {' '}
                <Chip state="wait" testid={`prompt-${row.id}-not-sent`}>
                  Not sent to {name}
                </Chip>
              </span>
            ))}
            {main.sentTo.condition !== undefined ? (
              <>
                {' '}
                <Chip testid={`prompt-${row.id}-condition`}>{main.sentTo.condition}</Chip>
              </>
            ) : null}
          </span>
          <span className="set-sub">{row.readBy}</span>
          {editing ? null : (
            <span
              className="set-sub set-preview prompts-mono"
              data-testid={`prompt-${row.id}-shown`}
            >
              {preview === '' ? 'Empty' : preview}
            </span>
          )}
        </div>
        {editing ? null : (
          <button
            type="button"
            className="btn"
            data-testid={`prompt-${row.id}-edit`}
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <PromptEditor row={row} overrides={overrides} onClose={() => setEditing(false)} />
      ) : null}
    </div>
  );
}

/** The saved edit was made against a default that Patch has since changed. */
function useDefaultMoved(row: PromptRowModel, overrides: PromptOverrides): boolean {
  const [moved, setMoved] = useState(false);
  const signature = row.entries.map((e) => `${e.id}:${overrides[e.id]?.baseHash ?? ''}`).join('|');
  useEffect(() => {
    let live = true;
    void (async () => {
      let any = false;
      for (const e of row.entries) {
        const o = overrides[e.id];
        if (o !== undefined && o.baseHash !== (await hashText(e.default))) any = true;
      }
      if (live) setMoved(any);
    })();
    return () => {
      live = false;
    };
    // `signature` stands for the overrides of this row's entries.
  }, [signature]);
  return moved;
}

function PromptEditor({
  row,
  overrides,
  onClose,
}: {
  row: PromptRowModel;
  overrides: PromptOverrides;
  onClose: () => void;
}): JSX.Element {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(row.entries.map((e) => [e.id, promptText(e, overrides)])),
  );
  const [comparing, setComparing] = useState(false);
  const [problems, setProblems] = useState<Map<string, string[]>>(new Map());
  const [rest, setRest] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const current = (e: PromptEntry): string => promptText(e, overrides);
  const changed = row.entries.filter((e) => draft[e.id] !== current(e));
  const differs = row.entries.filter((e) => draft[e.id] !== e.default);
  const blank = row.entries.some((e) => e.allowEmpty !== true && draft[e.id]!.trim() === '');
  const canSave = changed.length > 0 && !blank && !saving;

  const run = async (patch: Parameters<typeof savePrompts>[0]): Promise<void> => {
    setSaving(true);
    const result = await savePrompts(patch);
    setSaving(false);
    if (result.ok) onClose();
    else {
      setProblems(result.byId);
      setRest(result.rest);
    }
  };
  const save = (): void => {
    if (!canSave) return;
    void (async () => {
      const patch: Parameters<typeof savePrompts>[0] = {};
      for (const e of changed) {
        patch[e.id] =
          draft[e.id] === e.default
            ? null
            : { text: draft[e.id]!, baseHash: await hashText(e.default), editedAt: Date.now() };
      }
      await run(patch);
    })();
  };
  const reset = (): void => {
    const patch: Parameters<typeof savePrompts>[0] = {};
    for (const e of row.entries) if (isEdited(e.id, overrides)) patch[e.id] = null;
    void run(patch);
  };

  return (
    <>
      {row.entries.map((e, i) => (
        <div className="prompts-field" key={e.id}>
          {row.entries.length > 1 ? (
            <span className="set-sub">{i === 0 ? 'Description' : e.title.split(' · ')[1]}</span>
          ) : null}
          <textarea
            aria-label={e.title}
            data-testid={`prompt-${e.id}-text`}
            className="prompts-mono"
            value={draft[e.id]}
            rows={i === 0 ? 10 : 3}
            autoFocus={i === 0}
            onChange={(ev) => setDraft({ ...draft, [e.id]: ev.target.value })}
            onKeyDown={(ev) => {
              if (!isSubmitChord(ev)) return;
              ev.preventDefault();
              save();
            }}
          />
          {e.slots.length > 0 ? (
            <div className="prompts-slots" data-testid={`prompt-${e.id}-slots`}>
              Filled in when sent:
              {e.slots.map((s) => (
                <Chip key={s.name} state={s.required ? 'on' : undefined}>
                  <span title={s.meaning}>{`{${s.name}}`}</span>
                </Chip>
              ))}
            </div>
          ) : null}
          {comparing ? <Diff from={e.default} to={draft[e.id]!} id={e.id} /> : null}
          {problems.get(e.id)?.map((p) => (
            <p key={p} className="set-warning" role="alert" data-testid={`prompt-${e.id}-problem`}>
              {p}
            </p>
          ))}
        </div>
      ))}
      {rest.map((p) => (
        <p key={p} className="set-warning" role="alert" data-testid={`prompt-${row.id}-problem`}>
          {p}
        </p>
      ))}
      <div className="set-actions">
        {differs.length > 0 || row.entries.some((e) => isEdited(e.id, overrides)) ? (
          <button
            type="button"
            className="btn btn-ghost"
            data-testid={`prompt-${row.id}-reset`}
            disabled={saving}
            onClick={reset}
          >
            Reset to default
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost"
          data-testid={`prompt-${row.id}-compare`}
          aria-pressed={comparing}
          onClick={() => setComparing(!comparing)}
        >
          Compare with default
        </button>
        <span className="set-spacer" />
        <button
          type="button"
          className="btn btn-ghost"
          data-testid={`prompt-${row.id}-cancel`}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid={`prompt-${row.id}-save`}
          title={shortcutLabel('⌘↵')}
          disabled={!canSave}
          onClick={save}
        >
          Save
        </button>
      </div>
    </>
  );
}

/** The default against the text being edited: what the edit removes and what it adds. */
function Diff({ from, to, id }: { from: string; to: string; id: string }): JSX.Element {
  const parts = wordDiff(from, to);
  const same = parts.every((p) => p.kind === 'same');
  return (
    <pre className="prompts-diff prompts-mono" data-testid={`prompt-${id}-diff`}>
      {same
        ? 'Same as the default'
        : parts.map((p, i) =>
            p.kind === 'same' ? (
              <span key={i}>{p.text}</span>
            ) : p.kind === 'added' ? (
              <ins key={i}>{p.text}</ins>
            ) : (
              <del key={i}>{p.text}</del>
            ),
          )}
    </pre>
  );
}
