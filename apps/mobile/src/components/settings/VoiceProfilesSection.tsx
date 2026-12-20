// Settings → Voice calls → Who is speaking (spec/16 § Who is speaking): the
// people Patch recognises, each with what they may do and their prompt, how sure
// a match must be (three levels, the exact cut-off under Advanced), and the
// recent voices with their scores. People's voices are recorded on the computer
// (they need a recording); the prompt is Default or Custom like every other,
// opened in a full-screen editor.

import type { AccountPreferences } from '@patch/client';
import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  VOICE_MATCH_LEVELS,
  VOICE_PROFILES_MAX,
  voicePersonPrompt,
  type RecentVoice,
  type VoiceProfile,
  type VoiceProfileAccess,
} from '@patch/wire';
import { VOICE_AGENT_PROVIDER_LABEL, speakersRecognised } from '@patch/wire/audio';
import { api } from '../../api/rest';
import { space, useTheme } from '../../lib/theme';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './hostText';
import { patchShared } from './sharedWrite';
import { SettingsPage } from './SettingsPage';
import {
  ButtonRow,
  Chips,
  Disclosure,
  ErrorLine,
  Field,
  Muted,
  RowValue,
  SettingsButton,
  WithSettings,
} from './ui';
import { Row } from '../ui/Row';
import { count } from '@patch/wire';

const ACCESS: readonly VoiceProfileAccess[] = ['owner', 'household', 'guest'];
const ACCESS_LABEL = { owner: 'Owner', household: 'Household', guest: 'Guest' } as const;

type MatchLevel = keyof typeof VOICE_MATCH_LEVELS;
const MATCH_LEVELS = Object.keys(VOICE_MATCH_LEVELS) as MatchLevel[];
const MATCH_LABEL: Record<MatchLevel, string> = {
  relaxed: 'Relaxed',
  normal: 'Normal',
  strict: 'Strict',
};

/** The level a stored threshold reads as: the nearest of the three. */
function levelOf(threshold: number): MatchLevel {
  return MATCH_LEVELS.reduce((best, l) =>
    Math.abs(VOICE_MATCH_LEVELS[l] - threshold) < Math.abs(VOICE_MATCH_LEVELS[best] - threshold)
      ? l
      : best,
  );
}

