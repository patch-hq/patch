// Settings → Voice calls → Who is speaking (spec/16 § Who is speaking): each
// recognised person's prompt, and the guest prompt. People, their access and
// their voices are added on the computer (they need a recording); the prompt
// is Default or Custom like every other, opened in a full-screen editor.

import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { voicePersonPrompt, type VoiceProfile } from '@patch/wire';
import { space, useTheme } from '../../lib/theme';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './HostSwitcher';
import { TextPromptLink } from './PromptRows';
import { SettingsPage } from './SettingsPage';
import { ButtonRow, ErrorLine, Field, Row, SettingsButton, WithSettings } from './ui';

const ACCESS_LABEL = { owner: 'Owner', household: 'Household', guest: 'Guest' } as const;

export function VoiceProfilesSection(): React.ReactElement {
  const router = useRouter();
  return (
    <WithSettings testID="voice-profiles">
      {(data) => (
        <SettingsSection title="Who is speaking" testID="settings-voice-profiles">
          <TextPromptLink layer="voice-guest" preferences={data.preferences} />
          {data.preferences.voiceProfiles.map((p) => (
            <Row
              key={p.id}
              title={p.name}
              subtitle={`${ACCESS_LABEL[p.access]} · ${p.prompt === '' ? 'Default' : 'Custom'}`}
              subtitleTestID={`voice-person-${p.id}-state`}
              right={
                <SettingsButton
                  testID={`voice-person-${p.id}-edit`}
                  label="Edit"
                  variant="quiet"
                  onPress={() =>
                    router.push({ pathname: '/settings/voice-person', params: { id: p.id } })
                  }
                />
              }
            />
          ))}
        </SettingsSection>
      )}
    </WithSettings>
  );
}

/** One person's prompt, full screen: Save, Cancel and Reset to default. */
export function VoicePersonEditor({ id }: { id: string }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const preferences = useSettingsStore((s) => s.data?.preferences ?? null);
  const profile = preferences?.voiceProfiles.find((p) => p.id === id) ?? null;
  const initial =
    preferences === null || profile === null
      ? ''
      : voicePersonPrompt(profile, preferences.voiceGuestPrompt);
  const [draft, setDraft] = React.useState(initial);
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  if (preferences === null || profile === null) {
    return (
      <SettingsPage title="Person prompt" testID="settings-voice-person-editor">
        <SettingsSection>
          <NoticeRow testID="voice-person-unavailable" text="This person is not in the settings" />
        </SettingsSection>
      </SettingsPage>
    );
  }

  const write = async (prompt: string): Promise<void> => {
    setSaving(true);
    setProblem(null);
    try {
      const voiceProfiles: VoiceProfile[] = preferences.voiceProfiles.map((p) =>
        p.id === id ? { ...p, prompt } : p,
      );
      await useSettingsStore.getState().updatePreferences({ voiceProfiles });
      router.back();
    } catch (e) {
      const body = (e as { body?: { message?: string } }).body;
      setProblem(body?.message ?? (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsPage
      title={`${profile.name}'s prompt`}
      testID="settings-voice-person-editor"
      right={
        <SettingsButton
          testID="voice-person-save"
          label={saving ? 'Saving…' : 'Save'}
          disabled={saving || draft === initial}
          onPress={() => void write(draft)}
        />
      }
    >
      <Field
        testID="voice-person-text"
        accessibilityLabel={`What the voice is told when ${profile.name} is speaking`}
        multiline
        value={draft}
        onChangeText={setDraft}
        style={{ minHeight: 240, textAlignVertical: 'top', backgroundColor: colors.paperRaised }}
      />
      {problem ? <ErrorLine testID="voice-person-error" message={problem} /> : null}
      <View style={{ marginTop: space.xs }}>
        <ButtonRow>
          <SettingsButton
            testID="voice-person-cancel"
            label="Cancel"
            variant="quiet"
            onPress={() => router.back()}
          />
          <SettingsButton
            testID="voice-person-reset"
            label="Reset to default"
            variant="quiet"
            disabled={profile.prompt === ''}
            onPress={() => void write('')}
          />
        </ButtonRow>
      </View>
    </SettingsPage>
  );
}
