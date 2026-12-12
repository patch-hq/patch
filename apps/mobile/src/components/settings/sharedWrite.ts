// Writing a shared setting (spec/01 § Settings), as web does.
//
// A write goes to the server, which commits it and sends it to every host; the
// phone settles on the server's answer. A refusal is said in the server's own
// words. Nothing here needs any particular host to be online.

import { Alert } from 'react-native';
import type { PromptOverridesPatch } from '@patch/wire';
import type { AccountPreferences, SharedState } from '../../api/rest';
import { problemsByPrompt } from '../../lib/prompts';
import { useSettingsStore } from '../../stores/settingsStore';

/** The server's own sentence for a refused change, else the error's. */
export function problemText(err: unknown): string {
  const body = (err as { body?: unknown } | null)?.body;
  if (body && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string' && message !== '') return message;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Run one write; settle on the committed state, or say why it was refused. */
export async function writeShared(
  what: string,
  call: () => Promise<SharedState>,
): Promise<boolean> {
  try {
    useSettingsStore.getState().applyShared(await call());
    return true;
  } catch (e) {
    Alert.alert(`${what} failed`, problemText(e));
    return false;
  }
}

/** Change shared settings, settling on the committed settings. */
export async function patchShared(
  what: string,
  patch: Partial<AccountPreferences>,
): Promise<boolean> {
  try {
    await useSettingsStore.getState().updatePreferences(patch);
    return true;
  } catch (e) {
    Alert.alert(`${what} failed`, problemText(e));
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
    await useSettingsStore.getState().updatePrompts(patch);
    return { ok: true };
  } catch (e) {
    const body = (e as { body?: { error?: unknown } } | null)?.body;
    if (body && typeof body === 'object' && body.error === 'invalid_prompt') {
      return { ok: false, ...problemsByPrompt(problemText(e)) };
    }
    Alert.alert('Prompts failed', problemText(e));
    return { ok: false, byId: new Map(), rest: [problemText(e)] };
  }
}
