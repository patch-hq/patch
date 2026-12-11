// Settings → Manager, Settings → Dictation and Settings → Voice (design/settings-redesign).
//
// Manager — the Manager's own switches (Enabled, Quiet hours, Address word),
// then the model the Manager thread run on and their daily
// fresh session. Account-wide (`GET`/`PATCH /api/settings`): the loops that
// act on them run on the server. Each write settles on the server's answer; a
// failed write is said out loud and the control keeps showing what the server
// holds.
//
// Dictation — where each device's dictated words come from, and when a
// dictation sends. Meetings — how a meeting is transcribed.
//
// Voice calls — how a call is answered and the voice agent that answers it
// (VoiceAgentSection.tsx), then the rest folded into rows that open: voice
// devices, who is speaking, agents calling you, the instructions, spoken alerts
// and what voice has used.

import { pickerIds, pickerLabels, pickerProviders } from '@patch/wire/providerPickers';
import React from 'react';
import { SetupLine } from './SetupLine';
import { Alert } from 'react-native';
import { api, type AccountPreferences } from '../../api/rest';
import { useAccountKeys } from '../../lib/accountKeys';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePresenceStore } from '../../stores/presenceStore';
import {
  speechToTextLabel,
  SpeechToTextEngine,
  backendSetupLine,
  splitByUse,
  tidyApplies,
  type AudioSurfaceKind,
  DictationEngineSchema,
  type DictationEngine,
  type MeetingEngine,
} from '@patch/wire/audio';
import {
  DEFAULT_VOICE_GUEST_PROMPT,
  DEFAULT_VOICE_INSTRUCTIONS,
  DEFAULT_VOICE_RELAY_CHAT_REPLY,
  DEFAULT_VOICE_RELAY_FAILURE,
  DEFAULT_VOICE_RELAY_HANDOFF_ANSWER,
  DEFAULT_VOICE_RELAY_UNPROMPTED,
  DICTATION_PAUSE_CHOICES,
  MANAGER_WAKE_INTERVAL_CHOICES,
  ManagerWake,
  SPECIAL_THREAD_IDS,
  finishedStatusLine,
} from '@patch/wire';
import type { Open } from '@patch/wire';
import { HANDS_FREE_FOLLOW_UP_CHOICES } from '@patch/wire/audio';
type DictationPauseChoice = (typeof DICTATION_PAUSE_CHOICES)[number];
import { SettingsSection } from '../SettingsSection';
import { VoiceDevicesRows } from './DevicesSections';
import { SpokenSpeechRows } from './SpokenSpeech';
import {
  AgentsCallingRows,
  CallSection,
  SpeechDetectionSection,
  CostSection,
  InstructionsRows,
  VideoSection,
} from './VoiceAgentSection';
import { patchShared } from './sharedWrite';
import { ModelChoice } from './ModelChoice';
import { ManagerHomeSection } from './ManagerHomeSection';
import { SettingsPage } from './SettingsPage';
import { MeetingControls, TextPromptLink } from './PromptRows';
import { SpeakersRows } from './VoiceProfilesSection';
import {
  Chevron,
  Chips,
  Disclosure,
  Field,
  Muted,
  Row,
  RowValue,
  SettingsButton,
  ToggleRow,
  WithSettings,
} from './ui';
import { count } from '@patch/wire';

