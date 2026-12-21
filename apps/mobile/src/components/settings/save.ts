// Temporary copies of the shared write path from @patch/client, which owns it.
// Remove this file and import from @patch/client once that commit is merged.

import { platform, usePreferencesStore } from '@patch/client';
import type { SharedState } from '@patch/client';
import {
  errorCopy,
  problemsByPrompt,
  type PromptOverridesPatch,
  type SharedSettings,
} from '@patch/wire';

/** The server's own sentence for a refused change, else the error's. */
export function problemText(err: unknown): string {
  const body = (err as { body?: unknown } | null)?.body;
  if (body && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string' && message !== '') return message;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Change shared settings, settling on the committed settings; a refusal is an error toast. */
export async function saveSettings(
  label: string,
  patch: Partial<SharedSettings>,
): Promise<boolean> {
  try {
    await usePreferencesStore.getState().update(patch);
    return true;
  } catch (e) {
    platform().toast.error(errorCopy.title('settingsNotSaved'), {
      detail: `${label}: ${problemText(e)}`,
    });
    return false;
  }
}

/** Run one write that answers with the committed state; settle on it, or say why it was refused. */
export async function writeShared(
  what: string,
  call: () => Promise<SharedState>,
): Promise<boolean> {
  try {
    usePreferencesStore.getState().apply(await call());
    return true;
  } catch (e) {
    platform().toast.error(errorCopy.title('settingsNotSaved'), {
      detail: `${what}: ${problemText(e)}`,
    });
    return false;
  }
}

export type PromptSave =
  | { ok: true }
  | {
      ok: false;
      /** What the server refused, by prompt, to show inline where the text was typed. */
      byId: Map<string, string[]>;
      /** Refusals that name no prompt on the page; shown with the row being saved. */
      rest: string[];
    };

/**
 * Save or delete prompts (a merge by id). The server's `invalid_prompt` refusal comes back by
 * prompt so the page can show each problem under its own text; any other failure is reported
 * like every other settings write.
 */
export async function savePrompts(patch: PromptOverridesPatch): Promise<PromptSave> {
  try {
    await usePreferencesStore.getState().updatePrompts(patch);
    return { ok: true };
  } catch (e) {
    const body = (e as { body?: { error?: unknown } } | null)?.body;
    if (body && typeof body === 'object' && body.error === 'invalid_prompt') {
      return { ok: false, ...problemsByPrompt(problemText(e)) };
    }
    platform().toast.error(errorCopy.title('settingsNotSaved'), {
      detail: `Prompts: ${problemText(e)}`,
    });
    return { ok: false, byId: new Map(), rest: [problemText(e)] };
  }
}
