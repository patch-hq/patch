// Settings → Prompts: every instruction Patch gives an AI, in one place. A row is one prompt (a
// tool and its parameters are one row); Edit opens the text with the slots the code fills in, a
// word diff against the default, and Reset. An edit is one stored override per prompt id in the
// shared settings, so it reaches every host from the next turn. The feature pages, chat notes and
// goal rows link here with `?prompt=<id>`, and that row is shown first.

import React from 'react';
import { Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { PromptEntry, PromptOverrides } from '@patch/wire';
import { fonts, space, typography, useTheme } from '../../lib/theme';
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
} from '../../lib/prompts';
import { SettingsSection } from '../SettingsSection';
import { Row } from '../ui/Row';
import { StateChip } from '../ui/StateChip';
import { NoticeRow } from './hostText';
import { SettingsPage } from './SettingsPage';
import { savePrompts } from './sharedWrite';
import { Chips, Field, SettingsButton, WithSettings } from './ui';

type Filter = 'All' | 'Edited';
/** A group longer than this shows its first rows and "N more". */
const SHOWN = 3;

const ROWS = promptRows();

export function PromptsPage(): React.ReactElement {
  return (
    <SettingsPage title="Prompts" testID="settings-prompts-page">
      <WithSettings testID="prompts-loading">
        {(data) => <PromptsBody overrides={data.preferences.promptOverrides} />}
      </WithSettings>
    </SettingsPage>
  );
}

function PromptsBody({ overrides }: { overrides: PromptOverrides }): React.ReactElement {
  const { prompt } = useLocalSearchParams<{ prompt?: string }>();
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<Filter>('All');
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());

  const edited = ROWS.filter((r) => rowEdited(r, overrides)).length;
  const targetRow = prompt === undefined ? undefined : rowIdFor(prompt);
  const target = ROWS.find((r) => r.id === targetRow);
  const visible = ROWS.filter(
    (r) => (filter === 'All' || rowEdited(r, overrides)) && rowMatches(r, overrides, query),
  );
  const searching = query.trim() !== '' || filter === 'Edited';

  return (
    <>
      <View style={{ gap: space.sm, marginBottom: space.lg }}>
        <Field
          testID="prompts-search"
          accessibilityLabel="Search prompts"
          placeholder="Search prompts"
          value={query}
          onChangeText={setQuery}
          returnKeyType="search"
        />
        <Chips<Filter>
          options={['All', 'Edited']}
          selected={filter}
          onSelect={setFilter}
          testIDPrefix="prompts-filter"
          labelPrefix="Show"
          labelOf={(o) => (o === 'All' ? `All ${ROWS.length}` : `Edited ${edited}`)}
        />
      </View>
      {target !== undefined && !searching ? (
        <SettingsSection testID="prompts-linked">
          <PromptItem row={target} overrides={overrides} linked />
        </SettingsSection>
      ) : null}
      {visible.length === 0 ? (
        <SettingsSection>
          <NoticeRow text="No prompts match" testID="prompts-none" />
        </SettingsSection>
      ) : (
        promptGroups(visible).map(({ group, rows }) => {
          const list = rows.filter((r) => searching || r.id !== target?.id);
          if (list.length === 0) return null;
          const open = searching || list.length <= SHOWN + 1 || expanded.has(group);
          const shown = open ? list : list.slice(0, SHOWN);
          return (
            <SettingsSection title={group} key={group} testID={`prompts-group-${group}`}>
              {shown.map((row) => (
                <PromptItem key={row.id} row={row} overrides={overrides} />
              ))}
              {open ? null : (
                <Row
                  testID={`prompts-more-${group}`}
                  title={`${list.length - SHOWN} more`}
                  onPress={() => setExpanded(new Set([...expanded, group]))}
                />
              )}
            </SettingsSection>
          );
        })
      )}
    </>
  );
}

/** One prompt as a row: title, whether it is edited, where it is not sent, a preview, and Edit. */
function PromptItem({
  row,
  overrides,
  linked = false,
}: {
  row: PromptRowModel;
  overrides: PromptOverrides;
  /** The page was opened from a link to this row. */
  linked?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const [editing, setEditing] = React.useState(false);
  const main = row.entries[0]!;
  const edited = rowEdited(row, overrides);
  const preview = promptText(main, overrides).split('\n')[0] ?? '';
  const missing = [...new Set(row.entries.flatMap(notSentTo))];
  const moved = row.entries.some((e) => {
    const o = overrides[e.id];
    return o !== undefined && o.baseHash !== hashText(e.default);
  });
  const marks = [
    ...(moved ? [{ key: 'moved', text: 'Default has changed since' }] : []),
    ...missing.map((name) => ({ key: `not-sent-${name}`, text: `Not sent to ${name}` })),
    ...(main.sentTo.condition !== undefined
      ? [{ key: 'condition', text: main.sentTo.condition }]
      : []),
  ];
  return (
    <Row
      testID={`prompt-${row.id}`}
      title={row.title}
      titleColor={linked ? colors.leaf : undefined}
      subtitle={row.readBy}
      stack={editing}
      right={
        editing ? undefined : (
          <>
            <StateChip tone={edited ? 'ok' : 'quiet'} testID={`prompt-${row.id}-state`}>
              {edited ? 'Edited' : 'Default'}
            </StateChip>
            <SettingsButton
              testID={`prompt-${row.id}-edit`}
              label="Edit"
              variant="quiet"
              onPress={() => setEditing(true)}
            />
          </>
        )
      }
    >
      {marks.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: 2 }}>
          {marks.map((m) => (
            <StateChip key={m.key} tone="warn" testID={`prompt-${row.id}-${m.key}`}>
              {m.text}
            </StateChip>
          ))}
        </View>
      ) : null}
      {editing ? (
        <PromptEditor row={row} overrides={overrides} onClose={() => setEditing(false)} />
      ) : (
        <Text
          numberOfLines={1}
          testID={`prompt-${row.id}-shown`}
          style={{ ...typography.code, color: colors.ink3, marginTop: 2 }}
        >
          {preview === '' ? 'Empty' : preview}
        </Text>
      )}
    </Row>
  );
}

