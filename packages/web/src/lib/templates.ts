// What the Artifacts page does with a template (spec/14 § Artifacts — The library).
import {
  deleteTemplate,
  openTemplateInChat,
  templateDeleteLine,
  type ArtifactTemplate,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { openRef } from './open.js';

export async function chatAboutTemplate(t: ArtifactTemplate): Promise<void> {
  const chatId = crypto.randomUUID();
  try {
    await openTemplateInChat(t, chatId);
    openRef({ kind: 'chat', chatId });
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('chatNotCreated'), { detail: e as Error });
  }
}

/** Resolves true once the template is gone. */
export async function confirmDeleteTemplate(t: ArtifactTemplate): Promise<boolean> {
  const ui = useUiStore.getState();
  const yes = await ui.confirm({
    title: `Delete ${t.name}?`,
    message: templateDeleteLine(t),
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!yes) return false;
  try {
    await deleteTemplate(t.templateId);
    return true;
  } catch (e) {
    ui.pushError(errorCopy.failed('delete'), { detail: e as Error });
    return false;
  }
}
