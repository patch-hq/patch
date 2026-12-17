// Settings → Voice calls on the phone, at parity with web (spec/15 § Settings
// tab, spec/14 § Voice): how a call is answered, the voice agent revealed one
// choice at a time with its sound drawn from the engine description
// (voiceEngines.ts) by one generic renderer, Agents calling you, and the
// instructions.

import React from 'react';
import { SetupLine } from './SetupLine';
import { AppState, PanResponder, Text, View, type LayoutChangeEvent } from 'react-native';
import {
  CATALOG_PROVIDER_LABEL,
  VOICE_AGENT_ENGINES,
  VOICE_AGENT_PROVIDER_LABEL,
  VoiceAgentProvider,
  soundValues,
  voiceCatalogView,
  elevenLabsModelChoices,
  backendSetupLine,
  toneFor,
  setupVoice,
  voiceChoices,
  ttsVoiceChoices,
  defaultTtsVoice,
  localModelGroups,
  SUBSCRIPTION_MODEL,
  CALL_ROW,
  type GroupedCatalogItem,
  SpeechToTextEngine,
  speechToTextLabel,
  hostedAgent,
  type HostedVoiceAgentProvider,
  type LocalSetup,
  voiceToneKey,
  type CatalogProvider,
  type SliderControl,
  type SoundValue,
  type SoundValues,
  type VoiceCatalogEntry,
  type VoiceCatalogView,
  type VoiceEngine,
  VIDEO_SHARPNESS,
  VideoSharpness,
} from '@patch/wire/audio';
import {
  PAUSE_WHEN_QUIET_CHOICES,
  modelAccountConnected,
  providerAttentionLines,
  TtsBackendId,
  ttsBackendLabel,
  VOICE_START_MESSAGES_MIN,
  VOICE_START_MESSAGES_MAX,
  errorCopy,
} from '@patch/wire';
import type { AccountPreferences } from '../../api/rest';
import { accountKeys, useAccountKeys } from '../../lib/accountKeys';
import { space, typography, useTheme } from '../../lib/theme';
import { usePresenceStore } from '../../stores/presenceStore';
import { useUiStore } from '../../stores/uiStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { ensurePermission } from '../../lib/permissionGate';
import { canRingFullScreen } from '../../lib/ringModule';
import { OptionPicker } from '../OptionPicker';
import { ThinkingModelPicker } from './ThinkingModelPicker';
import { DirectCallRows, FineTuning } from './DirectCallsSection';
import { SettingsSection } from '../SettingsSection';
import { sendToHost } from './hostSend';
import { PromptLink } from './PromptLink';
import { patchShared } from './sharedWrite';
import {
  Chips,
  Disclosure,
  Field,
  Muted,
  PickerLine,
  SettingsButton,
  ToggleRow,
  WithSettings,
} from './ui';
import { Row } from '../ui/Row';
import { CALL_SOUND_VOLUME_SLIDER, plural } from '@patch/wire';
import { playCallSound } from '../../lib/callSounds';

/** The lists Settings shows for a provider, from whichever host read them. */
export function useVoiceCatalog(provider: CatalogProvider): VoiceCatalogView {
  const hosts = usePresenceStore((s) => s.hosts);
  const keys = useAccountKeys() ?? {};
  return voiceCatalogView(
    provider,
    Object.values(hosts).flatMap((h) =>
      h.host
        ? [{ hostName: h.host.hostName, online: h.online, voiceCatalog: h.host.voiceCatalog }]
        : [],
    ),
    keys,
  );
}

/** Ask every online host to read the provider's lists again, with the account's key. */
export function refreshVoiceCatalog(provider: CatalogProvider): void {
  if (accountKeys()?.[provider] !== true) {
    useUiStore.getState().pushError(errorCopy.title('noAccountKey'), {
      detail: `${CATALOG_PROVIDER_LABEL[provider]}: add it in Settings → Connected services`,
    });
    return;
  }
  for (const h of Object.values(usePresenceStore.getState().hosts)) {
    if (!h.online) continue;
    sendToHost(
      h.hostId,
      { type: 'host.voice_catalog_refresh', hostId: h.hostId, provider },
      'Refresh',
    );
  }
}

