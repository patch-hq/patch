// What the Artifacts screens do with a template (spec/14 § Artifacts — The library).
import { randomUUID } from 'expo-crypto';
import type { useRouter } from 'expo-router';
import {
  deleteTemplate,
  openTemplateInChat,
  templateDeleteLine,
  type ArtifactTemplate,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';
import { confirmDestructive, reportFailure } from './dialogs';

export async function chatAboutTemplate(
  t: ArtifactTemplate,
  router: Pick<ReturnType<typeof useRouter>, 'push'>,
): Promise<void> {
  const chatId = randomUUID();
  try {
    await openTemplateInChat(t, chatId);
    router.push(`/chats/${chatId}`);
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('chatNotCreated'), { detail: e as Error });
  }
}

export function confirmDeleteTemplate(t: ArtifactTemplate, gone: () => void = () => {}): void {
  confirmDestructive({
    title: `Delete ${t.name}?`,
    message: templateDeleteLine(t),
    action: 'Delete',
    onConfirm: () =>
      void deleteTemplate(t.templateId).then(gone, (e: unknown) => reportFailure('delete', e)),
  });
}
