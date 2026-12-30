// Settings → Voice calls on the phone, at parity with web (spec/15 § Settings
// tab, spec/14 § Voice): how a call is answered, the voice agent revealed one
// choice at a time with its sound drawn from the engine description
// (voiceEngines.ts) by one generic renderer, Agents calling you, and the
// instructions.

import {
  usePresenceStore,
  type AccountPreferences,
  accountKeys,
  useAccountKeys,
  usePreferencesStore,
  useRefreshWhenStale,
  useVoiceCatalog,
} from '@patch/client';
import React from 'react';
import { SetupLine } from './SetupLine';
import { Text } from 'react-native';
import {
  CATALOG_PROVIDER_LABEL,
  VOICE_AGENT_ENGINES,
  VOICE_AGENT_PROVIDER_LABEL,
  VoiceAgentProvider,
  soundValues,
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
  type SoundValue,
  type SoundValues,
  type VoiceCatalogEntry,
  type VoiceCatalogView,
  type VoiceEngine,
} from '@patch/wire/audio';
import {
  modelAccountConnected,
  providerAttentionLines,
  TtsBackendId,
  ttsBackendLabel,
  errorCopy,
} from '@patch/wire';
import { typography, useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { OptionPicker } from '../OptionPicker';
import { ThinkingModelPicker } from './ThinkingModelPicker';
import { SoundSlider } from './rows/SoundSlider';
import { sendToHost } from './hostSend';
import { saveSettings } from '@patch/client';
import {
  Chips,
  Disclosure,
  Field,
  PickerLine,
  SettingsButton,
  ToggleRow,
  WithSettings,
} from './ui';
import { Row } from '../ui/Row';
import { deepinfraModelLabel, plural } from '@patch/wire';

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
      'update',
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
          void saveSettings('Tone', { voiceTones: next });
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
        onSelect={(p) =>
          void saveSettings('Voice agent', { voiceAgent: { ...agent, provider: p } })
        }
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
    void saveSettings('Voice agent', {
      voiceAgent: { ...agent, setups: { ...agent.setups, [provider]: next } },
    });
  const keys = useAccountKeys();
  const keyStatus = keys === null ? null : backendSetupLine(provider, keys);
  const shared = usePreferencesStore((s) => s.shared);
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
    void saveSettings('Voice agent', {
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
  const shared = usePreferencesStore((s) => s.shared);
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
          onSelect={(id) => void saveSettings('Model', { [setting]: id })}
          emptyText="No models"
        />
      }
    />
  );
}

/**
 * The DeepInfra model speech outside a call (alerts, read-aloud) is made with: any text to
 * speech model DeepInfra lists, each with the price DeepInfra lists for it.
 */
export function DeepInfraModelRow({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  const catalog = useVoiceCatalog('deepinfra');
  useRefreshWhenStale('deepinfra', true, refreshVoiceCatalog);
  const entry = catalog.state === 'ready' ? catalog.entry : undefined;
  const models = entry?.speechModels ?? [];
  const current = preferences.deepinfraModel;
  return (
    <Row
      title="Model"
      testID="deepinfra-speech-model-row"
      subtitle={entry ? undefined : catalogText(catalog, 'deepinfra', 0, 'model')}
      right={
        <OptionPicker
          testID="deepinfra-speech-model"
          selectedId={current ?? ''}
          selectedLabel={
            current === undefined
              ? 'Choose'
              : models.some((m) => m.id === current)
                ? deepinfraModelLabel(entry, current)
                : `${current} (no longer offered)`
          }
          options={models.map((m) => ({ id: m.id, label: deepinfraModelLabel(entry, m.id) }))}
          disabled={models.length === 0}
          onSelect={(id) => void saveSettings('Model', { deepinfraModel: id })}
          emptyText="No models"
        />
      }
    />
  );
}

export function VoiceAgent(): React.ReactElement {
  return (
    <WithSettings testID="voice-agent">
      {(data) => <VoiceAgentRows preferences={data.preferences} />}
    </WithSettings>
  );
}
