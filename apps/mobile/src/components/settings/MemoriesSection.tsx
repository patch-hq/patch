// Settings → Memories (design/settings-redesign): Claude Code's memories, one
// list for the whole account (spec/02 § Memories). Whether memory is on; then
// the memories — searchable, filtered by type and project, grouped by project.
// Tapping one opens it (MemoryDetail, app/settings/memory.tsx): its text to
// edit, and Delete, asked first.
//
// The list lives on the server and is read a page at a time; a memory's text is
// read when it is opened. Nothing is patched locally: a change goes to the
// server and the list is read again when it says memories changed.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { Alert, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { MemoryDetail as MemoryText, MemoryList } from '@patch/wire';
import { api } from '../../api/rest';
import {
  groupByScope,
  memoryMeta,
  memoryTitle,
  MEMORY_TYPES,
  scopeLabel,
  type MemoryTypeFilter,
} from '../../lib/memories';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { useMemoriesStore } from '../../stores/memoriesStore';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './hostText';
import { SettingsPage } from './SettingsPage';
import { patchShared, problemText } from './sharedWrite';
import { ButtonRow, Chips, ErrorLine, Field, GroupLabel, SettingsButton, ToggleRow } from './ui';
import { Row } from '../ui/Row';

const ALL_PROJECTS = '';

