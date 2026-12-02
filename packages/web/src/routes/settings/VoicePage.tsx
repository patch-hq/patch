// Settings → Voice calls (spec/14 § Voice): how a call is answered and what that
// takes, then the things most people never change, each a row that opens: the
// voice devices, who is speaking, agents calling you, the instructions, spoken
// alerts and usage. Dictation and Meetings have their own pages.

import type { JSX, ReactNode } from 'react';
import { useState } from 'react';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { Toggle } from '../../components/Toggle.js';
import { PositiveNumberInput } from './PositiveNumberInput.js';
import { patchShared } from './sharedWrite.js';
import { GuestPromptRow, SpeakersRows } from './SpeakersRows.js';
import { VoiceDevicesRows, useVoiceDevices } from './VoiceDevicesRows.js';
import {
  CatalogLine,
  VoiceAgentRows,
  VoiceInstructionsRow,
  VoiceRelayRows,
  useVoiceCatalog,
} from './VoiceAgentGroup.js';
import { DirectCallRows } from './DirectCallsGroup.js';
import { Disclosure, Group, Pills, Row, SettingsPage } from './ui.js';
import {
  PAUSE_WHEN_QUIET_CHOICES,
  DEFAULT_VOICE_GUEST_PROMPT,
  DEFAULT_VOICE_INSTRUCTIONS,
  DEFAULT_VOICE_RELAY_CHAT_REPLY,
  DEFAULT_VOICE_RELAY_FAILURE,
  DEFAULT_VOICE_RELAY_HANDOFF_ANSWER,
  DEFAULT_VOICE_RELAY_UNPROMPTED,
  TTS_BACKEND_LABEL,
  TTS_VOICE_SETTING,
  TtsBackendId,
  type TtsVoiceList,
} from '@patch/wire';
import { VIDEO_SHARPNESS, VideoSharpness, ttsVoiceChoices } from '@patch/wire/audio';

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-GB');
const calls = (n: number): string => `${n} ${n === 1 ? 'call' : 'calls'}`;

/** The sections that open into a card of their own. */
type Section = 'devices' | 'speakers';

export function VoicePage(): JSX.Element {
  const [open, setOpen] = useState<Set<Section>>(new Set());
  const toggle = (s: Section): void =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(s)) next.add(s);
      return next;
    });
  return (
    <SettingsPage title="Voice calls" testid="settings-voice">
      <CallGroup />
      <VideoGroup />
      <CostGroup />
      {open.has('devices') ? (
        <Group
          label="Voice devices"
          testid="settings-voice-devices"
          onClose={() => toggle('devices')}
        >
          <VoiceDevicesRows />
        </Group>
      ) : null}
      {open.has('speakers') ? (
        <Group
          label="Who is speaking"
          testid="settings-voice-profiles"
          onClose={() => toggle('speakers')}
        >
          <SpeakersRows />
        </Group>
      ) : null}
      <MoreGroup open={open} onOpen={toggle} />
    </SettingsPage>
  );
}

/** How a call is answered, and the voice agent that answers it when it is the voice agent. */
function CallGroup(): JSX.Element {
  const callMode = usePreferencesStore((s) => s.preferences.callMode);
  const minutes = usePreferencesStore((s) => s.preferences.pauseWhenQuietMinutes);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Group label="Call" testid="settings-calls">
      <Row title="Call with" testid="call-mode-row" className="stack set-row-choices">
        <Pills
          label="Call with"
          options={['direct', 'proxy'] as const}
          labels={{ direct: 'Chat’s agent', proxy: 'Voice agent' }}
          value={callMode}
          disabled={!loaded}
          testid="call-mode"
          onChange={(next) => void patchShared('call mode', { callMode: next })}
        />
      </Row>
      {callMode === 'proxy' ? (
        <>
          <VoiceAgentRows />
          <StartMessagesRow />
        </>
      ) : (
        <DirectCallRows />
      )}
      <Row title="Pause when quiet for" testid="pause-when-quiet-row">
        <Pills
          label="Pause when quiet for"
          options={QUIET_OPTIONS}
          labels={QUIET_LABELS}
          value={String(minutes) as QuietOption}
          disabled={!loaded}
          testid="pause-when-quiet"
          onChange={(next) =>
            void patchShared('pause when quiet', {
              pauseWhenQuietMinutes: Number(next) as (typeof PAUSE_WHEN_QUIET_CHOICES)[number],
            })
          }
        />
      </Row>
    </Group>
  );
}

