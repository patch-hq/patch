// Claude Code's settings.json for the account (Settings → Provider settings), one
// text every host lays over its own file (spec/02 § Provider settings). The row
// says whether it is customised; Edit opens it full screen
// (app/settings/claude-json.tsx). Save sends the text to the server, which
// refuses text that is not a JSON object, in its own words, and the editor
// closes when it is accepted.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { useRouter } from 'expo-router';
import { radii, space, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './hostText';
import { SettingsPage } from './SettingsPage';
import { problemText } from './sharedWrite';
import { ErrorLine, Field, SettingsButton } from './ui';
import { Row } from '../ui/Row';

export function ClaudeSettingsRow(): React.ReactElement {
  const router = useRouter();
  const text = usePreferencesStore((s) =>
    s.loaded ? s.preferences.claudeSettingsJson : undefined,
  );
  return (
    <SettingsSection title="Claude Code settings.json" testID="claude-json">
      <Row
        title="Advanced settings"
        subtitle={
          text === undefined
            ? 'Settings haven’t loaded yet'
            : text.trim() === ''
              ? 'Using defaults'
              : 'Customised'
        }
        subtitleTestID="claude-json-summary"
        right={
          <SettingsButton
            testID="claude-json-edit"
            label="Edit"
            variant="quiet"
            disabled={text === undefined}
            onPress={() => router.push({ pathname: '/settings/claude-json' })}
          />
        }
      />
    </SettingsSection>
  );
}

export function ClaudeSettingsEditor(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const saved = usePreferencesStore((s) =>
    s.loaded ? s.preferences.claudeSettingsJson : undefined,
  );
  const [draft, setDraft] = React.useState(saved ?? '');
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  if (saved === undefined) {
    return (
      <SettingsPage title="settings.json" testID="settings-claude-json">
        <SettingsSection>
          <NoticeRow testID="claude-json-unloaded" text="Settings haven’t loaded yet" />
        </SettingsSection>
      </SettingsPage>
    );
  }

  const save = async (): Promise<void> => {
    setSaving(true);
    setProblem(null);
    try {
      await usePreferencesStore.getState().update({ claudeSettingsJson: draft });
      router.back();
    } catch (e) {
      setProblem(problemText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsPage
      title="settings.json"
      testID="settings-claude-json"
      right={
        <SettingsButton
          testID="claude-json-save"
          label={saving ? 'Saving…' : 'Save'}
          disabled={saving || draft === saved}
          onPress={() => void save()}
        />
      }
    >
      <Field
        testID="claude-json-text"
        accessibilityLabel="Claude Code settings.json"
        multiline
        code
        value={draft}
        onChangeText={setDraft}
        placeholder="{}"
        style={{
          minHeight: 360,
          textAlignVertical: 'top',
          backgroundColor: colors.paperRaised,
          borderRadius: radii.md,
          padding: space.md,
        }}
      />
      {problem ? <ErrorLine testID="claude-json-error" message={problem} /> : null}
    </SettingsPage>
  );
}