export function catalogText(
  view: VoiceCatalogView,
  provider: CatalogProvider,
  count: number,
  noun: string,
): string {
  const name = CATALOG_PROVIDER_LABEL[provider];
  if (view.state === 'ready') return `${count} ${plural(count, noun)}`;
  if (view.state === 'loading') return `Loading ${noun}s…`;
  if (view.state === 'failed') return `Could not read ${name}'s ${noun}s: ${view.message}`;
  return `Add an API key for ${name} in Settings → Connected services to list its ${noun}s.`;
}

/** A choice from a provider's list. A stored id the list no longer has is kept and marked. */
function CatalogPicker({
  items,
  value,
  placeholder,
  disabled,
  testID,
  onSelect,
}: {
  items: GroupedCatalogItem[] | undefined;
  value: string | undefined;
  placeholder: string;
  disabled: boolean;
  testID: string;
  onSelect: (id: string) => void;
}): React.ReactElement {
  const found = items?.find((i) => i.id === value);
  const label =
    value === undefined
      ? placeholder
      : found
        ? found.group !== undefined
          ? `${found.group} · ${found.label}`
          : found.label
        : items === undefined
          ? value
          : `${value} (no longer offered)`;
  return (
    <OptionPicker
      testID={testID}
      selectedId={value ?? ''}
      selectedLabel={label}
      options={items ?? []}
      disabled={disabled}
      onSelect={onSelect}
      emptyText="Nothing listed"
    />
  );
}

/** A slider's value as Settings shows it: `0.7`, `0.95×`. */
function sliderText(c: SliderControl, n: number): string {
  if (n === c.min && c.minLabel !== undefined) return c.minLabel;
  return `${Math.round(n * 100) / 100}${c.suffix ?? ''}`;
}

/** Snap a raw value onto the control's steps and bounds. */
export function snap(c: SliderControl, raw: number): number {
  const stepped = Math.round((raw - c.min) / c.step) * c.step + c.min;
  return Math.round(Math.min(c.max, Math.max(c.min, stepped)) * 1000) / 1000;
}

/**
 * A slider drawn from plain views (no native module, so it ships over the
 * air). Drag or tap the track; an accessibility increment/decrement moves one
 * step. Writes once, when the finger lifts; the thumb holds the drafted value until the saved one arrives. Children ignore touches so `locationX` is always track-relative.
 */
export function SoundSlider({
  control,
  value,
  disabled,
  testID,
  onCommit,
}: {
  control: SliderControl;
  value: number;
  disabled: boolean;
  testID: string;
  onCommit: (n: number) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [width, setWidth] = React.useState(0);
  const [draft, setDraft] = React.useState<number | null>(null);
  const shown = draft ?? value;
  React.useEffect(() => setDraft(null), [value]);
  const at = (x: number): number =>
    snap(
      control,
      control.min + (Math.max(0, Math.min(width, x)) / (width || 1)) * (control.max - control.min),
    );
  const latest = React.useRef({ at, value, onCommit, disabled });
  latest.current = { at, value, onCommit, disabled };
  const responder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !latest.current.disabled,
        onMoveShouldSetPanResponder: () => !latest.current.disabled,
        onPanResponderGrant: (e) => setDraft(latest.current.at(e.nativeEvent.locationX)),
        onPanResponderMove: (e) => setDraft(latest.current.at(e.nativeEvent.locationX)),
        onPanResponderRelease: (e) => {
          const next = latest.current.at(e.nativeEvent.locationX);
          if (next === latest.current.value) {
            setDraft(null);
            return;
          }
          setDraft(next);
          latest.current.onCommit(next);
        },
        onPanResponderTerminate: () => setDraft(null),
      }),
    [],
  );
  const fraction = (shown - control.min) / (control.max - control.min);
  const step = (dir: 1 | -1): void => {
    const next = snap(control, value + dir * control.step);
    if (next !== value) onCommit(next);
  };
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View
          testID={testID}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={control.label}
          accessibilityValue={{ text: sliderText(control, shown) }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
          onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
          style={{ flex: 1, height: 28, justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}
          {...responder.panHandlers}
        >
          <View
            pointerEvents="none"
            style={{ height: 4, borderRadius: 2, backgroundColor: colors.divider }}
          />
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: 0,
              width: `${fraction * 100}%`,
              height: 4,
              borderRadius: 2,
              backgroundColor: colors.leaf,
            }}
          />
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: Math.max(0, fraction * width - 9),
              width: 18,
              height: 18,
              borderRadius: 9,
              backgroundColor: colors.leaf,
            }}
          />
        </View>
        <Text
          testID={`${testID}-value`}
          style={{ ...typography.body, color: colors.ink2, minWidth: 44, textAlign: 'right' }}
        >
          {sliderText(control, shown)}
        </Text>
      </View>
      {control.low || control.high ? (
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            marginRight: 44 + space.md,
          }}
        >
          <Muted>{control.low ?? ''}</Muted>
          <Muted>{control.high ?? ''}</Muted>
        </View>
      ) : null}
    </View>
  );
}