function PromptEditor({
  row,
  overrides,
  onClose,
}: {
  row: PromptRowModel;
  overrides: PromptOverrides;
  onClose: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const [draft, setDraft] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(row.entries.map((e) => [e.id, promptText(e, overrides)])),
  );
  const [comparing, setComparing] = React.useState(false);
  const [problems, setProblems] = React.useState<Map<string, string[]>>(new Map());
  const [rest, setRest] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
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
    const patch: Parameters<typeof savePrompts>[0] = {};
    for (const e of changed) {
      patch[e.id] =
        draft[e.id] === e.default
          ? null
          : { text: draft[e.id]!, baseHash: hashText(e.default), editedAt: Date.now() };
    }
    void run(patch);
  };
  const reset = (): void => {
    const patch: Parameters<typeof savePrompts>[0] = {};
    for (const e of row.entries) if (isEdited(e.id, overrides)) patch[e.id] = null;
    void run(patch);
  };

  return (
    <View style={{ gap: space.sm, marginTop: space.sm }}>
      {row.entries.map((e, i) => (
        <View key={e.id} style={{ gap: space.xs }}>
          {row.entries.length > 1 ? (
            <Text style={{ ...typography.meta, color: colors.ink3 }}>
              {i === 0 ? 'Description' : e.title.split(' · ')[1]}
            </Text>
          ) : null}
          <Field
            testID={`prompt-${e.id}-text`}
            accessibilityLabel={e.title}
            code
            multiline
            autoFocus={i === 0}
            value={draft[e.id]}
            onChangeText={(t) => setDraft({ ...draft, [e.id]: t })}
            style={{ minHeight: i === 0 ? 180 : 70, textAlignVertical: 'top' }}
          />
          {e.slots.length > 0 ? (
            <View
              testID={`prompt-${e.id}-slots`}
              style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}
            >
              {e.slots.map((s) => (
                <Text
                  key={s.name}
                  accessibilityLabel={`${s.name}: ${s.meaning}`}
                  style={{
                    ...typography.code,
                    color: s.required ? colors.leafSoft : colors.ink3,
                    borderWidth: 1,
                    borderColor: s.required ? colors.leaf : colors.divider,
                    borderRadius: 12,
                    paddingHorizontal: space.sm,
                    overflow: 'hidden',
                  }}
                >{`{${s.name}}`}</Text>
              ))}
            </View>
          ) : null}
          {comparing ? <Diff from={e.default} to={draft[e.id]!} id={e.id} /> : null}
          {problems.get(e.id)?.map((p) => (
            <Text
              key={p}
              testID={`prompt-${e.id}-problem`}
              accessibilityRole="alert"
              style={{ ...typography.meta, color: colors.red }}
            >
              {p}
            </Text>
          ))}
        </View>
      ))}
      {rest.map((p) => (
        <Text
          key={p}
          testID={`prompt-${row.id}-problem`}
          accessibilityRole="alert"
          style={{ ...typography.meta, color: colors.red }}
        >
          {p}
        </Text>
      ))}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        <SettingsButton
          testID={`prompt-${row.id}-save`}
          label="Save"
          disabled={!canSave}
          onPress={save}
        />
        <SettingsButton
          testID={`prompt-${row.id}-cancel`}
          label="Cancel"
          variant="quiet"
          onPress={onClose}
        />
        <SettingsButton
          testID={`prompt-${row.id}-compare`}
          label="Compare with default"
          variant="quiet"
          onPress={() => setComparing(!comparing)}
        />
        {differs.length > 0 || row.entries.some((e) => isEdited(e.id, overrides)) ? (
          <SettingsButton
            testID={`prompt-${row.id}-reset`}
            label="Reset to default"
            variant="danger"
            disabled={saving}
            onPress={reset}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The default against the text being edited: what the edit removes and what it adds. */
function Diff({ from, to, id }: { from: string; to: string; id: string }): React.ReactElement {
  const colors = useTheme();
  const parts = wordDiff(from, to);
  const same = parts.every((p) => p.kind === 'same');
  return (
    <Text
      testID={`prompt-${id}-diff`}
      style={{
        ...typography.code,
        color: colors.ink2,
        backgroundColor: colors.bgSoft,
        padding: space.sm,
        borderRadius: 6,
        fontFamily: fonts.mono,
      }}
    >
      {same
        ? 'Same as the default'
        : parts.map((p, i) => (
            <Text
              key={i}
              style={
                p.kind === 'added'
                  ? { color: colors.leaf, fontWeight: '600' }
                  : p.kind === 'removed'
                    ? { color: colors.red, textDecorationLine: 'line-through' }
                    : undefined
              }
            >
              {p.text}
            </Text>
          ))}
    </Text>
  );
}