/** How many of the chat's last messages the voice agent starts a call knowing (spec/07 § Keeping voice and text as one conversation). */
function StartMessagesRow(): JSX.Element {
  const value = usePreferencesStore((s) => s.preferences.voiceStartMessages);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Row title="Messages the voice starts with" testid="voice-start-messages-row">
      <PositiveNumberInput
        value={value}
        integer
        ariaLabel="Messages the voice starts with"
        testid="voice-start-messages"
        disabled={!loaded}
        onCommit={(next) => void patchShared('voice start messages', { voiceStartMessages: next })}
      />
    </Row>
  );
}

/** How sharp a video call's frames are (spec/07 § Video on a call). */
function VideoGroup(): JSX.Element {
  const sharpness = usePreferencesStore((s) => s.preferences.videoSharpness);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Group label="Video" testid="settings-video">
      <Row title="Video sharpness" testid="video-sharpness-row" className="stack set-row-choices">
        <Pills
          label="Video sharpness"
          options={VideoSharpness.options}
          labels={
            Object.fromEntries(
              VideoSharpness.options.map((o) => [o, VIDEO_SHARPNESS[o].label]),
            ) as Record<VideoSharpness, string>
          }
          value={sharpness}
          disabled={!loaded}
          testid="video-sharpness"
          onChange={(next) => void patchShared('video sharpness', { videoSharpness: next })}
        />
      </Row>
    </Group>
  );
}

/** What any call may cost before it warns or ends (spec/07 § Spend guards). */
function CostGroup(): JSX.Element {
  const prefs = usePreferencesStore((s) => s.preferences);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Group label="Cost" testid="settings-cost">
      <Row title="Warn when a call costs" testid="call-cost-warn-row">
        <PositiveNumberInput
          value={prefs.callCostWarnUsd}
          ariaLabel="Warn when a call costs (US dollars)"
          testid="call-cost-warn"
          disabled={!loaded}
          onCommit={(next) => void patchShared('call cost warning', { callCostWarnUsd: next })}
        />
        <span className="set-unit">USD</span>
      </Row>
      <Row title="End a call at a cost" testid="call-cost-stop-row">
        <Toggle
          checked={prefs.callCostAutoStop}
          disabled={!loaded}
          testid="call-cost-stop"
          onChange={(on) => void patchShared('call cost limit', { callCostAutoStop: on })}
        />
      </Row>
      {prefs.callCostAutoStop ? (
        <Row title="End the call at" testid="call-cost-stop-usd-row">
          <PositiveNumberInput
            value={prefs.callCostAutoStopUsd}
            ariaLabel="End the call at (US dollars)"
            testid="call-cost-stop-usd"
            disabled={!loaded}
            onCommit={(next) => void patchShared('call cost limit', { callCostAutoStopUsd: next })}
          />
          <span className="set-unit">USD</span>
        </Row>
      ) : null}
    </Group>
  );
}

type QuietOption = `${(typeof PAUSE_WHEN_QUIET_CHOICES)[number]}`;
const QUIET_OPTIONS = PAUSE_WHEN_QUIET_CHOICES.map(String) as QuietOption[];
const QUIET_LABELS = Object.fromEntries(
  QUIET_OPTIONS.map((o) => [o, o === '0' ? 'Off' : `${o} min`]),
) as Record<QuietOption, string>;

/**
 * Everything else, folded away: the voice devices and who is speaking open into
 * a card of their own; the rest open in place.
 */
function MoreGroup({
  open,
  onOpen,
}: {
  open: Set<Section>;
  onOpen: (s: Section) => void;
}): JSX.Element {
  const prefs = usePreferencesStore((s) => s.preferences);
  const { devices } = useVoiceDevices();
  const people = prefs.voiceProfiles.length;
  const hosts = usePresenceStore((s) => s.hosts);
  const usages = Object.values(hosts).flatMap((h) =>
    h.host?.voiceUsage ? [h.host.voiceUsage] : [],
  );
  const monthCalls = usages.reduce((n, u) => n + u.monthCalls, 0);
  return (
    <Group label="More" testid="settings-voice-more">
      {open.has('devices') ? null : (
        <MoreRow
          title="Voice devices"
          summary={devices === null ? '' : String(devices.length)}
          testid="voice-more-devices"
          onOpen={() => onOpen('devices')}
        />
      )}
      {open.has('speakers') ? null : (
        <MoreRow
          title="Who is speaking"
          summary={`${people} ${people === 1 ? 'person' : 'people'}`}
          testid="voice-more-speakers"
          onOpen={() => onOpen('speakers')}
        />
      )}
      <AgentsCallingRows />
      <Disclosure
        title="Instructions"
        summary={instructionsSummary(prefs)}
        testid="voice-instructions-section"
      >
        <VoiceInstructionsRow />
        <VoiceRelayRows />
        <GuestPromptRow />
      </Disclosure>
      <SpokenSpeechRows />
      {usages.length > 0 ? (
        <Disclosure title="Usage" summary={`${calls(monthCalls)} this month`} testid="voice-usage">
          <UsageRows usages={usages} />
        </Disclosure>
      ) : null}
    </Group>
  );
}