function ago(at: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** The rows of the Who is speaking section. */
export function SpeakersRows(): React.ReactElement {
  return (
    <WithSettings testID="voice-profiles">
      {(data) => <Speakers preferences={data.preferences} />}
    </WithSettings>
  );
}

function Speakers({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const router = useRouter();
  const profiles = preferences.voiceProfiles;
  const recognises = speakersRecognised(preferences.callMode, preferences.voiceAgent.provider);
  const engine =
    preferences.callMode === 'direct'
      ? 'the chat’s agent'
      : VOICE_AGENT_PROVIDER_LABEL[preferences.voiceAgent.provider];
  const [adding, setAdding] = React.useState(false);
  const [name, setName] = React.useState('');
  const save = (next: VoiceProfile[]): Promise<boolean> =>
    patchShared('Voice profiles', { voiceProfiles: next });

  const add = (): void => {
    const trimmed = name.trim();
    if (trimmed === '') return;
    const id = `vp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    // The first person is usually the account's owner.
    const access: VoiceProfileAccess = profiles.length === 0 ? 'owner' : 'household';
    void save([...profiles, { id, name: trimmed, access, prompt: '', samples: 0 }]).then((ok) => {
      if (ok) {
        setName('');
        setAdding(false);
      }
    });
  };

  return (
    <>
      {profiles.map((p) => (
        <Row
          key={p.id}
          testID={`voice-person-${p.id}`}
          title={p.name}
          subtitle={p.samples === 0 ? 'No voice yet' : `${count(p.samples, 'sample')}`}
          subtitleTestID={`voice-person-${p.id}-state`}
          stack
          right={
            <>
              <Chips
                options={ACCESS}
                selected={p.access}
                labelOf={(a) => ACCESS_LABEL[a]}
                testIDPrefix={`voice-person-${p.id}-access`}
                labelPrefix={`What ${p.name} may do`}
                onSelect={(access) =>
                  void save(profiles.map((x) => (x.id === p.id ? { ...x, access } : x)))
                }
              />
              <SettingsButton
                testID={`voice-person-${p.id}-edit`}
                label="Prompt"
                variant="quiet"
                onPress={() =>
                  router.push({ pathname: '/settings/voice-person', params: { id: p.id } })
                }
              />
              <SettingsButton
                testID={`voice-person-${p.id}-remove`}
                label="Remove"
                variant="ghost"
                onPress={() => void save(profiles.filter((x) => x.id !== p.id))}
              />
            </>
          }
        />
      ))}
      {profiles.length < VOICE_PROFILES_MAX ? (
        adding ? (
          <Row title="Name" stack>
            <Field
              testID="voice-profile-new-name"
              accessibilityLabel="Name of the person to add"
              placeholder="Name"
              value={name}
              maxLength={60}
              onChangeText={setName}
              onSubmitEditing={add}
            />
            <SettingsButton
              testID="voice-profile-add"
              label="Add"
              disabled={name.trim() === ''}
              onPress={add}
            />
          </Row>
        ) : (
          <Row
            title=""
            right={
              <SettingsButton
                testID="voice-profile-add-open"
                label="Add person"
                variant="quiet"
                onPress={() => setAdding(true)}
              />
            }
          />
        )
      ) : null}
      {recognises ? (
        <>
          <Row title="Match" testID="voice-match-row" stack>
            <Chips
              options={MATCH_LEVELS}
              selected={levelOf(preferences.voiceMatchThreshold)}
              labelOf={(l) => MATCH_LABEL[l]}
              testIDPrefix="voice-match-level"
              labelPrefix="How sure Patch must be of a voice"
              onSelect={(l) =>
                void patchShared('Voice recognition', {
                  voiceMatchThreshold: VOICE_MATCH_LEVELS[l],
                })
              }
            />
          </Row>
          <Disclosure
            title="Advanced"
            summary={`${Math.round(preferences.voiceMatchThreshold * 100)}% similar`}
            testID="voice-match-advanced"
          >
            <CutOffRow threshold={preferences.voiceMatchThreshold} />
          </Disclosure>
        </>
      ) : (
        <Row
          title="Match when at least"
          testID="voice-match-unused"
          right={<RowValue>{`Not used with ${engine}`}</RowValue>}
        />
      )}
      <Disclosure title="Recent voices" testID="voice-recent-section">
        <RecentVoicesRows profiles={profiles} />
      </Disclosure>
    </>
  );
}

/** The exact cut-off: a similarity from 50% to 99%, written when it is left. */
function CutOffRow({ threshold }: { threshold: number }): React.ReactElement {
  const shown = Math.round(threshold * 100);
  const [draft, setDraft] = React.useState(String(shown));
  React.useEffect(() => setDraft(String(shown)), [shown]);
  const commit = (): void => {
    const n = Number(draft);
    if (!Number.isFinite(n) || n < 50 || n > 99) {
      setDraft(String(shown));
      return;
    }
    if (n !== shown) void patchShared('Voice recognition', { voiceMatchThreshold: n / 100 });
  };
  return (
    <Row title="Match when at least" testID="voice-match-cutoff-row" stack>
      <Field
        testID="voice-match-cutoff"
        accessibilityLabel="Match when at least, in percent"
        keyboardType="number-pad"
        value={draft}
        onChangeText={setDraft}
        onBlur={commit}
        onSubmitEditing={commit}
      />
    </Row>
  );
}

/** The last voices heard: when, who Patch took each for, and how close the match was. */
function RecentVoicesRows({ profiles }: { profiles: VoiceProfile[] }): React.ReactElement {
  const [state, setState] = React.useState<
    { kind: 'loading' } | { kind: 'ok'; recent: RecentVoice[] } | { kind: 'error'; message: string }
  >({ kind: 'loading' });
  React.useEffect(() => {
    let live = true;
    api
      .recentVoices()
      .then((r) => live && setState({ kind: 'ok', recent: r.recent }))
      .catch((e: Error) => live && setState({ kind: 'error', message: e.message }));
    return () => {
      live = false;
    };
  }, []);
  if (state.kind === 'loading') return <Row title="Loading…" />;
  if (state.kind === 'error')
    return <ErrorLine testID="voice-recent-error" message={state.message} />;
  return (
    <>
      {state.recent.map((v) => {
        const who = profiles.find((p) => p.id === v.matchedProfileId)?.name;
        return (
          <Row
            key={v.id}
            testID={`voice-recent-${v.id}`}
            title={who ?? 'No match'}
            right={
              <>
                <Muted>{ago(v.at)}</Muted>
                <RowValue
                  testID={`voice-recent-${v.id}-score`}
                >{`${Math.round(v.score * 100)}%`}</RowValue>
              </>
            }
          />
        );
      })}
    </>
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