/** Tone: raw text kept per voice. Saved when the field loses focus. */
function ToneRow({
  engine,
  voice,
  tones,
  testID,
}: {
  engine: string;
  voice: string;
  tones: AccountPreferences['voiceTones'];
  testID: string;
}): React.ReactElement {
  const key = voiceToneKey(engine, voice);
  const saved = tones[key] ?? '';
  const [draft, setDraft] = React.useState(saved);
  React.useEffect(() => setDraft(saved), [saved]);
  return (
    <Row title="Tone" testID={`${testID}-row`} stack>
      <Field
        testID={testID}
        accessibilityLabel="Tone"
        multiline
        value={draft}
        onChangeText={setDraft}
        onBlur={() => {
          if (draft === saved) return;
          const next = { ...tones };
          if (draft.trim() === '') delete next[key];
          else next[key] = draft;
          void patchShared('Tone', { voiceTones: next });
        }}
      />
    </Row>
  );
}

/**
 * An engine's "how it sounds" controls, drawn from its description: the same
 * renderer for every engine. `voice` keys the tone.
 */
export function SoundControls({
  engine,
  stored,
  voice,
  tones,
  catalog,
  disabled,
  testID,
  onChange,
}: {
  engine: VoiceEngine;
  stored: SoundValues;
  voice: string;
  tones: AccountPreferences['voiceTones'];
  catalog: VoiceCatalogEntry | undefined;
  disabled: boolean;
  testID: string;
  onChange: (next: SoundValues) => void;
}): React.ReactElement {
  const values = soundValues(engine, stored);
  const set = (key: string, v: SoundValue): void => onChange({ ...stored, [key]: v });
  return (
    <>
      {engine.controls.map((c) => {
        const id = `${testID}-${c.key}`;
        if (c.kind === 'tone') {
          return <ToneRow key={c.key} engine={engine.id} voice={voice} tones={tones} testID={id} />;
        }
        if (c.kind === 'toggle') {
          return (
            <ToggleRow
              key={c.key}
              label={c.label}
              testID={id}
              value={values[c.key] === true}
              disabled={disabled}
              onChange={(on) => set(c.key, on)}
            />
          );
        }
        if (c.kind === 'slider') {
          return (
            <Row key={c.key} title={c.label} testID={`${id}-row`} stack>
              <SoundSlider
                control={c}
                value={values[c.key] as number}
                disabled={disabled}
                testID={id}
                onCommit={(n) => set(c.key, n)}
              />
            </Row>
          );
        }
        if (c.kind === 'choice') {
          return (
            <Row key={c.key} title={c.label} testID={`${id}-row`} stack>
              <Chips
                options={c.options.map((o) => o.id)}
                selected={values[c.key] as string}
                labelOf={(o) => c.options.find((x) => x.id === o)?.label ?? o}
                disabled={disabled}
                testIDPrefix={id}
                labelPrefix={c.label}
                onSelect={(o) => set(c.key, o)}
              />
            </Row>
          );
        }
        return (
          <Row key={c.key} title={c.label} testID={`${id}-row`} stack>
            <CatalogPicker
              items={catalog?.[c.list]}
              value={values[c.key] as string | undefined}
              placeholder={c.placeholder}
              disabled={disabled || catalog === undefined}
              testID={id}
              onSelect={(v) => set(c.key, v)}
            />
          </Row>
        );
      })}
    </>
  );
}

/**
 * The voice agent's own rows (spec/07 § The voice agent): which provider, its
 * model, voice and how it sounds. A list says why it is empty (loading, failed,
 * no key); a good one says nothing.
 */
