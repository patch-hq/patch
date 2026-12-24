// The voice picker (spec/07 § Read aloud): one account voice for read aloud, spoken alerts and
// chat calls. It opens only when Read aloud is turned on or Change is pressed; dismissing it
// changes nothing.

import React from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import {
  saveVoiceChoice,
  useVoiceChoices,
  useVoiceEngine,
  VOICE_ACTION,
  type DownloadTarget,
  type VoiceChoice,
} from '@patch/client';
import { errorCopy, type TtsBackendId } from '@patch/wire';
import { OptionPicker } from '../OptionPicker';
import { Sheet } from '../ui/Sheet';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { Field } from './ui';
import { sendToHost } from './hostSend';

interface Draft {
  voice: string | undefined;
  key: string;
  hostId: string | undefined;
}

function Option({
  choice,
  draft,
  selected,
  onSelect,
  onDraft,
}: {
  choice: VoiceChoice;
  draft: Draft;
  selected: boolean;
  onSelect: () => void;
  onDraft: (patch: Partial<Draft>) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { needs, voices } = choice;
  const targets = needs.kind === 'download' ? needs.targets : [];
  const target = targets.find((t) => t.hostId === draft.hostId) ?? targets[0];
  const voice = draft.voice ?? choice.voice;
  return (
    <Pressable
      testID={`voice-choice-${choice.engine}`}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onSelect}
      style={{
        padding: space.md,
        borderRadius: radii.radius,
        borderWidth: 1,
        gap: space.sm,
        borderColor: selected ? colors.leaf : colors.divider,
        backgroundColor: selected ? colors.accentTint : colors.paperRaised,
      }}
    >
      <Text style={{ ...typography.body, fontWeight: '600', color: colors.ink }}>
        {choice.title}
      </Text>
      <Text style={{ ...typography.meta, color: colors.ink3 }}>{choice.hint(target)}</Text>
      {selected && voices.length > 0 ? (
        <OptionPicker
          testID="voice-choice-voice"
          selectedId={voice ?? ''}
          selectedLabel={voices.find((v) => v.id === voice)?.label ?? voice ?? '—'}
          options={voices}
          onSelect={(id) => onDraft({ voice: id })}
          emptyText="No voices"
        />
      ) : null}
      {selected && needs.kind === 'key' ? (
        <Field
          testID="voice-choice-key"
          accessibilityLabel={needs.label}
          placeholder={needs.label}
          value={draft.key}
          onChangeText={(key) => onDraft({ key })}
          secureTextEntry
        />
      ) : null}
      {selected && targets.length > 1 ? (
        <OptionPicker
          testID="voice-choice-host"
          selectedId={target?.hostId ?? ''}
          selectedLabel={target?.name ?? '—'}
          options={targets.map((t) => ({ id: t.hostId, label: t.name }))}
          onSelect={(hostId) => onDraft({ hostId })}
          emptyText="No computers"
        />
      ) : null}
    </Pressable>
  );
}

export function VoiceChoiceSheet({ onClose }: { onClose: () => void }): React.ReactElement {
  const colors = useTheme();
  const choices = useVoiceChoices();
  const [engine, setEngine] = React.useState<TtsBackendId>(useVoiceEngine());
  const [draft, setDraft] = React.useState<Draft>({ voice: undefined, key: '', hostId: undefined });
  const [saving, setSaving] = React.useState(false);
  const choice = choices.find((c) => c.engine === engine) ?? choices[0]!;
  const { needs } = choice;
  const targets: DownloadTarget[] = needs.kind === 'download' ? needs.targets : [];
  const target = targets.find((t) => t.hostId === draft.hostId) ?? targets[0];
  const missing =
    (needs.kind === 'key' && draft.key.trim() === '') ||
    (needs.kind === 'download' && target === undefined);

  const pick = (next: TtsBackendId): void => {
    setEngine(next);
    setDraft((d) => ({ ...d, voice: undefined }));
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const saved = await saveVoiceChoice(
        choice,
        { voice: draft.voice ?? choice.voice, key: draft.key, target },
        (hostId, event) => sendToHost(hostId, event, 'install'),
      );
      setDraft((d) => ({ ...d, key: '' }));
      if (saved) onClose();
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('save'), { detail: e as Error });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet testID="voice-choice-sheet" onClose={onClose} scroll={false}>
      <SheetHeader title="Choose a voice" />
      <Text style={{ ...typography.secondary, color: colors.ink2 }}>
        Reads messages, spoken alerts and chat calls. Change it any time in Settings → Read aloud.
      </Text>
      {/* The list scrolls and the buttons stay in view: there are more engines than fit a phone. */}
      <ScrollView
        style={{ flexShrink: 1, marginVertical: space.md }}
        contentContainerStyle={{ gap: space.sm }}
        keyboardShouldPersistTaps="handled"
      >
        {choices.map((c) => (
          <Option
            key={c.engine}
            choice={c}
            draft={draft}
            selected={c.engine === engine}
            onSelect={() => pick(c.engine)}
            onDraft={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          />
        ))}
      </ScrollView>
      <SheetActions>
        <SheetButton
          testID="voice-choice-cancel"
          label="Cancel"
          disabled={saving}
          onPress={onClose}
        />
        <SheetButton
          testID="voice-choice-save"
          label={VOICE_ACTION[needs.kind]}
          primary
          disabled={saving || missing}
          onPress={() => void save()}
        />
      </SheetActions>
    </Sheet>
  );
}
