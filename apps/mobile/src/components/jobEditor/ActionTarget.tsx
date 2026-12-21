import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import {
  hostNameOf,
  usePresenceStore,
  usePreferencesStore,
  withAction,
  withActionKind,
  withChatMode,
  withModel,
  type JobDraft,
} from '@patch/client';
import { errorCopy, folderName, lockableAccounts } from '@patch/wire';
import { useRosterRows } from '../../stores/rosterIndex';
import { useFolderStore } from '../../stores/folderStore';
import { useUiStore } from '../../stores/uiStore';
import { buildRecentFolders } from '../../lib/folderPicker';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { FolderPickerSheet } from '../FolderPickerSheet';
import { OptionPicker } from '../OptionPicker';
import { Chip, Field, Hint, Pills, type SectionProps } from './fields';

type Where = 'spawn' | 'message' | 'script';

const whereOf = (d: JobDraft): Where => (d.action.type === 'continue' ? 'spawn' : d.action.type);

interface Props extends SectionProps {
  /** The host and folder a job placed nowhere starts on. */
  place: { hostId: string; folder: string };
  models: Array<{ id: string; label: string }>;
}

function FolderPicker({ draft, update }: SectionProps) {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const chats = useRosterRows();
  const hostFolders = useFolderStore((s) => s.byHost);
  const hosts = usePresenceStore((s) => s.hosts);
  const recents = React.useMemo(() => buildRecentFolders(chats, hostFolders), [chats, hostFolders]);
  const pickerHosts = React.useMemo(
    () =>
      Object.values(hosts)
        .map((h) => ({ hostId: h.hostId, name: hostNameOf(h, h.hostId), online: h.online }))
        .sort((x, y) => x.name.localeCompare(y.name)),
    [hosts],
  );
  const { action } = draft;
  if (action.type === 'message') return null;
  const { hostId, folder } = action;
  return (
    <Field label="Folder">
      <Pressable
        testID="job-spawn-folder"
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          alignSelf: 'flex-start',
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: pressed ? colors.accentTint : colors.paperRaised,
        })}
      >
        <Text
          numberOfLines={1}
          style={{ color: colors.ink, fontFamily: fonts.body, fontSize: textMin }}
        >
          {folder === ''
            ? 'Choose a folder…'
            : `${folderName(folder)}${hostId ? ` · ${hostNameOf(hosts[hostId], hostId)}` : ''}`}
        </Text>
        <ChevronDown size={14} color={colors.ink3} />
      </Pressable>
      <FolderPickerSheet
        visible={open}
        recents={recents}
        hosts={pickerHosts}
        currentHostId={hostId || null}
        selected={hostId && folder ? { hostId, folder } : null}
        onPick={(id, picked) => {
          const h = hosts[id];
          if (h && !h.online) {
            useUiStore
              .getState()
              .pushError(errorCopy.title('hostOffline'), { detail: hostNameOf(h, id) });
            return;
          }
          update((d) => withAction(d, { hostId: id, folder: picked }));
          setOpen(false);
        }}
        onDismiss={() => setOpen(false)}
      />
    </Field>
  );
}

function ChatRecipient({ draft, update }: SectionProps) {
  const colors = useTheme();
  const chats = Object.values(useRosterRows());
  const { action } = draft;
  if (action.type !== 'message') return null;
  return (
    <Field label="Recipient chat">
      <View style={{ gap: space.sm }}>
        {chats.length === 0 ? <Hint>No chats yet — start one first.</Hint> : null}
        {chats.map((c) => {
          const active = action.chatId === c.chatId;
          return (
            <Chip
              key={c.chatId}
              active={active}
              onPress={() => update((d) => withAction(d, { chatId: c.chatId }))}
            >
              <Text style={{ color: active ? colors.leaf : colors.ink }}>{c.name ?? c.chatId}</Text>
              <Text style={{ ...typography.meta, color: colors.ink3 }}>{c.folder}</Text>
            </Chip>
          );
        })}
      </View>
    </Field>
  );
}

function ModelFields({ draft, update, models }: SectionProps & Pick<Props, 'models'>) {
  const shared = usePreferencesStore((s) => s.shared?.secrets);
  const { action } = draft;
  if (action.type !== 'spawn' && action.type !== 'continue') return null;
  const model = action.model ?? '';
  const account = action.preferredAccountId ?? '';
  // A saved model or account stays offered when the lists do not hold it, so editing
  // another field cannot unpin it.
  const modelOptions = [
    { id: '', label: 'Host default' },
    ...(model && !models.some((m) => m.id === model) ? [{ id: model, label: model }] : []),
    ...models,
  ];
  const held = lockableAccounts(shared, model, action.hostId || null).map((a) => ({
    id: a.id,
    label: a.label,
  }));
  const accountOptions = [
    { id: '', label: 'By strategy' },
    ...(account && !held.some((a) => a.id === account)
      ? [{ id: account, label: `${account} (not held)` }]
      : []),
    ...held,
  ];
  return (
    <>
      <Field label="Model">
        {action.hostId.trim() === '' ? (
          <Hint>Pick a folder first — models are per host.</Hint>
        ) : (
          <OptionPicker
            testID="job-spawn-model"
            selectedId={model}
            selectedLabel={modelOptions.find((m) => m.id === model)?.label ?? model}
            emptyText="No models on this host."
            options={modelOptions}
            onSelect={(id) => update((d) => withModel(d, id))}
          />
        )}
      </Field>
      {accountOptions.length > 2 ? (
        <Field label="Start on account">
          <OptionPicker
            testID="job-spawn-account"
            selectedId={account}
            selectedLabel={accountOptions.find((a) => a.id === account)?.label ?? account}
            emptyText="No accounts."
            options={accountOptions}
            onSelect={(id) => update((d) => withAction(d, { preferredAccountId: id || undefined }))}
          />
        </Field>
      ) : null}
    </>
  );
}

/** Where the job's work happens: a new chat, an existing one, or a script on a host. */
export function ActionTarget({ draft, update, place, models }: Props): React.ReactElement {
  const choose = (to: Where): void =>
    update((d) => {
      if (whereOf(d) === to) return d;
      if (to === 'script') return withActionKind(d, 'script', place);
      const chat = withActionKind(d, 'chat', place);
      return withChatMode(chat, to === 'message' ? 'existing' : 'spawn', place, '');
    });
  return (
    <>
      <Field label="Where">
        <Pills<Where>
          testID="job-action-type"
          value={whereOf(draft)}
          onChange={choose}
          options={[
            { value: 'spawn', label: 'Create a new chat' },
            { value: 'message', label: 'Message an existing chat' },
            { value: 'script', label: 'Run a script' },
          ]}
        />
      </Field>
      <FolderPicker draft={draft} update={update} />
      <ChatRecipient draft={draft} update={update} />
      {/* A script fire runs no agent, so it has no model to pick. */}
      <ModelFields draft={draft} update={update} models={models} />
    </>
  );
}