/** The memories matching the filters, a page at a time; read again whenever the server says they changed. */
function useMemories(query: string, type: MemoryTypeFilter, scope: string) {
  const version = useMemoriesStore((s) => s.version);
  const [pages, setPages] = React.useState<MemoryList[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const key = `${query}|${type}|${scope}|${version}`;
  const read = React.useCallback(
    async (offset: number): Promise<MemoryList> =>
      api.memories({
        q: query.trim(),
        type: type === 'all' ? undefined : type,
        scope: scope === ALL_PROJECTS ? undefined : scope,
        offset,
      }),
    [query, type, scope],
  );
  React.useEffect(() => {
    let live = true;
    setError(null);
    read(0).then(
      (first) => live && setPages([first]),
      (e: unknown) => live && setError(problemText(e)),
    );
    return () => {
      live = false;
    };
    // `key` carries the filters and the server's change signal.
  }, [key]);
  const entries = (pages ?? []).flatMap((p) => p.entries);
  const total = pages?.[0]?.total ?? 0;
  const loadMore = async (): Promise<void> => {
    setMore(true);
    try {
      const next = await read(entries.length);
      setPages((p) => [...(p ?? []), next]);
    } catch (e) {
      setError(problemText(e));
    } finally {
      setMore(false);
    }
  };
  return {
    loaded: pages !== null,
    entries,
    total,
    scopes: pages?.[0]?.scopes ?? [],
    error,
    more,
    loadMore,
  };
}

export function MemoriesPage(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [query, setQuery] = React.useState('');
  const [type, setType] = React.useState<MemoryTypeFilter>('all');
  const [scope, setScope] = React.useState(ALL_PROJECTS);
  const enabled = usePreferencesStore((st) =>
    st.loaded ? st.preferences.harnessMemoryEnabled : undefined,
  );
  const list = useMemories(query, type, scope);
  const groups = groupByScope(list.entries);
  const filtered = query.trim() !== '' || type !== 'all' || scope !== ALL_PROJECTS;

  return (
    <SettingsPage title="Memories" testID="settings-page-memories">
      <SettingsSection testID="harness-memory">
        {enabled === undefined ? (
          <NoticeRow text="Settings haven’t loaded yet" />
        ) : (
          <ToggleRow
            label="Remember between chats"
            testID="harness-memory-enabled"
            value={enabled}
            onChange={(next) => void patchShared('Memory', { harnessMemoryEnabled: next })}
          />
        )}
      </SettingsSection>
      <View style={{ gap: space.sm, marginBottom: space.md }}>
        <Field
          testID="memories-search"
          accessibilityLabel="Search memories"
          value={query}
          onChangeText={setQuery}
          placeholder="Search memories"
          style={{ backgroundColor: colors.paperRaised, borderRadius: radii.md }}
        />
        <Chips
          options={MEMORY_TYPES}
          selected={type}
          labelOf={(t) => (t === 'all' ? 'All' : t)}
          testIDPrefix="memories-type"
          labelPrefix="Show"
          onSelect={setType}
        />
        {list.scopes.length > 1 ? (
          <Chips
            options={[ALL_PROJECTS, ...list.scopes.map((s) => s.scope)]}
            selected={scope}
            labelOf={(s) => (s === ALL_PROJECTS ? 'All projects' : scopeLabel(s))}
            testIDPrefix="memories-project"
            labelPrefix="Show project"
            onSelect={setScope}
          />
        ) : null}
      </View>
      {list.error ? (
        <ErrorLine testID="memories-error" message={`Could not read the memories: ${list.error}`} />
      ) : !list.loaded ? null : list.total === 0 ? (
        <SettingsSection>
          <NoticeRow testID="memories-empty" text={filtered ? 'No matches' : 'No memories yet'} />
        </SettingsSection>
      ) : (
        <>
          {groups.map((g) => (
            <View key={g.scope} testID={`memories-group-${g.scope}`}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <GroupLabel>{g.label}</GroupLabel>
                <Text
                  testID={`memories-group-${g.scope}-count`}
                  style={{
                    ...typography.meta,
                    color: colors.ink3,
                    backgroundColor: colors.bgSoft,
                    borderColor: colors.lineSoft,
                    borderWidth: 1,
                    borderRadius: radii.pill,
                    paddingHorizontal: space.sm,
                    marginBottom: space.sm,
                  }}
                >
                  {g.entries.length}
                </Text>
              </View>
              <SettingsSection>
                {g.entries.map((m) => (
                  <Row
                    key={m.id}
                    testID={`memory-${m.id}`}
                    accessibilityLabel={memoryTitle(m)}
                    title={memoryTitle(m)}
                    subtitle={m.description}
                    onPress={() =>
                      router.push({ pathname: '/settings/memory', params: { id: m.id } })
                    }
                  />
                ))}
              </SettingsSection>
            </View>
          ))}
          {list.entries.length < list.total ? (
            <ButtonRow>
              <SettingsButton
                testID="memories-more"
                label={`Show more (${list.total - list.entries.length} left)`}
                variant="quiet"
                disabled={list.more}
                onPress={() => void list.loadMore()}
              />
            </ButtonRow>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}

/**
 * One memory: name, type · project · date, its text to edit and Save, and
 * Delete. Both go to the server and return once it has answered, a refusal
 * shown here in its own words.
 */
export function MemoryDetail({ id }: { id: string }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const version = useMemoriesStore((s) => s.version);
  const [memory, setMemory] = React.useState<MemoryText | null>(null);
  const [draft, setDraft] = React.useState('');
  const edited = React.useRef(false);
  const [gone, setGone] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<'save' | 'delete' | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    api.memory(id).then(
      (m) => {
        if (!live) return;
        setMemory(m);
        if (!edited.current) setDraft(m.body);
      },
      (e: unknown) => live && setGone(problemText(e)),
    );
    return () => {
      live = false;
    };
    // The text is read again when the server says memories changed.
  }, [id, version]);

  if (memory === null) {
    return (
      <SettingsPage title="Memory" testID="settings-memory-detail">
        {gone !== null ? (
          <SettingsSection>
            <NoticeRow testID="memory-gone" text={gone} />
          </SettingsSection>
        ) : null}
      </SettingsPage>
    );
  }

  const run = async (what: 'save' | 'delete', call: () => Promise<unknown>): Promise<void> => {
    setBusy(what);
    setProblem(null);
    try {
      await call();
      edited.current = false;
      if (what === 'delete') router.back();
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setBusy(null);
    }
  };
  const remove = (): void =>
    Alert.alert(`Delete ${memoryTitle(memory)}?`, 'It is removed from every host.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => void run('delete', () => api.deleteMemory(id)),
      },
    ]);

  return (
    <SettingsPage
      title={memoryTitle(memory)}
      testID="settings-memory-detail"
      right={
        <SettingsButton
          testID="memory-save"
          label={busy === 'save' ? 'Saving…' : 'Save'}
          disabled={busy !== null || draft === memory.body}
          onPress={() => void run('save', () => api.editMemory(id, draft))}
        />
      }
    >
      <Text
        testID="memory-meta"
        style={{ ...typography.secondary, color: colors.ink3, marginBottom: space.md }}
      >
        {memoryMeta(memory)}
      </Text>
      <Field
        testID="memory-body"
        accessibilityLabel="Memory text"
        multiline
        value={draft}
        onChangeText={(t) => {
          edited.current = true;
          setDraft(t);
        }}
        style={{
          minHeight: 240,
          textAlignVertical: 'top',
          backgroundColor: colors.paperRaised,
          borderColor: colors.lineSoft,
          borderRadius: radii.md,
          padding: space.md,
        }}
      />
      {problem ? <ErrorLine testID="memory-error" message={problem} /> : null}
      <ButtonRow>
        <SettingsButton
          testID="memory-delete"
          label={busy === 'delete' ? 'Deleting…' : 'Delete'}
          variant="danger"
          disabled={busy !== null}
          onPress={remove}
        />
      </ButtonRow>
    </SettingsPage>
  );
}