/** A row that opens a section into its own card. */
function MoreRow({
  title,
  summary,
  testid,
  onOpen,
}: {
  title: string;
  summary: ReactNode;
  testid: string;
  onOpen: () => void;
}): JSX.Element {
  return (
    <div className="set-row vs-more" data-testid={testid}>
      <button
        type="button"
        className="set-row-text set-row-open"
        data-testid={`${testid}-open`}
        onClick={onOpen}
      >
        <span className="set-row-title">{title}</span>
      </button>
      <div className="set-row-ctrl">
        <span className="set-sub">{summary}</span>
        <svg
          className="vs-chev"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
      </div>
    </div>
  );
}

/** Instructions: Default until the user has written any of them. */
function instructionsSummary(
  prefs: ReturnType<typeof usePreferencesStore.getState>['preferences'],
): string {
  const custom =
    prefs.voiceInstructions !== DEFAULT_VOICE_INSTRUCTIONS ||
    prefs.voiceRelayHandoffAnswer !== DEFAULT_VOICE_RELAY_HANDOFF_ANSWER ||
    prefs.voiceRelayChatReply !== DEFAULT_VOICE_RELAY_CHAT_REPLY ||
    prefs.voiceRelayUnprompted !== DEFAULT_VOICE_RELAY_UNPROMPTED ||
    prefs.voiceRelayFailure !== DEFAULT_VOICE_RELAY_FAILURE ||
    prefs.voiceGuestPrompt !== DEFAULT_VOICE_GUEST_PROMPT;
  return custom ? 'Custom' : 'Default';
}

/** Agents calling you (spec/07 § Agent-initiated voice). */
function AgentsCallingRows(): JSX.Element {
  const canCall = usePreferencesStore((s) => s.preferences.agentsCanCall);
  const autoAnswer = usePreferencesStore((s) => s.preferences.agentCallAutoAnswer);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Disclosure
      title="Agents calling you"
      summary={canCall ? 'On' : 'Off'}
      testid="settings-agents-calling"
    >
      <Row title="Agents can call you" testid="agents-can-call-row">
        <Toggle
          checked={canCall}
          disabled={!loaded}
          testid="agents-can-call"
          onChange={(on) => void patchShared('agents can call you', { agentsCanCall: on })}
        />
      </Row>
      {canCall ? (
        <Row title="Answer automatically in hands-free" testid="agent-call-auto-answer-row">
          <Toggle
            checked={autoAnswer}
            disabled={!loaded}
            testid="agent-call-auto-answer"
            onChange={(on) => void patchShared('answer automatically', { agentCallAutoAnswer: on })}
          />
        </Row>
      ) : null}
    </Disclosure>
  );
}

/** The voices an engine offers, as the first online host that read them reports (`host.host.ttsVoices`). */
function useTtsVoices(engine: TtsBackendId): TtsVoiceList | undefined {
  const hosts = usePresenceStore((s) => s.hosts);
  return Object.values(hosts)
    .map((h) => h.host?.ttsVoices?.[engine])
    .find((list) => list !== undefined);
}

