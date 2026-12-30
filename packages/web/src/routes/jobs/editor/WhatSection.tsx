// "What": Do (Chat | Script), then where it runs and, for a chat, who pays and which model.

import { webhookPreset } from '@patch/wire/jobs';
import type { JSX } from 'react';
import {
  type ChatMode,
  chatModeOf,
  useChatList,
  useChatStore,
  withAction,
  withActionKind,
  withChatMode,
  withModel,
} from '@patch/client';
import { folderName } from '@patch/wire';
import { chatTitle } from '../../../screen/chats.js';
import { Select } from '../../../components/Select.js';
import { CommandCard } from './CommandCard.js';
import { FieldPicker } from './FieldPicker.js';
import { Row, Segmented, type SectionProps } from './Field.js';
import { HostFolderPicker } from '../../../components/HostFolderPicker.js';
import { AccountField, ModelField } from './ModelFields.js';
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
  last,
  reloadKey,
}: SectionProps & { reloadKey: string }): JSX.Element {
  const { action, trigger } = draft;
  const recipient = useRecipient(action.type === 'message' ? action.chatId : '');
  const chats = useChatList();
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
      {`${chatTitle(c)} (${folderName(c.folder)})`}
    </option>
  );
  // A one-off starts one chat, so for it the first choice is just "New chat".
  const newChat = draft.oneOff ? 'New chat' : 'New chat each run';
  const listed = action.type === 'message' && chats.some((c) => c.chatId === action.chatId);

  return (
    <section className="jf-section" data-testid="group-action">
      <h2>What</h2>
      <Row label="Do">
        <Segmented<Kind>
          label="Do"
          testid="job-what"
          value={kind}
          options={[
            ['chat', 'Chat'],
            ['script', 'Script'],
          ]}
          onChange={(next) => update((d) => withActionKind(d, next, recipient))}
        />
      </Row>
      {action.type === 'script' ? (
        <>
          <Row label="Folder" field="folder" error={problems.folder}>
            <HostFolderPicker
              hostId={action.hostId}
              folder={action.folder}
              onChange={place}
              testid="job-script-folder"
            />
          </Row>
          <CommandCard
            title="Script"
            name="script"
            value={action.command}
            onChange={(command) => update((d) => withAction(d, { command }))}
            reloadKey={reloadKey}
            error={problems.command}
          />
        </>
      ) : (
        <>
          <Row
            label="Chat"
            field="chat"
            error={action.type === 'message' ? undefined : problems.chat}
          >
            <Select
              value={mode}
              aria-label="Chat"
              data-testid="job-chat-mode"
              onChange={(e) =>
                update((d) => withChatMode(d, e.target.value as ChatMode, recipient, itemKey ?? ''))
              }
            >
              <option value="spawn">{newChat}</option>
              {!draft.oneOff || mode === 'same' ? (
                <option value="same">Same chat every run</option>
              ) : null}
              {hasPayload || mode === 'item' ? (
                <option value="item">One chat per item</option>
              ) : null}
              <option value="existing">Existing chat…</option>
            </Select>
          </Row>
          {action.type === 'continue' && action.key !== undefined ? (
            <FieldPicker
              value={action.key}
              last={last}
              onChange={(key) => update((d) => withAction(d, { key }))}
            />
          ) : null}
          {action.type === 'message' ? (
            <Row label="Which chat" field="chat" error={problems.chat}>
              <Select
                value={action.chatId}
                aria-label="Which chat"
                data-testid="job-message-chat"
                onChange={(e) => update((d) => withAction(d, { chatId: e.target.value }))}
              >
                <option value="" disabled>
                  Select a chat…
                </option>
                {action.chatId !== '' && !listed ? (
                  <option value={action.chatId}>A chat that is not listed</option>
                ) : null}
                <optgroup label="Pinned">{pinned.map(option)}</optgroup>
                <optgroup label="Other chats">{others.map(option)}</optgroup>
              </Select>
            </Row>
          ) : (
            <>
              <Row label="Folder" field="folder" error={problems.folder}>
                <HostFolderPicker
                  hostId={action.hostId}
                  folder={action.folder}
                  onChange={place}
                  testid="job-spawn-folder"
                />
              </Row>
              <AccountField
                hostId={action.hostId}
                model={action.model ?? ''}
                value={action.preferredAccountId ?? ''}
                onChange={(id) =>
                  update((d) => withAction(d, { preferredAccountId: id || undefined }))
                }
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
