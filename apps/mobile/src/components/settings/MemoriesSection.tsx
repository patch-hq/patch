// Settings → Memories (design/settings-redesign): Claude Code's memories, one
// list for the whole account (spec/02 § Memories). Whether memory is on; then
// the memories — searchable, filtered by type and project, grouped by project.
// Tapping one opens it (MemoryDetail, app/settings/memory.tsx): its text to
// edit, and Delete, asked first.
//
// The list lives on the server and is read a page at a time; a memory's text is
// read when it is opened. Nothing is patched locally: a change goes to the
// server and the list is read again when it says memories changed.

import React from 'react';
import { Text, View } from 'react-native';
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
import { problemText, reworded, useRetryView, useScreenLoad } from '@patch/client';
import { ButtonRow, Chips, ErrorLine, Field, GroupLabel, LoadLine, SettingsButton } from './ui';
import { Row } from '../ui/Row';
import { confirmDestructive } from '../../lib/dialogs';

const ALL_PROJECTS = '';

/** The memories matching the filters, a page at a time; read again whenever the server says they changed. */
function useMemories(query: string, type: MemoryTypeFilter, scope: string) {
  const version = useMemoriesStore((s) => s.version);
  const [pages, setPages] = React.useState<MemoryList[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const [moreError, setMoreError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const key = `${query}|${type}|${scope}|${version}|${attempt}`;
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
    setMoreError(null);
    try {
      const next = await read(entries.length);
      setPages((p) => [...(p ?? []), next]);
    } catch (e) {
      setMoreError(problemText(e));
    } finally {
      setMore(false);
    }
  };
  const { view, retry } = useRetryView(
    { hasValue: pages !== null, pending: error === null, error },
    () => setAttempt((n) => n + 1),
  );
  return {
    view,
    retry,
    moreError,
    loaded: pages !== null,
    entries,
    total,
    scopes: pages?.[0]?.scopes ?? [],
    error,
    more,
    loadMore,
  };
}

export function MemoriesBrowser(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [query, setQuery] = React.useState('');
  const [type, setType] = React.useState<MemoryTypeFilter>('all');
  const [scope, setScope] = React.useState(ALL_PROJECTS);
  const list = useMemories(query, type, scope);
  const groups = groupByScope(list.entries);
  const filtered = query.trim() !== '' || type !== 'all' || scope !== ALL_PROJECTS;

  return (
    <>
      <View style={{ gap: space.sm, marginBottom: space.md }}>
        <Field
          testID="memories-search"
          accessibilityLabel="Search memories"
          value={query}
          onChangeText={setQuery}
          placeholder="Search memories"
          style={{ backgroundColor: colors.paperRaised, borderRadius: radii.radius }}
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
      {!list.loaded ? (
        <LoadLine
          view={list.view}
          failed={`Could not read the memories: ${list.error}`}
          onRetry={list.retry}
          testID="memories-error"
        />
      ) : list.total === 0 ? (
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
          {list.moreError !== null ? (
            <ErrorLine
              testID="memories-more-error"
              message={`Could not read more memories: ${list.moreError}`}
              onRetry={() => void list.loadMore()}
            />
          ) : null}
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
    </>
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
  const read = useScreenLoad<MemoryText>(id, () =>
    api.memory(id).catch((e: unknown) => {
      throw reworded(e, problemText(e));
    }),
  );
  const memory = read.value;
  const [draft, setDraft] = React.useState('');
  const edited = React.useRef(false);
  const [busy, setBusy] = React.useState<'save' | 'delete' | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (memory !== undefined && !edited.current) setDraft(memory.body);
  }, [memory]);
  // The text is read again when the server says memories changed.
  const readAt = React.useRef(version);
  const { retry } = read;
  React.useEffect(() => {
    if (readAt.current === version) return;
    readAt.current = version;
    void retry();
  }, [version, retry]);

  if (memory === undefined) {
    return (
      <SettingsPage title="Memory" testID="settings-memory-detail">
        <LoadLine
          view={read.view}
          failed={read.error ?? ''}
          onRetry={() => void read.retry()}
          testID={read.view === 'failed' ? 'memory-gone' : 'memory-load'}
        />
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
    confirmDestructive({
      title: `Delete ${memoryTitle(memory)}?`,
      message: 'It is removed from every host.',
      action: 'Delete',
      onConfirm: () => void run('delete', () => api.deleteMemory(id)),
    });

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
          borderRadius: radii.radius,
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