/** The voice for the chosen speech engine, from that engine's own list. */
function TtsVoiceRow({ engine }: { engine: TtsBackendId }): JSX.Element {
  const setting = TTS_VOICE_SETTING[engine];
  const current = usePreferencesStore((s) => s.preferences[setting]);
  const loaded = usePreferencesStore((s) => s.loaded);
  const list = useTtsVoices(engine);
  const voices = list !== undefined && 'voices' in list ? list.voices : undefined;
  const label = TTS_BACKEND_LABEL[engine];
  // Until one is chosen the engine speaks in its default: the first voice its provider lists.
  const choices = ttsVoiceChoices((voices ?? []).map((v) => ({ id: v.id, label: v.name })));
  const shown = current ?? choices[0]?.id;
  return (
    <Row
      title="Voice"
      sub={
        list === undefined
          ? engine === 'kokoro'
            ? 'No host is online to list voices'
            : `Add ${label} key in Settings → Connected services to list voices`
          : 'error' in list
            ? `Could not list ${label} voices: ${list.error}`
            : undefined
      }
      testid="tts-voice-row"
    >
      <select
        aria-label="Voice"
        data-testid="tts-voice"
        value={shown ?? ''}
        disabled={!loaded || voices === undefined}
        onChange={(e) => void patchShared('voice', { [setting]: e.target.value })}
      >
        {shown === undefined ? <option value="">—</option> : null}
        {choices.map((v) => (
          <option key={v.id} value={v.id}>
            {v.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * The speech engine and voice for everything Patch says outside a voice-agent
 * call (spec/07 § Speaking with no session open): spoken alerts, read-aloud,
 * house speakers, and what a voice device answers with when calls are with the
 * chat's agent.
 */
function SpokenSpeechRows(): JSX.Element {
  const ttsBackend = usePreferencesStore((s) => s.preferences.ttsBackend) ?? 'kokoro';
  const elevenLabsModel = usePreferencesStore((s) => s.preferences.elevenLabsModel);
  const loaded = usePreferencesStore((s) => s.loaded);
  const catalog = useVoiceCatalog('elevenlabs');
  const models = catalog.state === 'ready' ? (catalog.entry.speechModels ?? []) : [];
  const hosts = usePresenceStore((s) => s.hosts);
  const slowKokoro = Object.values(hosts).flatMap((h) =>
    h.host && (h.host.kokoroFirstChunkMs ?? 0) > 5000 ? [h.host] : [],
  );
  return (
    <Disclosure
      title="Spoken alerts"
      summary={TTS_BACKEND_LABEL[ttsBackend]}
      testid="settings-spoken-speech"
    >
      <Row title="Text to speech" testid="voice-local-tts" className="stack set-row-choices">
        <Pills
          label="Text to speech"
          value={ttsBackend}
          options={TtsBackendId.options}
          labels={TTS_BACKEND_LABEL}
          testid="tts-backend"
          onChange={(v) => void patchShared('speech engine', { ttsBackend: v })}
        />
      </Row>
      {ttsBackend === 'kokoro' && slowKokoro.length > 0 ? (
        <Row
          title="Kokoro is slow"
          sub={`${slowKokoro.map((h) => h.hostName).join(', ')}: first audio takes ${Math.round(Math.max(...slowKokoro.map((h) => h.kokoroFirstChunkMs ?? 0)) / 1000)}s on CPU. Local calls will lag; use another engine.`}
        />
      ) : null}
      <TtsVoiceRow engine={ttsBackend} />
      {ttsBackend === 'elevenlabs' ? (
        <Row
          title="Model"
          sub={
            catalog.state === 'ready' ? undefined : (
              <CatalogLine
                view={catalog}
                provider="elevenlabs"
                count={models.length}
                noun="model"
                testid="elevenlabs-model-list"
              />
            )
          }
        >
          <select
            aria-label="Model"
            data-testid="elevenlabs-model"
            value={elevenLabsModel ?? ''}
            disabled={!loaded || models.length === 0}
            onChange={(e) => void patchShared('model', { elevenLabsModel: e.target.value })}
          >
            {elevenLabsModel === undefined ? <option value="">Automatic</option> : null}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </Row>
      ) : null}
    </Disclosure>
  );
}

type Usage = NonNullable<
  ReturnType<typeof usePresenceStore.getState>['hosts'][string]['host']
>['voiceUsage'];

/**
 * What voice has used across every host, in the providers' own units: tokens
 * for Gemini and OpenAI, credits for ElevenLabs, and the ElevenLabs plan's
 * credits used this period.
 */
function UsageRows({ usages }: { usages: NonNullable<Usage>[] }): JSX.Element {
  const sum = (f: (u: NonNullable<Usage>) => number | undefined): number =>
    usages.reduce((n, u) => n + (f(u) ?? 0), 0);
  const plan = usages.find((u) => u.elevenLabsPlan !== undefined)?.elevenLabsPlan;
  const line = (callsN: number, tokens: number, credits: number, subscription: number): string =>
    [
      calls(callsN),
      `${fmtInt(tokens)} tokens`,
      `${fmtInt(credits)} ElevenLabs credits`,
      ...(subscription > 0 ? [`${fmtInt(subscription)} Claude subscription tokens`] : []),
    ].join(' · ');
  return (
    <>
      <Row title="This month" testid="voice-usage-month">
        <span className="set-sub">
          {line(
            sum((u) => u.monthCalls),
            sum((u) => u.monthTokens),
            sum((u) => u.monthCredits),
            sum((u) => u.monthSubscriptionTokens),
          )}
        </span>
      </Row>
      <Row title="In all" testid="voice-usage-all">
        <span className="set-sub">
          {line(
            sum((u) => u.allCalls),
            sum((u) => u.allTokens),
            sum((u) => u.allCredits),
            sum((u) => u.allSubscriptionTokens),
          )}
        </span>
      </Row>
      {plan ? (
        <Row title="ElevenLabs plan" testid="voice-usage-plan">
          <span className="set-sub">{`${fmtInt(plan.used)} of ${fmtInt(plan.limit)} credits used`}</span>
        </Row>
      ) : null}
    </>
  );
}
