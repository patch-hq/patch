import type { AttachmentRef } from './events.js';
import type { TodoItem } from './events.js';

/**
 * The todo item "Add to todo list" queues from the composer. A files-only input
 * still needs text: the item's text is what the list shows.
 */
export function todoItemFrom(text: string, refs: readonly AttachmentRef[]): TodoItem {
  return {
    text: text !== '' ? text : refs.map((r) => r.name).join(', '),
    status: 'pending',
    ...(refs.length > 0 ? { attachments: [...refs] } : {}),
  };
}
