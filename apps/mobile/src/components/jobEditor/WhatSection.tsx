// "What": a chat or a script, which chat, where it runs, on which account and model.

import React from 'react';
import {
  chatModeOf,
  withAction,
  withActionKind,
  withChatMode,
  withModel,
  type ChatMode,
} from '@patch/client';
import { folderName } from '@patch/wire';
import { useAccountChoice } from '../../lib/useAccountChoice';
import { useRosterRows } from '../../stores/rosterIndex';
import { OptionPicker } from '../OptionPicker';
import { Seg } from '../webhooks/Seg';
import { CodeBox } from './CodeBox';
import { Field, Heading, Input } from './fields';
import { FolderButton } from './FolderField';
import { useForm } from './formContext';
import { InsertValueButton } from './InsertValue';
import { View } from 'react-native';
import { space } from '../../lib/theme';

function ChatChoice(): React.ReactElement | null {
  const { draft, update, where } = useForm();
  const { action } = draft;
  const chats = Object.values(useRosterRows());
  if (action.type === 'script') return null;
  const mode = chatModeOf(action);
  const once = draft.oneOff;
  const options: Array<{ id: ChatMode; label: string }> = [
    { id: 'spawn', label: once ? 'New chat' : 'New chat each run' },
    ...(once && mode !== 'same' && mode !== 'item'
      ? []
      : [
          { id: 'same' as const, label: 'Same chat each run' },
          { id: 'item' as const, label: 'A chat for each…' },
        ]),
    { id: 'existing', label: 'Existing chat' },
  ];
  const key = action.type === 'continue' ? (action.key ?? '') : '';
  return (
    <>
      <Field label="Chat" field="chat">
        <OptionPicker
          block
          testID="job-chat"
          selectedId={mode}
          selectedLabel={options.find((o) => o.id === mode)?.label ?? mode}
          emptyText="No choices."
          options={options}
          onSelect={(id) => update((d) => withChatMode(d, id as ChatMode, where, ''))}
        />
      </Field>
      {mode === 'item' ? (
        <Field label="A chat for each" field="chat">
          <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
            <Input
              value={key}
              onChangeText={(v) => update((d) => withAction(d, { key: v }))}
              placeholder="{{payload.id}}"
              autoCapitalize="none"
              autoCorrect={false}
              testID="job-ensure-key"
              style={{ flex: 1 }}
            />
            <InsertValueButton
              testID="job-ensure-key-insert"
              text={key}
              onChange={(v) => update((d) => withAction(d, { key: v }))}
            />
          </View>
        </Field>
      ) : null}
      {mode === 'existing' && action.type === 'message' ? (
        <Field label="Existing chat" field="chat">
          <OptionPicker
            block
            testID="job-chat-existing"
            selectedId={action.chatId}
            selectedLabel={
              chats.find((c) => c.chatId === action.chatId)?.name ??
              (action.chatId === '' ? 'Choose a chat…' : action.chatId)
            }
            emptyText="No chats yet."
            searchPlaceholder="Search chats"
            options={chats.map((c) => ({
              id: c.chatId,
              label: c.name ?? (c.folder ? folderName(c.folder) : c.chatId),
            }))}
            onSelect={(id) => update((d) => withAction(d, { chatId: id }))}
          />
        </Field>
      ) : null}
    </>
  );
}

function ModelAndAccount(): React.ReactElement | null {
  const { draft, update, lookups } = useForm();
  const { action } = draft;
  const spawns = action.type === 'spawn' || action.type === 'continue';
  const model = spawns ? (action.model ?? '') : '';
  const account = spawns ? (action.preferredAccountId ?? '') : '';
  const { options, choosable } = useAccountChoice({
    pinnedId: account,
    ranOnId: null,
    model,
    hostId: spawns ? action.hostId || null : null,
  }).choice;
  if (!spawns) return null;
  // A saved model stays offered when the list does not hold it, so editing another field cannot change it.
  const models = [
    { id: '', label: 'Job default' },
    ...(model && !lookups.models.some((m) => m.id === model) ? [{ id: model, label: model }] : []),
    ...lookups.models,
  ];
  const accounts = options.map((o) => ({
    id: o.id ?? '',
    label: o.detail ? `${o.label} · ${o.detail}` : o.label,
  }));
  return (
    <>
      {choosable ? (
        <Field label="Account">
          <OptionPicker
            block
            testID="job-spawn-account"
            selectedId={account}
            selectedLabel={accounts.find((a) => a.id === account)?.label ?? account}
            emptyText="No accounts."
            options={accounts}
            onSelect={(id) => update((d) => withAction(d, { preferredAccountId: id || undefined }))}
          />
        </Field>
      ) : null}
      <Field label="Model" field="model">
        <OptionPicker
          block
          testID="job-spawn-model"
          selectedId={model}
          selectedLabel={models.find((m) => m.id === model)?.label ?? model}
          emptyText="No models on this host."
          options={models}
          onSelect={(id) => update((d) => withModel(d, id))}
        />
      </Field>
    </>
  );
}

export function WhatSection(): React.ReactElement {
  const { draft, update, where } = useForm();
  const { action } = draft;
  return (
    <>
      <Heading>What</Heading>
      <Field label="Do">
        <Seg
          testID="job-do"
          value={action.type === 'script' ? 'script' : 'chat'}
          options={[
            { id: 'chat', label: 'Chat' },
            { id: 'script', label: 'Script' },
          ]}
          onChange={(kind) => update((d) => withActionKind(d, kind, where))}
        />
      </Field>
      <ChatChoice />
      {action.type !== 'message' ? (
        <Field label="Folder" field="folder">
          <FolderButton
            testID="job-spawn-folder"
            hostId={action.hostId}
            folder={action.folder}
            onPick={(hostId, folder) => update((d) => withAction(d, { hostId, folder }))}
          />
        </Field>
      ) : null}
      {action.type === 'script' ? (
        <Field field="command">
          <CodeBox
            label="Command"
            value={action.command}
            onChange={(v) => update((d) => withAction(d, { command: v }))}
            testID="job-script-command"
          />
        </Field>
      ) : null}
      <ModelAndAccount />
    </>
  );
}
