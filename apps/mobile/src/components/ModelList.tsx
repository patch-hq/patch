// The open model popover's content: a search field over the host's models,
// grouped as Recent then by provider, under an optional lead choice that stays
// put while searching. Rows are flattened and virtualised, so a catalogue of
// thousands costs one screenful of rows.
import React from 'react';
import { FlatList, Pressable, Text } from 'react-native';
import { compactModelLabel } from '@patch/wire';
import {
  modelErrorCopy,
  modelSections,
  withSelected,
  usePushWait,
  useChatStore,
  type HostCatalog,
  type ModelOption,
} from '@patch/client';
import { fonts, space, textMin, useTheme } from '../lib/theme';
import { PopoverNote } from './ui/Popover';
import { PressableRow } from './ui/PressableRow';
import { SearchField } from './ui/SearchField';

type Entry =
  | { kind: 'header'; key: string; label: string }
  | { kind: 'model'; key: string; model: ModelOption; testID: string };

function ModelsLoading(): React.ReactElement {
  return (
    <PopoverNote testID="new-chat-model-loading">{usePushWait('Loading models…')}</PopoverNote>
  );
}

export function ModelList({
  hostId,
  catalog,
  reload,
  selected,
  note,
  lead,
  onPick,
}: {
  hostId: string | null;
  catalog: HostCatalog;
  reload: () => void;
  selected: string | null;
  note?: string;
  /** A first choice that stores no model; ticked while `selected` is null. Always shown, whatever the list is doing. */
  lead?: { label: string; onPick: () => void };
  onPick: (modelId: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [query, setQuery] = React.useState('');
  // Read once on open, so a chat changing elsewhere never reorders Recent under a finger.
  const [chats] = React.useState(() => Object.values(useChatStore.getState().chats));
  const entries = React.useMemo(
    () =>
      hostId === null
        ? []
        : modelSections(withSelected(catalog.models, selected), chats, hostId, query).flatMap(
            (s): Entry[] => [
              { kind: 'header', key: s.key, label: s.label },
              ...s.models.map(
                (model): Entry => ({
                  kind: 'model',
                  key: `${s.key}:${model.id}`,
                  model,
                  testID:
                    s.key === 'recent'
                      ? `model-recent-option-${model.id}`
                      : `new-chat-model-option-${model.id}`,
                }),
              ),
            ],
          ),
    [hostId, catalog.models, selected, chats, query],
  );

  const leadRow =
    lead === undefined ? null : (
      <PressableRow
        popover
        testID="model-lead"
        label={lead.label}
        current={selected === null}
        onPress={lead.onPick}
      />
    );

  if (catalog.status === 'error') {
    const { text } = modelErrorCopy(catalog.error);
    return (
      <>
        {leadRow}
        <PopoverNote testID="new-chat-model-error" tone="error">
          {text}
        </PopoverNote>
        <Pressable
          testID="new-chat-model-retry"
          onPress={reload}
          accessibilityRole="button"
          accessibilityLabel="Retry loading models"
          style={{ paddingHorizontal: space.md, paddingVertical: space.sm }}
        >
          <Text style={{ color: colors.ink2, fontFamily: fonts.bodyBold, fontSize: textMin }}>
            Retry
          </Text>
        </Pressable>
      </>
    );
  }
  return (
    <>
      {note === undefined ? null : <PopoverNote testID="model-picker-note">{note}</PopoverNote>}
      <SearchField
        testID="model-picker-search"
        placeholder="Search models"
        value={query}
        onChangeText={setQuery}
      />
      {leadRow}
      {catalog.status === 'ready'
        ? (catalog.backendErrors ?? []).map((e) => (
            <PopoverNote key={e.backend} testID={`model-backend-error-${e.backend}`} tone="error">
              {`${e.backend}: ${modelErrorCopy(e.code, e.message).text}`}
            </PopoverNote>
          ))
        : null}
      {catalog.status !== 'ready' ? (
        <ModelsLoading />
      ) : catalog.models.length === 0 ? (
        <PopoverNote testID="new-chat-model-empty">This host offers no models</PopoverNote>
      ) : entries.length === 0 ? (
        <PopoverNote testID="new-chat-model-empty">No models match</PopoverNote>
      ) : (
        <FlatList
          data={entries}
          keyExtractor={(e) => e.key}
          initialNumToRender={12}
          windowSize={5}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) =>
            item.kind === 'header' ? (
              <PopoverNote>{item.label}</PopoverNote>
            ) : (
              <PressableRow
                popover
                testID={item.testID}
                label={compactModelLabel(item.model.id, item.model.label)}
                current={item.model.id === selected}
                onPress={() => onPick(item.model.id)}
              />
            )
          }
        />
      )}
    </>
  );
}
