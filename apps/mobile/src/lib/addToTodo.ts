import { todoItemFrom } from '@patch/wire/todo-item';
import type { AttachmentRef } from '@patch/wire';
import { api } from '../api/rest';
import { useChatStore } from '@patch/client';
import type { PendingAttachment } from '../stores/composerAttachmentStore';

/**
 * "Add to todo list": the composer's text and files become one item on the
 * chat's task list. The files are already on the host as draft attachments, so
 * the item carries their refs (waiting for any still uploading) and the host
 * attaches them when the list reaches it. A file that failed to upload throws:
 * the caller shows it and keeps the input.
 */
export async function addToTodo(
  chatId: string,
  text: string,
  files: readonly PendingAttachment[],
  waitForUpload: (a: PendingAttachment) => Promise<AttachmentRef>,
): Promise<void> {
  const refs: AttachmentRef[] = [];
  for (const a of files) {
    if (a.status === 'failed') throw new Error(`attachment upload failed: ${a.name}`);
    refs.push(
      a.status === 'uploaded'
        ? { id: a.key, name: a.name, mimeType: a.mimeType, kind: a.kind }
        : await waitForUpload(a),
    );
  }
  const store = useChatStore.getState();
  const prev = store.chats[chatId]?.todos ?? [];
  const next = [...prev, todoItemFrom(text, refs)];
  store.patchRow(chatId, { todos: next });
  try {
    await api.setTodos(chatId, next);
  } catch (err) {
    useChatStore.getState().patchRow(chatId, { todos: prev });
    throw err;
  }
}