function VoiceAgentRows({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const hosted = hostedAgent(preferences.voiceAgent);
  return hosted === null ? (
    <LocalAgentRows preferences={preferences} />
  ) : (
    <HostedAgentRows provider={hosted.provider} preferences={preferences} />
  );
}

/** The provider choice, Local first: the same row whichever provider is chosen. */
function ProviderRow({
  preferences,
  subtitle,
}: {
  preferences: AccountPreferences;
  subtitle?: React.ReactNode;
}): React.ReactElement {
  const agent = preferences.voiceAgent;
  return (
    <Row title="Voice agent" testID="voice-provider" subtitle={subtitle} stack>
      <Chips
        options={
          [
            'local',
            'gemini',
            'openai',
            'elevenlabs',
          ] as const satisfies readonly VoiceAgentProvider[]
        }
        selected={agent.provider}
        labelOf={(p) => VOICE_AGENT_PROVIDER_LABEL[p]}
        testIDPrefix="voice-agent-provider"
        labelPrefix="Voice agent"
        onSelect={(p) => void patchShared('Voice agent', { voiceAgent: { ...agent, provider: p } })}
      />
    </Row>
  );
}

function HostedAgentRows({
  provider,
  preferences,
}: {
  provider: HostedVoiceAgentProvider;
  preferences: AccountPreferences;
}): React.ReactElement {
  const colors = useTheme();
  const hosts = usePresenceStore((s) => s.hosts);
  const agent = preferences.voiceAgent;
  const view = useVoiceCatalog(provider);
  const entry = view.state === 'ready' ? view.entry : undefined;
  const setup = agent.setups[provider];
  const voice = setupVoice(agent);
  const writeSetup = (next: typeof setup): void =>
    void patchShared('Voice agent', {
      voiceAgent: { ...agent, setups: { ...agent.setups, [provider]: next } },
    });
  const keys = useAccountKeys();
  const keyStatus = keys === null ? null : backendSetupLine(provider, keys);
  const shared = useSettingsStore((s) => s.data?.shared ?? null);
  const attention = providerAttentionLines(
    provider,
    shared?.secrets.providerKeys.find((k) => k.id === provider)?.check,
    Object.values(hosts).flatMap((h) => (h.host ? [h.host] : [])),
  );
  const customSound =
    Object.keys(setup.sound).length > 0 ||
    toneFor(preferences.voiceTones, provider, voice) !== undefined;
  const modelTitle = CALL_ROW.model;
  return (
    <>
      <ProviderRow
        preferences={preferences}
        subtitle={
          keyStatus || attention.length > 0 ? (
            <>
              {keyStatus ? <SetupLine text={keyStatus} testID="voice-keys" /> : null}
              {attention.map((line, i) => (
                <Text key={line} testID={`voice-attention-${i}`}>
                  {line}
                </Text>
              ))}
            </>
          ) : undefined
        }
      />
      <Row
        title={modelTitle}
        testID="voice-agent-model-row"
        subtitle={
          view.state === 'ready' ? undefined : (
            <Text
              testID="voice-agent-model-status"
              style={{
                ...typography.meta,
                color: view.state === 'failed' ? colors.red : colors.ink3,
              }}
            >
              {catalogText(view, provider, 0, 'model')}
            </Text>
          )
        }
        stack
      >
        <PickerLine>
          <CatalogPicker
            items={entry?.models}
            value={setup.model}
            placeholder="Choose a model"
            disabled={entry === undefined}
            testID="voice-agent-model"
            onSelect={(model) => writeSetup({ ...setup, model })}
          />
          {view.state === 'ready' || view.state === 'no-key' ? null : (
            <SettingsButton
              testID="voice-agent-model-refresh"
              label="Refresh"
              onPress={() => refreshVoiceCatalog(provider)}
            />
          )}
        </PickerLine>
      </Row>
      {setup.model === undefined ? null : (
        <Row title={CALL_ROW.voice} testID="voice-agent-voice-row" stack>
          <CatalogPicker
            items={entry?.voices && voiceChoices(provider, entry.voices)}
            value={voice}
            placeholder={provider === 'elevenlabs' ? "Agent's own voice" : 'Choose a voice'}
            disabled={entry === undefined}
            testID="voice-agent-voice"
            onSelect={(voice) => writeSetup({ ...setup, voice })}
          />
        </Row>
      )}
      {setup.model === undefined || voice === undefined ? null : (
        <Disclosure
          title="How it sounds"
          summary={customSound ? 'Custom' : 'Default'}
          testID="voice-agent-sound"
        >
          <SoundControls
            engine={VOICE_AGENT_ENGINES[provider]}
            stored={setup.sound}
            voice={voice}
            tones={preferences.voiceTones}
            catalog={entry}
            disabled={false}
            testID="voice-agent"
            onChange={(sound) => writeSetup({ ...setup, sound })}
          />
        </Disclosure>
      )}
    </>
  );
}

/** The Local voice agent (spec/07 § The voice agent): what hears, what thinks and what speaks. */
function LocalAgentRows({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const colors = useTheme();
  const agent = preferences.voiceAgent;
  const local = agent.setups.local;
  const write = (next: LocalSetup): void =>
    void patchShared('Voice agent', {
      voiceAgent: { ...agent, setups: { ...agent.setups, local: next } },
    });
  const list = Object.values(hosts)
    .map((h) => h.host?.ttsVoices?.[local.tts.backend])
    .find((l) => l !== undefined);
  const voices =
    list !== undefined && 'voices' in list
      ? ttsVoiceChoices(list.voices.map((v) => ({ id: v.id, label: v.name })))
      : undefined;
  const voice = local.tts.voice ?? (voices && defaultTtsVoice(voices)?.id);
  const keys = useAccountKeys();
  const shared = useSettingsStore((s) => s.data?.shared ?? null);
  const { groups, notes } = localModelGroups(
    Object.values(hosts).flatMap((h) =>
      h.host
        ? [{ hostName: h.host.hostName, online: h.online, voiceCatalog: h.host.voiceCatalog }]
        : [],
    ),
    keys ?? {},
    local.model,
    shared !== null && modelAccountConnected(shared.secrets, SUBSCRIPTION_MODEL),
  );
  return (
    <>
      <ProviderRow preferences={preferences} />
      <Row title={CALL_ROW.speechToText} testID="voice-local-stt-row" stack>
        <Chips
          options={SpeechToTextEngine.options}
          selected={local.stt.engine}
          labelOf={speechToTextLabel}
          testIDPrefix="voice-local-stt"
          labelPrefix={CALL_ROW.speechToText}
          onSelect={(engine) => write({ ...local, stt: { engine } })}
        />
      </Row>
      <Row
        title={CALL_ROW.thinkingModel}
        testID="voice-local-model-row"
        subtitle={
          notes.length === 0 ? undefined : (
            <>
              {notes.map((note) => (
                <Text
                  key={note}
                  testID="voice-local-model-status"
                  style={{ ...typography.meta, color: colors.red }}
                >
                  {note}
                </Text>
              ))}
            </>
          )
        }
        stack
      >
        <ThinkingModelPicker
          groups={groups}
          chosen={local.model}
          disabled={false}
          onSelect={(m) => write({ ...local, model: { provider: m.provider, id: m.id } })}
        />
      </Row>
      <Row title={CALL_ROW.textToSpeech} testID="voice-local-tts-row" stack>
        <Chips
          options={TtsBackendId.options}
          selected={local.tts.backend}
          labelOf={ttsBackendLabel}
          testIDPrefix="voice-local-tts"
          labelPrefix={CALL_ROW.textToSpeech}
          onSelect={(backend) => write({ ...local, tts: { backend } })}
        />
      </Row>
      {local.tts.backend === 'elevenlabs' ? (
        <ElevenLabsModelRow preferences={preferences} use="call" />
      ) : null}
      <Row title={CALL_ROW.voice} testID="voice-local-voice-row" stack>
        <CatalogPicker
          items={voices}
          value={voice}
          placeholder="Engine default"
          disabled={voices === undefined}
          testID="voice-local-voice"
          onSelect={(voice) => write({ ...local, tts: { ...local.tts, voice } })}
        />
      </Row>
    </>
  );
}

/** The voice agent's instructions, how it relays a push, and what guests are told. */
export function InstructionsRows(): React.ReactElement {
  return (
    <>
      <PromptLink id="voice.instructions" title="Voice instructions" />
      <PromptLink id="voice.relay.handoff-answer" title="Hand-off answer" />
      <PromptLink id="voice.relay.chat-reply" title="Reply from another chat" />
      <PromptLink id="voice.relay.unprompted" title="Unprompted message" />
      <PromptLink id="voice.relay.failure" title="Failure" />
      <PromptLink id="voice.guest" title="Guests" />
    </>
  );
}

/** Agents calling you (spec/07 § Agent-initiated voice). */
/**
 * Whether this phone may ring full screen (spec/15 § Ringing full screen),
 * read again each time Patch comes back to the front: it is changed on
 * Android's settings page.
 */
function useCanRingFullScreen(): boolean | null {
  const [can, setCan] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    let live = true;
    const read = (): void => {
      canRingFullScreen().then(
        (v) => live && setCan(v),
        (e: unknown) => console.error('full-screen ringing:', (e as Error).message),
      );
    };
    read();
    const sub = AppState.addEventListener('change', (st) => st === 'active' && read());
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return can;
}

/**
 * Agents calling you (spec/07 § Agent-initiated voice). Turning it on from the
 * phone first asks to ring full screen, and stays off if that is refused; on
 * with the leave missing, the row says so with Allow (spec/15 § Ringing full
 * screen).
 */
export function AgentsCallingRows({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  const colors = useTheme();
  const canRing = useCanRingFullScreen();
  const on = preferences.agentsCanCall;
  const turn = async (next: boolean): Promise<void> => {
    if (next && !(await ensurePermission('fullScreen'))) return;
    await patchShared('Agents can call you', { agentsCanCall: next });
  };
  return (
    <Disclosure
      title="Agents calling you"
      summary={on ? 'On' : 'Off'}
      testID="settings-agents-calling"
    >
      {on && canRing === false ? (
        <Row
          title="Agents can call you"
          subtitle={
            <Text style={{ ...typography.meta, color: colors.red }}>
              Can’t ring this phone full screen
            </Text>
          }
          subtitleTestID="agents-can-call-full-screen"
          right={
            <SettingsButton
              label="Allow"
              testID="agents-can-call-allow"
              onPress={() => void ensurePermission('fullScreen')}
            />
          }
        />
      ) : (
        <ToggleRow
          label="Agents can call you"
          testID="agents-can-call"
          value={on}
          onChange={(next) => void turn(next)}
        />
      )}
      {on ? (
        <ToggleRow
          label="Answer automatically in hands-free"
          testID="agent-call-auto-answer"
          value={preferences.agentCallAutoAnswer}
          onChange={(v) => void patchShared('Answer automatically', { agentCallAutoAnswer: v })}
        />
      ) : null}
    </Disclosure>
  );
}

type QuietOption = `${(typeof PAUSE_WHEN_QUIET_CHOICES)[number]}`;
const QUIET_OPTIONS = PAUSE_WHEN_QUIET_CHOICES.map(String) as QuietOption[];

/** How a call is answered, the voice agent when it is that, and pausing a quiet call (spec/07 § Pause). */
export function CallSection(): React.ReactElement {
  return (
    <SettingsSection title="Call" testID="settings-calls">
      <WithSettings testID="calls">
        {(data) => (
          <>
            <Row title="Call with" testID="call-mode-row" stack>
              <Chips
                options={['direct', 'proxy'] as const}
                selected={data.preferences.callMode}
                labelOf={(m) => (m === 'proxy' ? 'Voice agent' : 'Chat’s agent')}
                testIDPrefix="call-mode"
                labelPrefix="Call with"
                onSelect={(callMode) => void patchShared('Call mode', { callMode })}
              />
            </Row>
            {data.preferences.callMode === 'proxy' ? (
              <>
                <VoiceAgentRows preferences={data.preferences} />
                <Row
                  title="Messages the voice starts with"
                  testID="voice-start-messages-row"
                  right={
                    <CountField
                      value={data.preferences.voiceStartMessages}
                      testID="voice-start-messages"
                      label="Messages the voice starts with"
                      onCommit={(next) =>
                        void patchShared('Voice start messages', { voiceStartMessages: next })
                      }
                    />
                  }
                />
              </>
            ) : (
              <>
                <DirectCallRows devices={data.devices} preferences={data.preferences} />
                <PromptLink id="voice.direct-call-reply" title="How the agent answers on a call" />
              </>
            )}
            <Row title="Pause when quiet for" testID="pause-when-quiet-row" stack>
              <Chips
                options={QUIET_OPTIONS}
                selected={String(data.preferences.pauseWhenQuietMinutes) as QuietOption}
                labelOf={(o) => (o === '0' ? 'Off' : `${o} min`)}
                testIDPrefix="pause-when-quiet"
                labelPrefix="Pause when quiet for"
                onSelect={(o) =>
                  void patchShared('Pause when quiet', {
                    pauseWhenQuietMinutes: Number(o) as (typeof PAUSE_WHEN_QUIET_CHOICES)[number],
                  })
                }
              />
            </Row>
            <Row title={CALL_SOUND_VOLUME_SLIDER.label} testID="call-sound-volume-row" stack>
              <SoundSlider
                control={CALL_SOUND_VOLUME_SLIDER}
                value={data.preferences.callSoundVolume}
                disabled={false}
                testID="call-sound-volume"
                onCommit={(n) =>
                  void patchShared('Call sound volume', { callSoundVolume: n }).then((saved) => {
                    if (saved) void playCallSound('connected');
                  })
                }
              />
            </Row>
          </>
        )}
      </WithSettings>
    </SettingsSection>
  );
}

/** A whole-number field: commits a positive whole number when it loses focus. */
function CountField({
  value,
  testID,
  label,
  onCommit,
}: {
  value: number;
  testID: string;
  label: string;
  onCommit: (next: number) => void;
}): React.ReactElement {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  return (
    <Field
      testID={testID}
      accessibilityLabel={label}
      value={draft}
      onChangeText={setDraft}
      keyboardType="number-pad"
      style={{ width: 88, textAlign: 'center' }}
      onBlur={() => {
        const next = Number(draft.trim());
        if (next === value) return;
        if (
          !Number.isInteger(next) ||
          next < VOICE_START_MESSAGES_MIN ||
          next > VOICE_START_MESSAGES_MAX
        ) {
          useUiStore.getState().pushError(errorCopy.title('invalidValue'), {
            detail: `${label}: ${VOICE_START_MESSAGES_MIN}–${VOICE_START_MESSAGES_MAX}`,
          });
          setDraft(String(value));
          return;
        }
        onCommit(next);
      }}
    />
  );
}

/** A dollar amount field: commits a positive number when it loses focus. */
function UsdField({
  value,
  testID,
  label,
  onCommit,
}: {
  value: number;
  testID: string;
  label: string;
  onCommit: (next: number) => void;
}): React.ReactElement {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  return (
    <Field
      testID={testID}
      accessibilityLabel={label}
      value={draft}
      onChangeText={setDraft}
      keyboardType="decimal-pad"
      style={{ width: 88, textAlign: 'center' }}
      onBlur={() => {
        const next = Number(draft.trim());
        if (next === value) return;
        if (!Number.isFinite(next) || next <= 0) {
          useUiStore.getState().pushError(errorCopy.title('invalidValue'), {
            detail: `${label} must be more than $0`,
          });
          setDraft(String(value));
          return;
        }
        onCommit(next);
      }}
    />
  );
}

/**
 * A number field for a value with no preset choices: any number from `min` up
 * to `max` when it has one, committed when it loses focus.
 */
export function NumberField({
  value,
  testID,
  label,
  min,
  max,
  integer = false,
  signed = false,
  unit,
  onCommit,
}: {
  value: number;
  testID: string;
  label: string;
  min?: number;
  max?: number;
  integer?: boolean;
  signed?: boolean;
  unit?: string;
  onCommit: (next: number) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  const field = (
    <Field
      testID={testID}
      accessibilityLabel={label}
      value={draft}
      onChangeText={setDraft}
      keyboardType={signed ? 'numbers-and-punctuation' : integer ? 'number-pad' : 'decimal-pad'}
      style={{ width: 88, textAlign: 'center' }}
      onBlur={() => {
        const next = Number(draft.trim());
        if (draft.trim() !== '' && next === value) return;
        const wrong =
          draft.trim() === '' ||
          !Number.isFinite(next) ||
          (integer && !Number.isInteger(next)) ||
          (min !== undefined && next < min) ||
          (max !== undefined && next > max);
        if (wrong) {
          useUiStore.getState().pushError(errorCopy.title('invalidValue'), {
            detail: `${label}: ${integer ? 'a whole number' : 'a number'}${
              min !== undefined ? ` from ${min}` : ''
            }${max !== undefined ? ` up to ${max}` : ''}`,
          });
          setDraft(String(value));
          return;
        }
        onCommit(next);
      }}
    />
  );
  if (unit === undefined) return field;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      {field}
      <Text style={{ ...typography.meta, color: colors.ink3 }}>{unit}</Text>
    </View>
  );
}

/** What counts as speech, shared by direct calls, hands-free and dictation (spec/07 § Direct calls). */
export function SpeechDetectionSection(): React.ReactElement {
  return (
    <SettingsSection testID="settings-speech-detection">
      <WithSettings testID="speech-detection">
        {(data) => <FineTuning preferences={data.preferences} />}
      </WithSettings>
    </SettingsSection>
  );
}

/** How sharp a video call's frames are (spec/07 § Video on a call). */
export function VideoSection(): React.ReactElement {
  return (
    <SettingsSection title="Video" testID="settings-video">
      <WithSettings testID="video">
        {(data) => (
          <Row title="Video sharpness" testID="video-sharpness-row" stack>
            <Chips
              options={VideoSharpness.options}
              selected={data.preferences.videoSharpness}
              labelOf={(o) => VIDEO_SHARPNESS[o].label}
              testIDPrefix="video-sharpness"
              labelPrefix="Video sharpness"
              onSelect={(o) => void patchShared('Video sharpness', { videoSharpness: o })}
            />
          </Row>
        )}
      </WithSettings>
    </SettingsSection>
  );
}

/** What any call may cost before it warns or ends (spec/07 § Spend guards). */
export function CostSection(): React.ReactElement {
  return (
    <SettingsSection title="Cost" testID="settings-cost">
      <WithSettings testID="cost">
        {(data) => <CostRows preferences={data.preferences} />}
      </WithSettings>
    </SettingsSection>
  );
}

function CostRows({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  return (
    <>
      <Row
        title="Warn when a call costs"
        testID="call-cost-warn-row"
        right={
          <UsdField
            value={preferences.callCostWarnUsd}
            testID="call-cost-warn"
            label="Warn when a call costs"
            onCommit={(next) => void patchShared('Call cost warning', { callCostWarnUsd: next })}
          />
        }
      />
      <ToggleRow
        label="End a call at a cost"
        value={preferences.callCostAutoStop}
        testID="call-cost-stop"
        onChange={(on) => void patchShared('Call cost limit', { callCostAutoStop: on })}
      />
      {preferences.callCostAutoStop ? (
        <Row
          title="End the call at"
          testID="call-cost-stop-usd-row"
          right={
            <UsdField
              value={preferences.callCostAutoStopUsd}
              testID="call-cost-stop-usd"
              label="End the call at"
              onCommit={(next) =>
                void patchShared('Call cost limit', { callCostAutoStopUsd: next })
              }
            />
          }
        />
      ) : null}
    </>
  );
}

/**
 * An ElevenLabs speech model (spec/07 § Speech engines for everything outside a call). Two
 * account settings: `call`, a Local call's voice, offers only the models the live speech
 * stream accepted; `speech`, alerts and read-aloud, offers every model ElevenLabs lists.
 * Until one is chosen it is Automatic: the lowest-latency model in a call, the full one
 * outside.
 */
export function ElevenLabsModelRow({
  preferences,
  use,
}: {
  preferences: AccountPreferences;
  use: 'call' | 'speech';
}): React.ReactElement {
  const setting = use === 'call' ? 'elevenLabsModel' : 'elevenLabsSpeechModel';
  const catalog = useVoiceCatalog('elevenlabs');
  const models = catalog.state === 'ready' ? elevenLabsModelChoices(catalog.entry, use) : [];
  const current = preferences[setting];
  return (
    <Row
      title="Model"
      testID={use === 'call' ? 'elevenlabs-model-row' : 'elevenlabs-speech-model-row'}
      subtitle={catalog.state === 'failed' ? catalog.message : undefined}
      right={
        <OptionPicker
          testID={use === 'call' ? 'elevenlabs-model' : 'elevenlabs-speech-model'}
          selectedId={current ?? ''}
          selectedLabel={
            current === undefined
              ? 'Automatic'
              : (models.find((m) => m.id === current)?.label ?? current)
          }
          options={models.map((m) => ({ id: m.id, label: m.label }))}
          disabled={models.length === 0}
          onSelect={(id) => void patchShared('Model', { [setting]: id })}
          emptyText="No models"
        />
      }
    />
  );
}
