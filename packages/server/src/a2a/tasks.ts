// A task as A2A writes it, and the events that tell of a change to one.

import { shownMessage } from '../app-items/shown.js';
import type { ReadTask } from '../app-items/tasks-ops.js';
import { CHAT_EXTENSION, taskState } from './protocol.js';

const OFFLINE = "This chat's computer is offline. What is said here is from before it went.";

/** The agent's last words, after a word on its computer when that is away: the standard has no status for it. */
const statusParts = ({ message, offline }: ReadTask): object[] => [
  ...(offline ? [{ text: OFFLINE, mediaType: 'text/plain' }] : []),
  ...(message !== null ? [{ text: shownMessage(message), mediaType: 'text/markdown' }] : []),
];

/** What the agent gave as its result; a task without one came to rest with none. */
export const artifactsOf = ({ result }: ReadTask): object[] => {
  if (result === null) return [];
  const { id, about, happened, context, link } = result;
  const words = [happened, context].filter((w) => w !== undefined);
  return [
    {
      artifactId: id,
      name: about,
      parts: [
        ...words.map((text) => ({ text, mediaType: 'text/markdown' })),
        ...(link !== undefined ? [{ url: link }] : []),
      ],
    },
  ];
};

export function statusOf(task: ReadTask): object {
  const parts = statusParts(task);
  const message = {
    messageId: [task.chatId, task.said, ...(task.offline ? ['offline'] : [])].join('-'),
    contextId: task.chatId,
    taskId: task.taskId,
    role: 'ROLE_AGENT',
    parts,
  };
  return {
    state: taskState(task.state),
    timestamp: new Date(task.statusAt).toISOString(),
    ...(parts.length > 0 ? { message } : {}),
  };
}

/** The result comes first: a task that has ended says nothing more. */
export function eventsOf(task: ReadTask): object[] {
  const about = { taskId: task.taskId, contextId: task.chatId };
  return [
    ...artifactsOf(task).map((artifact) => ({
      artifactUpdate: { ...about, artifact, append: false, lastChunk: true },
    })),
    { statusUpdate: { ...about, status: statusOf(task) } },
  ];
}

/** What a task takes from the item it is about, and where its chat opens. */
export type TaskPlace = { title: string; url: string | null };

export function taskShown(
  task: ReadTask,
  { title, url }: TaskPlace,
  { artifacts }: { artifacts: boolean },
): object {
  return {
    id: task.taskId,
    contextId: task.chatId,
    status: statusOf(task),
    ...(artifacts ? { artifacts: artifactsOf(task) } : {}),
    metadata: {
      [CHAT_EXTENSION]: {
        itemId: task.itemId,
        title,
        ...(url !== null ? { url } : {}),
        offline: task.offline,
        ...(task.ended !== null ? { ended: task.ended } : {}),
        ...(task.reason !== null ? { reason: task.reason } : {}),
      },
    },
  };
}
