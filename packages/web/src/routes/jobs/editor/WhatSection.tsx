import { webhookPreset } from '@patch/wire/jobs';
import type { JSX } from 'react';
import { useChatList, useChatStore } from '@patch/client';
import { ScriptCommandEditor } from './ScriptCommandEditor.js';
import {
  type ChatMode,
  chatModeOf,
  useChatRows,
  useChatStore,
  withAction,
  withActionKind,
  withChatMode,
  withModel,
} from '@patch/client';
import { ScriptCommandEditor } from './ScriptCommandEditor.js';
import { Field, Segmented, type SectionProps } from './Field.js';
import { HostFolderPicker } from './HostFolderPicker.js';
import { ModelField } from './ModelFields.js';
import { FieldPicker } from './FieldPicker.js';
import { useWebhookLast } from './useWebhookLast.js';
import { useAddresses } from './useAddresses.js';

type Kind = 'chat' | 'script';

/** Where a chat gets placed when the action has no folder of its own (a message to an existing chat). */
function useRecipient(chatId: string): { hostId: string; folder: string } {
  const chat = useChatStore((s) => s.chats[chatId]);
  return { hostId: chat?.hostId ?? '', folder: chat?.folder ?? '' };
}

export function WhatSection({
  draft,
  update,
  problems,
  reloadKey,
}: SectionProps & { reloadKey: string }): JSX.Element {
  const { action, trigger } = draft;
  const recipient = useRecipient(action.type === 'message' ? action.chatId : '');
  const chats = useChatList();
  const last = useWebhookLast(trigger.type === 'webhook' ? draft.base?.id : undefined);
  const hasPayload = trigger.type === 'webhook';
  const mode = chatModeOf(action);
  const { addresses } = useAddresses();
  const senderId =
    trigger.type !== 'webhook'
      ? undefined
      : (draft.address ?? addresses.find((a) => a.id === trigger.address))?.preset;
  const itemKey = senderId !== undefined ? webhookPreset(senderId)?.itemKey : undefined;
  const kind: Kind = action.type === 'script' ? 'script' : 'chat';
  const place = (hostId: string, folder: string): void =>
    update((d) => withAction(d, { hostId, folder }));

  const pinned = chats
    .filter((c) => c.pinned)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const others = chats.filter((c) => !c.pinned);
  const option = (c: (typeof chats)[number]): JSX.Element => (
    <option key={c.chatId} value={c.chatId}>
      {`${c.name ?? c.chatId} (${c.folder})`}
    </option>
  );

  return (
    <section className="je-section" data-testid="group-action">
      <h2>What</h2>
      <Segmented<Kind>
        label="What"
        testid="job-what"
        value={kind}
        options={[
          ['chat', 'Chat'],
          ['script', 'Script'],
        ]}
        onChange={(next) => update((d) => withActionKind(d, next, recipient))}
      />
      {action.type === 'script' ? (
        <>
          <HostFolderPicker
            hostId={action.hostId}
            folder={action.folder}
            onChange={place}
            testid="job-script-folder"
            error={problems.folder}
          />
          <ScriptCommandEditor
            value={action.command}
            onChange={(command) => update((d) => withAction(d, { command }))}
            reloadKey={reloadKey}
            name="script"
          />
          {problems.command ? <span className="je-error">{problems.command}</span> : null}
        </>
      ) : (
        <>
          <Field label="Chat" error={problems.chat}>
            <select
              value={mode}
              data-testid="job-chat-mode"
              onChange={(e) =>
                update((d) => withChatMode(d, e.target.value as ChatMode, recipient, itemKey ?? ''))
              }
            >
              <option value="spawn">New chat each run</option>
              <option value="same">Same chat every run</option>
              {hasPayload || mode === 'item' ? (
                <option value="item">One chat per item</option>
              ) : null}
              <option value="existing">Existing chat…</option>
            </select>
          </Field>
          {action.type === 'continue' && action.key !== undefined ? (
            <FieldPicker
              value={action.key}
              last={last}
              onChange={(key) => update((d) => withAction(d, { key }))}
            />
          ) : null}
          {action.type === 'message' ? (
            <Field label="Recipient" error={problems.chat}>
              <select
                value={action.chatId}
                data-testid="job-message-chat"
                onChange={(e) => update((d) => withAction(d, { chatId: e.target.value }))}
              >
                <option value="" disabled>
                  Select a chat…
                </option>
                <optgroup label="Pinned">{pinned.map(option)}</optgroup>
                <optgroup label="Other chats">{others.map(option)}</optgroup>
              </select>
            </Field>
          ) : (
            <>
              <HostFolderPicker
                hostId={action.hostId}
                folder={action.folder}
                onChange={place}
                testid="job-spawn-folder"
                error={problems.folder}
              />
              <ModelField
                hostId={action.hostId}
                value={action.model ?? ''}
                error={problems.model}
                onChange={(model) => update((d) => withModel(d, model))}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
