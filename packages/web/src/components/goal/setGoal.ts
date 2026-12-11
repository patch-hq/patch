import { errorCopy, type GoalSetInput } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';

/**
 * Set a chat's goals, or clear them with `null`. A clear shows at once and
 * reverts if the host refuses; a set waits for the host's `chat.state`, which
 * carries the judge's view of it. Resolves true once the host has accepted.
 */
export async function setGoal(chatId: string, goals: GoalSetInput | null): Promise<boolean> {
  const { chats, patchRow } = useChatStore.getState();
  const previous = chats[chatId]?.goalSet ?? null;
  if (goals === null) patchRow(chatId, { goalSet: null });
  try {
    await api.setGoal(chatId, goals);
    return true;
  } catch (err) {
    if (goals === null) patchRow(chatId, { goalSet: previous });
    useUiStore.getState().pushError(errorCopy.failed(goals === null ? 'clear goal' : 'set goal'), {
      detail: (err as Error).message,
    });
    return false;
  }
}
