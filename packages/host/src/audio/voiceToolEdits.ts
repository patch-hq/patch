// The user's edits of Patch's own voice tools' text (`voice.tool.<name>` for a description,
// `voice.tool.<name>.<param>` for a parameter's). The tool's code supplies the default; the
// catalogue only holds the edit, so a tool added without a catalogue entry is left as written.

import { voiceToolPromptId } from '@patch/wire';
import { prompts, type PromptStore } from '../promptStore.js';
import type { VoiceToolSpec } from './voiceAgent.js';

export function withVoiceToolEdits(
  specs: readonly VoiceToolSpec[],
  store: PromptStore = prompts,
): VoiceToolSpec[] {
  const edit = (id: string): string | undefined =>
    store.has(id) ? store.editedText(id) : undefined;
  return specs.map((t) => {
    const description = edit(voiceToolPromptId(t.name)) ?? t.description;
    const props = t.schema['properties'];
    if (typeof props !== 'object' || props === null) return { ...t, description };
    const next = Object.fromEntries(
      Object.entries(props as Record<string, Record<string, unknown>>).map(([k, v]) => {
        const text = edit(voiceToolPromptId(t.name, k));
        return [k, text === undefined ? v : { ...v, description: text }];
      }),
    );
    return { ...t, description, schema: { ...t.schema, properties: next } };
  });
}