/** Write a preferences patch; a failure is reported, never swallowed. */
export function writePreferences(patch: Partial<AccountPreferences>): void {
  void useSettingsStore
    .getState()
    .updatePreferences(patch)
    .catch((e: Error) => Alert.alert('Settings failed', e.message));
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * An `HH:MM` field that commits on blur. A value that is not a time is refused
 * with a message and the field returns to what the server holds.
 */
function TimeField({
  value,
  testID,
  label,
  onCommit,
}: {
  value: string;
  testID: string;
  label: string;
  onCommit: (next: string) => void;
}): React.ReactElement {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  return (
    <Field
      testID={testID}
      accessibilityLabel={label}
      value={draft}
      onChangeText={setDraft}
      keyboardType="numbers-and-punctuation"
      placeholder="HH:MM"
      style={{ width: 72, textAlign: 'center' }}
      onBlur={() => {
        const next = draft.trim();
        if (next === value) return;
        if (!HHMM.test(next)) {
          Alert.alert('Invalid time', `${label} must be a 24-hour time like 07:30.`);
          setDraft(value);
          return;
        }
        onCommit(next);
      }}
    />
  );
}

// ── Manager ──────────────────────────────────────────────────────────────────

/** The Manager's options as sections: Settings → Manager and the panel on the Manager chat draw the same ones. */
export function ManagerOptions(): React.ReactElement {
  return (
    <WithSettings testID="manager">
      {(data) => (
        <>
          <ManagerHomeSection folder={data.preferences.managerFolder} />
          <SettingsSection title="Prompts" testID="settings-manager-prompts">
            <TextPromptLink layer="manager" preferences={data.preferences} />
            <TextPromptLink layer="manager-voice" preferences={data.preferences} />
          </SettingsSection>
          <SettingsSection title="Finished chats" testID="settings-manager-wake">
            <FinishedChatsControls preferences={data.preferences} />
          </SettingsSection>
          <SettingsSection title="Context" testID="settings-manager-context">
            <ManagerSessionRow />
            <ContextWindowRow value={data.preferences.managerContextWindow} />
          </SettingsSection>
          <SettingsSection title="Manager" testID="settings-manager">
            <QuietHoursRow preferences={data.preferences} />
            <ModelChoice
              label="Model"
              testID="special-thread-model"
              value={data.preferences.specialThreadModel}
              onSelect={(id) => writePreferences({ specialThreadModel: id })}
            />
            <ToggleRow
              label="Start a fresh session daily"
              testID="rotation-enabled"
              value={data.preferences.rotationEnabled}
              onChange={(next) => writePreferences({ rotationEnabled: next })}
            />
            <Row
              title="At"
              right={
                <TimeField
                  testID="rotation-time"
                  label="Fresh session at"
                  value={data.preferences.rotationTime}
                  onCommit={(v) => writePreferences({ rotationTime: v })}
                />
              }
            />
          </SettingsSection>
          <SettingsSection title="Calls" testID="settings-manager-calls">
            <CallControls preferences={data.preferences} />
          </SettingsSection>
        </>
      )}
    </WithSettings>
  );
}

export function ManagerPage(): React.ReactElement {
  return (
    <SettingsPage title="Manager" testID="settings-page-manager">
      <ManagerOptions />
    </SettingsPage>
  );
}

function QuietHoursRow({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  return (
    <Row
      title="Quiet hours"
      right={
        <>
          <TimeField
            testID="manager-quiet-start"
            label="Quiet hours start"
            value={preferences.quietHoursStart}
            onCommit={(v) => writePreferences({ quietHoursStart: v })}
          />
          <Muted>–</Muted>
          <TimeField
            testID="manager-quiet-end"
            label="Quiet hours end"
            value={preferences.quietHoursEnd}
            onCommit={(v) => writePreferences({ quietHoursEnd: v })}
          />
        </>
      }
    />
  );
}

function CallControls({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const [addressWord, setAddressWord] = React.useState(preferences.addressWord);
  // Track the server's value until the field is edited, so a later load is not
  // left showing a stale word.
  React.useEffect(() => setAddressWord(preferences.addressWord), [preferences.addressWord]);
  return (
    <>
      <Row
        title="Address word"
        right={
          <Field
            testID="manager-address-word"
            accessibilityLabel="Address word"
            value={addressWord}
            onChangeText={setAddressWord}
            style={{ width: 120 }}
            onBlur={() => {
              const next = addressWord.trim();
              if (next === '' || next === preferences.addressWord) {
                setAddressWord(preferences.addressWord);
                return;
              }
              writePreferences({ addressWord: next });
            }}
          />
        }
      />
      <Row title="Hands-free follow-up" testID="hands-free-follow-up-row" stack>
        <Chips
          options={HANDS_FREE_FOLLOW_UP_CHOICES.map(String)}
          selected={String(preferences.handsFreeFollowUpSeconds)}
          labelOf={(o) => (o === '0' ? 'Off' : `${o} s`)}
          testIDPrefix="hands-free-follow-up"
          labelPrefix="Hands-free follow-up"
          onSelect={(o) =>
            writePreferences({
              handsFreeFollowUpSeconds: Number(o) as (typeof HANDS_FREE_FOLLOW_UP_CHOICES)[number],
            })
          }
        />
      </Row>
    </>
  );
}

const WAKE_LABELS: Record<ManagerWake, string> = {
  off: 'Off',
  each: 'Each one',
  batched: 'Batched',
};

/** A batch interval as Settings names it: 30 min, 2 h, a day. */
export function intervalLabel(minutes: number): string {
  if (minutes < 60 || minutes % 60 !== 0) return `${minutes} min`;
  return minutes === 1440 ? 'a day' : `${minutes / 60} h`;
}

/** Finished chats → the Manager (spec/06 § Finished chats): when, and how often batched. */
function FinishedChatsControls({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  const intervals = MANAGER_WAKE_INTERVAL_CHOICES.map(String);
  const current = String(preferences.managerWakeIntervalMinutes);
  const status = useFinishedStatusLine();
  return (
    <>
      <Row
        testID="manager-wake"
        title="Send to the Manager"
        subtitle={status}
        subtitleTestID="manager-finished-status"
        stack
      >
        <Chips
          options={ManagerWake.options}
          selected={preferences.managerWake}
          labelOf={(w) => WAKE_LABELS[w]}
          testIDPrefix="manager-wake-mode"
          labelPrefix="Send finished chats"
          onSelect={(w) => writePreferences({ managerWake: w })}
        />
      </Row>
      {preferences.managerWake === 'batched' ? (
        <Row testID="manager-wake-interval" title="Every" stack>
          <Chips
            options={intervals.includes(current) ? intervals : [...intervals, current]}
            selected={current}
            labelOf={(m) => intervalLabel(Number(m))}
            testIDPrefix="manager-wake-interval"
            labelPrefix="Batch every"
            onSelect={(m) => writePreferences({ managerWakeIntervalMinutes: Number(m) })}
          />
        </Row>
      ) : null}
    </>
  );
}

/** What is waiting for the Manager and when the last delivery went (spec/06 § Finished chats). */
function useFinishedStatusLine(): string {
  const [line, setLine] = React.useState('Loading…');
  React.useEffect(() => {
    let live = true;
    const load = (): void => {
      api
        .managerFinished()
        .then((s) => live && setLine(finishedStatusLine(s)))
        .catch((e: Error) => live && setLine(`Could not read finished chats: ${e.message}`));
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return line;
}

/** Context → This session (spec/06 § Bounded context), with Clear. */
function ManagerSessionRow(): React.ReactElement {
  const [session, setSession] = React.useState<
    { messages: number; startedAt: number } | null | undefined | 'error'
  >(undefined);
  const load = React.useCallback(() => {
    api
      .getChatSession(SPECIAL_THREAD_IDS.manager)
      .then((r) => setSession(r.session ?? null))
      .catch(() => setSession('error'));
  }, []);
  React.useEffect(load, [load]);
  const text =
    session === 'error'
      ? 'Could not read the session'
      : session === undefined
        ? 'Loading…'
        : session === null
          ? 'No session yet'
          : `${count(session.messages, 'message')} · started ${new Date(
              session.startedAt,
            ).toLocaleString([], {
              hour: '2-digit',
              minute: '2-digit',
              day: 'numeric',
              month: 'short',
            })}`;
  return (
    <Row
      testID="manager-session"
      title="This session"
      subtitle={text}
      right={
        <SettingsButton
          label="Clear"
          testID="manager-clear"
          disabled={session === null || session === undefined || session === 'error'}
          onPress={() => {
            api
              .rotateChat(SPECIAL_THREAD_IDS.manager, { carry: false })
              .then(load)
              .catch((e: Error) => Alert.alert('Could not clear the session', e.message));
          }}
        />
      }
    />
  );
}

/** Context → Start fresh after N messages, keeping half (spec/06 § Bounded context). */
function ContextWindowRow({ value }: { value: number }): React.ReactElement {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  return (
    <Row
      testID="manager-context-window-row"
      title="Start fresh after"
      subtitle={`messages, keeping the last ${Math.max(1, Math.floor(value / 2))}`}
      right={
        <Field
          testID="manager-context-window"
          accessibilityLabel="Start a fresh session after (messages)"
          value={draft}
          onChangeText={setDraft}
          keyboardType="number-pad"
          style={{ width: 72, textAlign: 'center' }}
          onBlur={() => {
            const next = draft.trim();
            if (next === String(value)) return;
            if (!/^[1-9]\d*$/.test(next)) {
              Alert.alert('Invalid number', 'Start fresh after must be a whole number above 0.');
              setDraft(String(value));
              return;
            }
            writePreferences({ managerContextWindow: Number(next) });
          }}
        />
      }
    />
  );
}

// ── Voice ────────────────────────────────────────────────────────────────────

const DICTATION_LABELS = pickerLabels<DictationEngine>(pickerProviders('dictation'));
/** Devices that dictate: phones, desktop apps and browsers. */
const DICTATING_KINDS = new Set(['mobile', 'desktop', 'web']);
const MEETING_ENGINES = pickerIds<MeetingEngine>(pickerProviders('meeting'));
const MEETING_LABELS = pickerLabels<MeetingEngine>(pickerProviders('meeting'));
export function DictationPage(): React.ReactElement {
  return (
    <SettingsPage title="Dictation" testID="settings-page-dictation">
      <SettingsSection title="Dictate with" testID="settings-voice-dictation-engines">
        <DictateWith />
      </SettingsSection>
      <SettingsSection title="When to send" testID="settings-voice-dictation">
        <WithSettings testID="voice-dictation">
          {(data) => (
            <>
              <ToggleRow
                label="Dictation: detect when I've finished"
                testID="dictation-turn-detection"
                value={data.preferences.dictationTurnDetection}
                onChange={(next) =>
                  void patchShared('Turn detection', { dictationTurnDetection: next })
                }
              />
              <Row
                title={
                  data.preferences.dictationTurnDetection
                    ? 'Send anyway after a pause of'
                    : 'Send after a pause of'
                }
                testID="dictation-pause-row"
                stack
              >
                <Chips
                  options={DICTATION_PAUSE_CHOICES}
                  selected={String(data.preferences.dictationPauseSeconds) as DictationPauseChoice}
                  testIDPrefix="dictation-pause"
                  labelPrefix="Dictation pause"
                  labelOf={(c) => `${c}s`}
                  onSelect={(c) =>
                    void patchShared('Dictation pause', { dictationPauseSeconds: Number(c) })
                  }
                />
              </Row>
            </>
          )}
        </WithSettings>
      </SettingsSection>
    </SettingsPage>
  );
}

export function MeetingsPage(): React.ReactElement {
  return (
    <SettingsPage title="Meetings" testID="settings-page-meetings">
      <SettingsSection testID="settings-voice-meeting">
        <MeetingEngineRow />
      </SettingsSection>
      <WithSettings testID="meeting-settings">
        {(data) => (
          <>
            <SettingsSection title="Models and timing" testID="settings-meeting-models">
              <MeetingControls preferences={data.preferences} />
            </SettingsSection>
            <SettingsSection title="Prompts" testID="settings-meeting-prompts">
              <TextPromptLink layer="meeting-now" preferences={data.preferences} />
              <TextPromptLink layer="meeting-notes" preferences={data.preferences} />
              <TextPromptLink layer="meeting-actions" preferences={data.preferences} />
            </SettingsSection>
          </>
        )}
      </WithSettings>
    </SettingsPage>
  );
}

/** The sections that open into a card of their own. */
type Section = 'devices' | 'speakers';

export function VoicePage(): React.ReactElement {
  const [open, setOpen] = React.useState<Set<Section>>(new Set());
  const toggle = (s: Section): void =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(s)) next.add(s);
      return next;
    });
  return (
    <SettingsPage title="Voice calls" testID="settings-page-voice">
      <CallSection />
      <SpeechDetectionSection />
      <VideoSection />
      <CostSection />
      {open.has('devices') ? (
        <SettingsSection
          title="Voice devices"
          testID="settings-voice-devices"
          onClose={() => toggle('devices')}
        >
          <VoiceDevicesRows />
        </SettingsSection>
      ) : null}
      {open.has('speakers') ? (
        <SettingsSection
          title="Who is speaking"
          testID="settings-voice-profiles"
          onClose={() => toggle('speakers')}
        >
          <SpeakersRows />
        </SettingsSection>
      ) : null}
      <WithSettings testID="voice-more">
        {(data) => <MoreSection preferences={data.preferences} open={open} onOpen={toggle} />}
      </WithSettings>
    </SettingsPage>
  );
}

/**
 * Everything else, folded away: the voice devices and who is speaking open into
 * a card of their own; the rest open in place.
 */
function MoreSection({
  preferences,
  open,
  onOpen,
}: {
  preferences: AccountPreferences;
  open: Set<Section>;
  onOpen: (s: Section) => void;
}): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const devices = useSettingsStore((s) => s.data?.devices ?? null);
  const people = preferences.voiceProfiles.length;
  const usages = Object.values(hosts).flatMap((h) =>
    h.host?.voiceUsage ? [h.host.voiceUsage] : [],
  );
  const monthCalls = usages.reduce((n, u) => n + u.monthCalls, 0);
  const instructionsCustom = instructionsAreCustom(preferences);
  return (
    <SettingsSection title="More" testID="settings-voice-more">
      {open.has('devices') ? null : (
        <Row
          title="Voice devices"
          testID="voice-more-devices"
          onPress={() => onOpen('devices')}
          right={
            <>
              <RowValue>
                {devices === null
                  ? ''
                  : String(devices.filter((d) => d.surfaceKind === 'voice-device').length)}
              </RowValue>
              <Chevron />
            </>
          }
        />
      )}
      {open.has('speakers') ? null : (
        <Row
          title="Who is speaking"
          testID="voice-more-speakers"
          onPress={() => onOpen('speakers')}
          right={
            <>
              <RowValue>{`${count(people, 'person', 'people')}`}</RowValue>
              <Chevron />
            </>
          }
        />
      )}
      <AgentsCallingRows preferences={preferences} />
      <Disclosure
        title="Instructions"
        summary={instructionsCustom ? 'Custom' : 'Default'}
        testID="voice-instructions-section"
      >
        <InstructionsRows preferences={preferences} />
      </Disclosure>
      <SpokenSpeechRows />
      {usages.length > 0 ? (
        <Disclosure
          title="Usage"
          summary={`${count(monthCalls, 'call')} this month`}
          testID="voice-usage"
        >
          <VoiceUsageRows usages={usages} />
        </Disclosure>
      ) : null}
    </SettingsSection>
  );
}

/** Instructions are Default until the user has written any of them. */
function instructionsAreCustom(p: AccountPreferences): boolean {
  return (
    p.voiceInstructions !== DEFAULT_VOICE_INSTRUCTIONS ||
    p.voiceRelayHandoffAnswer !== DEFAULT_VOICE_RELAY_HANDOFF_ANSWER ||
    p.voiceRelayChatReply !== DEFAULT_VOICE_RELAY_CHAT_REPLY ||
    p.voiceRelayUnprompted !== DEFAULT_VOICE_RELAY_UNPROMPTED ||
    p.voiceRelayFailure !== DEFAULT_VOICE_RELAY_FAILURE ||
    p.voiceGuestPrompt !== DEFAULT_VOICE_GUEST_PROMPT
  );
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-GB');

type VoiceUsage = NonNullable<
  ReturnType<typeof usePresenceStore.getState>['hosts'][string]['host']
>['voiceUsage'];

/** What voice has used across every host: tokens, ElevenLabs credits, and the plan. */
function VoiceUsageRows({ usages }: { usages: NonNullable<VoiceUsage>[] }): React.ReactElement {
  const sum = (f: (u: NonNullable<VoiceUsage>) => number | undefined): number =>
    usages.reduce((n, u) => n + (f(u) ?? 0), 0);
  const plan = usages.find((u) => u.elevenLabsPlan !== undefined)?.elevenLabsPlan;
  const line = (c: number, t: number, cr: number, sub: number): string =>
    `${count(c, 'call')} · ${fmtInt(t)} tokens · ${fmtInt(cr)} ElevenLabs credits${
      sub > 0 ? ` · ${fmtInt(sub)} Claude subscription tokens` : ''
    }`;
  return (
    <>
      <Row
        title="This month"
        testID="voice-usage-month"
        subtitle={line(
          sum((u) => u.monthCalls),
          sum((u) => u.monthTokens),
          sum((u) => u.monthCredits),
          sum((u) => u.monthSubscriptionTokens),
        )}
      />
      <Row
        title="In all"
        testID="voice-usage-all"
        subtitle={line(
          sum((u) => u.allCalls),
          sum((u) => u.allTokens),
          sum((u) => u.allCredits),
          sum((u) => u.allSubscriptionTokens),
        )}
      />
      {plan ? (
        <Row
          title="ElevenLabs plan"
          testID="voice-usage-plan"
          subtitle={`${fmtInt(plan.used)} of ${fmtInt(plan.limit)} credits used`}
        />
      ) : null}
    </>
  );
}

/** Who transcribes a meeting; the paid engines are chosen deliberately. */
function MeetingEngineRow(): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const accountKeys = useAccountKeys();
  return (
    <WithSettings testID="voice-meeting-engine">
      {(data) => {
        const voiceConfig = data.preferences.voiceConfig;
        const status =
          accountKeys === null ? null : backendSetupLine(voiceConfig.meeting, accountKeys);
        return (
          <Row
            title="Transcription"
            testID="meeting-engine"
            subtitle={status ? <SetupLine text={status} testID="meeting-engine-keys" /> : undefined}
            stack
          >
            <Chips
              options={MEETING_ENGINES}
              selected={voiceConfig.meeting}
              labelOf={(e) => MEETING_LABELS[e]}
              disabled={busy}
              testIDPrefix="meeting-engine"
              labelPrefix="Meeting transcription"
              onSelect={(meeting) => {
                setBusy(true);
                void useSettingsStore
                  .getState()
                  .updatePreferences({ voiceConfig: { ...voiceConfig, meeting } })
                  .catch((e: Error) => Alert.alert('Settings failed', e.message))
                  .finally(() => setBusy(false));
              }}
            />
          </Row>
        );
      }}
    </WithSettings>
  );
}

/**
 * Where dictation's words come from (spec/07 § Dictation engines): this
 * device's engine, tidy-up where the engine has one, the other devices, and the
 * ones no longer in use.
 */
function DictateWith(): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const accountKeys = useAccountKeys();
  return (
    <WithSettings testID="voice-dictation-engines">
      {(data) => {
        const voiceConfig = data.preferences.voiceConfig;
        const dictation = voiceConfig.dictation;
        const own = data.preferences.deviceDictation ?? {};
        const dictating = data.devices.filter((d) => DICTATING_KINDS.has(d.surfaceKind));
        const here = dictating.find((d) => d.isCurrent);
        const { active, unused } = splitByUse(
          dictating.filter((d) => !d.isCurrent),
          Date.now(),
        );
        const engineOf = (d: (typeof dictating)[number]): Open<DictationEngine> =>
          own[d.surfaceId] ?? (d.surfaceKind === 'mobile' ? dictation.phone : dictation.computer);
        const keys = (engine: Open<DictationEngine>, testID: string): React.ReactNode => {
          const status = accountKeys === null ? null : backendSetupLine(engine, accountKeys);
          return status ? <SetupLine text={status} testID={testID} /> : undefined;
        };
        const engineRow = (d: (typeof dictating)[number], title: string): React.ReactElement => {
          const engine = engineOf(d);
          return (
            <Row
              key={d.surfaceId}
              title={title}
              testID={`dictation-device-${d.surfaceId}`}
              subtitle={keys(engine, `dictation-${d.surfaceId}-keys`)}
              stack
            >
              <Chips
                options={pickerIds<DictationEngine>(
                  pickerProviders('dictation', { surfaceKind: d.surfaceKind as AudioSurfaceKind }),
                )}
                // Chosen on a newer build, it can be an engine this one does not list: nothing is selected, and the row's setup line says to update.
                selected={DictationEngineSchema.isKnown(engine) ? engine : undefined}
                labelOf={(e) => DICTATION_LABELS[e]}
                disabled={busy}
                testIDPrefix={`dictation-device-${d.surfaceId}`}
                labelPrefix={`${d.label} dictation`}
                onSelect={(next) => {
                  setBusy(true);
                  void patchShared('Dictation', {
                    deviceDictation: { ...own, [d.surfaceId]: next },
                  }).finally(() => setBusy(false));
                }}
              />
            </Row>
          );
        };
        const tidyOptions = ['off', ...SpeechToTextEngine.options] as const;
        return (
          <>
            {here !== undefined ? engineRow(here, 'This device') : null}
            {here !== undefined && tidyApplies(engineOf(here)) ? (
              <Row title="Tidy up each phrase with" testID="dictation-tidy-row" stack>
                <Chips
                  options={tidyOptions}
                  selected={dictation.tidy ? voiceConfig.speechToText : 'off'}
                  labelOf={(e) => (e === 'off' ? 'Off' : speechToTextLabel(e))}
                  disabled={busy}
                  testIDPrefix="dictation-tidy"
                  labelPrefix="Tidy up each phrase with"
                  onSelect={(next) => {
                    setBusy(true);
                    // One speech-to-text setting: choosing an engine here sets it for calls and notes too.
                    const config =
                      next === 'off'
                        ? { ...voiceConfig, dictation: { ...dictation, tidy: false } }
                        : {
                            ...voiceConfig,
                            speechToText: next,
                            dictation: { ...dictation, tidy: true },
                          };
                    void useSettingsStore
                      .getState()
                      .updatePreferences({ voiceConfig: config })
                      .catch((e: Error) => Alert.alert('Settings failed', e.message))
                      .finally(() => setBusy(false));
                  }}
                />
              </Row>
            ) : null}
            {active.length > 0 ? (
              <Disclosure
                title="Other devices"
                summary={`${active.length} active`}
                testID="dictation-others"
              >
                {active.map((d) => engineRow(d, d.label))}
              </Disclosure>
            ) : null}
            {unused.length > 0 ? (
              <Row
                title=""
                right={
                  <SettingsButton
                    testID="dictation-remove-unused"
                    label={`Remove ${unused.length} not used for 30 days`}
                    variant="quiet"
                    disabled={busy}
                    onPress={() => {
                      setBusy(true);
                      void Promise.all(unused.map((d) => api.revoke(d.surfaceId)))
                        .catch((e: Error) => Alert.alert('Revoke failed', e.message))
                        .finally(() => {
                          setBusy(false);
                          void useSettingsStore.getState().load();
                        });
                    }}
                  />
                }
              />
            ) : null}
          </>
        );
      }}
    </WithSettings>
  );
}
