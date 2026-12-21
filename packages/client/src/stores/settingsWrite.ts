// Writing a shared setting (spec/01 § Settings).
//
// Every write goes to the server, which commits it and answers with the committed shared
// state; hosts pick it up from the snapshot that follows. So a write needs the server, not any
// particular host, and a refusal is the server's own sentence, said through the surface's toast port.

import { errorCopy, isFailedVerb, problemsByPrompt, type PromptOverridesPatch } from '@patch/wire';
import { platform } from '../platform.js';
import type { AccountPreferences } from '../rest/endpoints/settings.js';
import type { SharedState } from '../rest/endpoints/types.js';
import { usePreferencesStore } from './preferencesStore.js';

/** The server's own sentence for a refused change, else the error's. */
export function problemText(err: unknown): string {
  // Read off the error rather than `instanceof ApiError`, so this stays free of the REST module's runtime.
  const body = (err as { body?: unknown } | null)?.body;
  if (body && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string' && message !== '') return message;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Title and detail for a refused write: a known verb names it ("Save failed"); any other label is
 * a setting, so "Couldn’t save settings" with the setting's name leading the detail.
 */
export function reportSettingsRefusal(what: string, e: unknown): void {
  const problem = problemText(e);
  if (isFailedVerb(what)) {
    platform().toast.error(errorCopy.failed(what), { detail: problem });
  } else {
    platform().toast.error(errorCopy.title('settingsNotSaved'), { detail: `${what}: ${problem}` });
  }
}

/** Run one write; settle on the committed state, or say why it was refused. */
export async function writeShared(
  what: string,
  call: () => Promise<SharedState>,
): Promise<boolean> {
  try {
    usePreferencesStore.getState().apply(await call());
    return true;
  } catch (e) {
    reportSettingsRefusal(what, e);
    return false;
  }
}

/**
 * Change shared settings; `label` is the setting's name, shown with a refusal. The answer is the
 * committed settings; the rest of the shared state follows on the `settings.changed` push.
 */
export async function saveSettings(
  label: string,
  patch: Partial<AccountPreferences>,
): Promise<boolean> {
  try {
    await usePreferencesStore.getState().update(patch);
    return true;
  } catch (e) {
    reportSettingsRefusal(label, e);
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
    reportSettingsRefusal('prompts', e);
    return { ok: false, byId: new Map(), rest: [problemText(e)] };
  }
}
