import type { Logger } from 'pino';
import {
  DIRECT_PROVIDER_SURFACES,
  CatalogProvider,
  LocalModelProvider,
  SUBSCRIPTION_PROVIDER,
  SpeechToTextEngine,
  VOICE_AGENT_ENGINES,
  hostedAgent,
  localAgent,
  localModelOf,
  modeRequiresAddress,
  setupVoice,
  soundConfig,
  type KeyedLocalProvider,
  type VideoSharpness,
} from '@patch/wire/audio';
import { requireKnown, requireKnownTtsBackend } from '@patch/wire';
import { VoiceComponentMissingError } from '../voiceComponent.js';
import { chatModel } from './cascade-model.js';
import { claudeSubscriptionModel, type ClaudeSubscriptionModelOptions } from './cascade-claude.js';
import { openCascadeCall, optionalTurnDetector } from './cascade.js';
import { isManagerCall } from './chatLookup.js';
import type { Refusal } from './closeCodes.js';
import { DeepgramDictationSession } from './deepgram-dictation.js';
import type { DictationSession } from './dictation.js';
import { appSpeakerInstruction, SpeakerGate, UNKNOWN_DEVICE } from './deviceVoice.js';
import { ElevenLabsDictationSession } from './elevenlabs-dictation.js';
import { openElevenLabsAgent } from './elevenlabs-agent.js';
import { openGeminiLive } from './gemini-live.js';
import { HostDictationSession } from './host-dictation.js';
import { makeHandsFree } from './handsFreeWiring.js';
import { type KeySource, hasKey } from './keySource.js';
import { isDirectSession, openOpenAIDirect } from './openai-direct.js';
import { openOpenAIRealtime } from './openai-realtime.js';
import type { AudioServerOptions } from './serverOptions.js';
import { VoiceSession, type SessionInit } from './session.js';
import type { SessionIo } from './sessionIo.js';
import type { HandsFree, SessionTable } from './sessionTable.js';
import type { Vad } from './vad.js';
import { voiceAgentChoiceRefusal } from './voiceCatalog.js';
import type { VoiceAgentLink } from './voiceAgent.js';
import type { CallCarry } from './voiceAgentCall.js';
import type { VoiceSessionLike } from './voice-session-like.js';
import type { VoiceToolbox } from './voiceTools.js';
import type { VoicePlan } from './voicePlan.js';
import type { WhisperBackend } from './whisper.js';

export type FactoryDeps = Pick<
  AudioServerOptions,
  | 'whisper'
  | 'tts'
  | 'makeVad'
  | 'submitUserTurn'
  | 'getPendingPermission'
  | 'resolvePermission'
  | 'getTtsVoice'
  | 'getVoiceCatalog'
  | 'resolveSpeechToText'
  | 'geminiApiKey'
  | 'openaiApiKey'
  | 'groqApiKey'
  | 'anthropicApiKey'
  | 'anthropicWorkspaceId'
  | 'deepgramApiKey'
  | 'elevenLabsApiKey'
  | 'liveRecognizer'
  | 'deepgramWsCtor'
  | 'deepgramWsUrl'
  | 'elevenlabsWsCtor'
  | 'elevenlabsWsUrl'
  | 'elevenLabsWsCtor'
  | 'elevenLabsFetch'
  | 'elevenLabsApiBase'
  | 'elevenLabsAgents'
  | 'ttsFor'
  | 'loadTurnDetector'
  | 'cascadeFetch'
  | 'claudeSubscription'
  | 'voiceAgentLink'
  | 'getVoiceInstructions'
  | 'getVideoSharpness'
  | 'voiceToolbox'
  | 'managerVoice'
  | 'deviceVoice'
  | 'people'
  | 'makeTimeline'
  | 'geminiWsCtor'
  | 'geminiWsUrl'
  | 'openaiWsCtor'
  | 'openaiFetch'
  | 'openaiSecretsUrl'
  | 'openaiWsUrl'
>;

/** How a session reaches back into its call: the provider side died, or reached its session limit. */
export interface SessionHooks {
  onFatal: (message: string) => void;
  onSessionEnded: (carry: CallCarry) => void;
}

export type Built =
  | {
      kind: 'call';
      session: VoiceSessionLike;
      /** Opens the provider session that takes over at a session limit. */
      reopen?: (init: SessionInit, carry: CallCarry) => VoiceSessionLike;
      handsFree?: HandsFree;
    }
  | { kind: 'dictation'; dictation: DictationSession };

const needKey = (source: KeySource | undefined, what: string): KeySource => {
  if (!hasKey(source)) throw new Error(`audio server: ${what} has no key`);
  return source;
};

/** The session `plan` calls for, or why this host refuses it. */
export function buildSession(
  deps: FactoryDeps,
  plan: VoicePlan,
  init: SessionInit,
  io: SessionIo,
  hooks: SessionHooks,
  table: SessionTable,
  log: Logger,
): Built | Refusal {
  const sessionLog = log.child({
    sessionId: init.sessionId,
    surface: plan.surface,
    backend: plan.dictationEngine ?? plan.backend,
  });
  // One judgement of who is speaking for the whole session, whatever engine runs it.
  const gate = new SpeakerGate(
    plan.shared ? (deps.deviceVoice?.() ?? UNKNOWN_DEVICE) : undefined,
    init.surfaceId,
    (event, fields, level) => sessionLog[level ?? 'info'](fields ?? {}, `speaker: ${event}`),
  );
  try {
    return plan.backend === 'local'
      ? buildOwn(deps, plan, init, io, hooks, sessionLog, gate)
      : buildHosted(deps, plan, init, io, hooks, table, sessionLog, gate);
  } catch (err) {
    // The VAD comes from the voice component, which an installed host may not have.
    if (err instanceof VoiceComponentMissingError) {
      return { code: 'voice_component_missing', message: err.message };
    }
    throw err;
  }
}

const speechToText = (deps: FactoryDeps, plan: VoicePlan): WhisperBackend =>
  deps.resolveSpeechToText(
    requireKnown(SpeechToTextEngine, plan.voiceConfig.speechToText, 'The speech to text engine'),
  );

/** Dictation, a spoken alert, or a call this host's own pipeline answers. */
function buildOwn(
  deps: FactoryDeps,
  plan: VoicePlan,
  init: SessionInit,
  io: SessionIo,
  hooks: SessionHooks,
  log: Logger,
  gate: SpeakerGate,
): Built | Refusal {
  const { sessionId } = init;
  const base = { logger: log, sendAudio: io.sendAudio, resumable: init.resumable === true };
  switch (plan.dictationEngine) {
    case 'local':
      // Parakeet on this computer runs in the desktop app and never opens a session here.
      return {
        code: 'whisper_unavailable',
        message:
          'Dictation is set to Parakeet on this computer, which only runs in the desktop app. Switch Dictation to another engine in Settings → Dictation.',
      };
    case 'host':
      if (!deps.liveRecognizer) {
        return {
          code: 'whisper_unavailable',
          message:
            'Dictation is set to On this host, but this host has no streaming speech model (PARAKEET_STREAMING_MODEL_DIR is not set). Switch Dictation to another engine in Settings → Dictation.',
        };
      }
      return {
        kind: 'dictation',
        dictation: new HostDictationSession(sessionId, {
          ...base,
          live: deps.liveRecognizer,
          accurate: deps.whisper,
        }),
      };
    case 'deepgram':
      return {
        kind: 'dictation',
        dictation: new DeepgramDictationSession(sessionId, {
          ...base,
          apiKey: deps.deepgramApiKey,
          ...(plan.voiceConfig.dictation.tidy ? { tidyWith: speechToText(deps, plan) } : {}),
          ...(deps.deepgramWsCtor ? { wsCtor: deps.deepgramWsCtor } : {}),
          ...(deps.deepgramWsUrl ? { wsUrl: deps.deepgramWsUrl } : {}),
        }),
      };
    case 'elevenlabs':
      return {
        kind: 'dictation',
        dictation: new ElevenLabsDictationSession(sessionId, {
          ...base,
          apiKey: deps.elevenLabsApiKey,
          endSession: hooks.onFatal,
          ...(deps.elevenlabsWsCtor ? { wsCtor: deps.elevenlabsWsCtor } : {}),
          ...(deps.elevenlabsWsUrl ? { wsUrl: deps.elevenlabsWsUrl } : {}),
        }),
      };
  }
  // A dictation on Groq reads with Groq's hosted Whisper; on Whisper, and for a spoken alert
  // (which never starts the microphone), the host's own. Anything else reads with the account's engine.
  const whisper =
    plan.dictationEngine === 'groq'
      ? deps.resolveSpeechToText('groq')
      : plan.surface === 'dictation' || plan.surface === 'announcement'
        ? deps.whisper
        : speechToText(deps, plan);
  return {
    kind: 'call',
    session: new VoiceSession(init, {
      vad: deps.makeVad(),
      whisper,
      tts: deps.tts,
      logger: log,
      sendAudio: io.sendAudio,
      sendBinary: io.sendNative,
      gate,
      submitUserTurn: deps.submitUserTurn,
      ...(deps.getPendingPermission ? { getPendingPermission: deps.getPendingPermission } : {}),
      ...(deps.resolvePermission ? { resolvePermission: deps.resolvePermission } : {}),
      ...(deps.getTtsVoice ? { getTtsVoice: deps.getTtsVoice } : {}),
    }),
  };
}

type AgentDeps = {
  link: VoiceAgentLink;
  toolbox: VoiceToolbox;
  instructions: string;
  videoSharpness: VideoSharpness;
  tone?: string;
  voice?: string;
  soundConfig: Record<string, unknown>;
};

/** A voice agent call on a provider, or the Local agent. */
function buildHosted(
  deps: FactoryDeps,
  plan: VoicePlan,
  init: SessionInit,
  io: SessionIo,
  hooks: SessionHooks,
  table: SessionTable,
  log: Logger,
  gate: SpeakerGate,
): Built | Refusal {
  const { agent, backend, tone } = plan;
  const managerCall = isManagerCall(init.chatId);
  if (managerCall && !deps.managerVoice) {
    return {
      code: 'voice_config_not_implemented',
      message:
        'a hosted voice call to the Manager needs the manager tools, which this host has not wired',
    };
  }
  // A stored model or voice the provider no longer lists is refused, naming it, never swapped.
  // Checked once the key is known to be here, so a missing key is what is reported.
  const chosen = localAgent(agent)?.model;
  const hostedChoice = hostedAgent(agent);
  const setup = hostedChoice?.setup;
  const listed =
    chosen?.provider === SUBSCRIPTION_PROVIDER
      ? undefined
      : (chosen?.provider ?? hostedChoice?.provider);
  const choiceRefusal = voiceAgentChoiceRefusal(
    agent,
    // A provider this host does not know has no catalog here; the call is refused when it has to use it.
    listed === undefined || !CatalogProvider.isKnown(listed)
      ? undefined
      : deps.getVoiceCatalog?.(listed),
  );
  if (choiceRefusal !== null)
    return { code: `${agent.provider}_unavailable`, message: choiceRefusal };

  if (
    plan.shared &&
    backend !== 'openai' &&
    gate.device?.profiles().some((p) => p.voiceprint !== undefined)
  ) {
    log.warn(
      { backend },
      'voice profiles are not applied on this engine, so only a trusted device acts for its speakers',
    );
  }
  // What follows the voice instructions: on an app, the prompt of the account's owner, who is
  // speaking. (On a shared device the call adds who is speaking itself, as the gate judges it.)
  const extra =
    !plan.shared && deps.people
      ? [appSpeakerInstruction(deps.people().profiles, deps.people().guestPrompt)]
      : [];

  const agentDeps = (): AgentDeps => {
    if (
      !deps.voiceAgentLink ||
      !deps.getVoiceInstructions ||
      !deps.getVideoSharpness ||
      !deps.voiceToolbox
    ) {
      throw new Error(
        'audio server: a voice agent call needs voiceAgentLink, voiceToolbox, getVoiceInstructions and getVideoSharpness',
      );
    }
    const voice = setupVoice(agent);
    return {
      link: deps.voiceAgentLink,
      toolbox: deps.voiceToolbox,
      instructions: deps.getVoiceInstructions(),
      videoSharpness: deps.getVideoSharpness(),
      ...(tone !== undefined ? { tone } : {}),
      ...(voice !== undefined ? { voice } : {}),
      soundConfig: soundConfig(
        VOICE_AGENT_ENGINES[agent.provider],
        agent.setups[agent.provider].sound,
        tone,
      ),
    };
  };
  const model = (): string => {
    if (setup?.model === undefined)
      throw new Error(`audio server: the ${backend} voice agent has no model`);
    return setup.model;
  };

  const open = (at: SessionInit, carry?: CallCarry): VoiceSessionLike => {
    if (!deps.makeTimeline) throw new Error('audio server: hosted voice needs makeTimeline');
    const common = {
      gate,
      timeline: deps.makeTimeline(at, () => gate.stamp()),
      logger: log,
      sendAudio: io.sendAudio,
      sendBinary: io.sendHosted,
      ...agentDeps(),
      onFatal: hooks.onFatal,
      onSessionEnded: hooks.onSessionEnded,
      ...(carry ? { carry } : {}),
      ...(managerCall ? { manager: deps.managerVoice! } : {}),
    };
    switch (backend) {
      case 'gemini':
        return openGeminiLive(at, {
          ...common,
          apiKey: needKey(deps.geminiApiKey, 'Gemini'),
          model: model(),
          extra,
          ...(deps.geminiWsCtor ? { wsCtor: deps.geminiWsCtor } : {}),
          ...(deps.geminiWsUrl ? { wsUrl: deps.geminiWsUrl } : {}),
        });
      case 'cascade':
        return openCascade(deps, plan, at, common, extra, managerCall, io, log, hooks);
      case 'openai':
        // A shared screen is relayed: who is speaking is judged from the audio, here.
        if (
          !plan.shared &&
          DIRECT_PROVIDER_SURFACES.includes(at.surfaceKind) &&
          !modeRequiresAddress(at.mode ?? 'call')
        ) {
          // The surface opens the provider session itself; the host mints its secret.
          const { sendBinary: _relayAudio, onSessionEnded: _relayLimit, ...direct } = common;
          return openOpenAIDirect(at, {
            ...direct,
            apiKey: needKey(deps.openaiApiKey, 'OpenAI'),
            model: model(),
            extra,
            ...(deps.openaiFetch ? { fetchImpl: deps.openaiFetch } : {}),
            ...(deps.openaiSecretsUrl ? { secretsUrl: deps.openaiSecretsUrl } : {}),
          });
        }
        return openOpenAIRealtime(at, {
          ...common,
          apiKey: needKey(deps.openaiApiKey, 'OpenAI'),
          model: model(),
          extra,
          ...(deps.openaiWsCtor ? { wsCtor: deps.openaiWsCtor } : {}),
          ...(deps.openaiWsUrl ? { wsUrl: deps.openaiWsUrl } : {}),
        });
      default: {
        if (!deps.elevenLabsAgents)
          throw new Error('audio server: an ElevenLabs call needs elevenLabsAgents');
        return openElevenLabsAgent(at, {
          ...common,
          apiKey: needKey(deps.elevenLabsApiKey, 'ElevenLabs'),
          agents: deps.elevenLabsAgents,
          llm: model(),
          extra,
          ...(deps.elevenLabsWsCtor ? { wsCtor: deps.elevenLabsWsCtor } : {}),
          ...(deps.elevenLabsFetch ? { fetchImpl: deps.elevenLabsFetch } : {}),
          ...(deps.elevenLabsApiBase ? { apiBase: deps.elevenLabsApiBase } : {}),
        });
      }
    }
  };

  const session = open(init);
  const appCall = plan.surface === 'call' || plan.surface === 'hands-free';
  const gated = appCall && backend !== 'cascade' && !isDirectSession(session);
  return {
    kind: 'call',
    session,
    reopen: open,
    ...(gated
      ? {
          handsFree: makeHandsFree(
            { ...deps, transcriber: () => speechToText(deps, plan) },
            init,
            io,
            table,
            log,
            hooks.onFatal,
            gate,
          ),
        }
      : {}),
  };
}

const localModelKey = (deps: FactoryDeps, provider: KeyedLocalProvider): KeySource | undefined =>
  ({
    openai: deps.openaiApiKey,
    gemini: deps.geminiApiKey,
    groq: deps.groqApiKey,
    anthropic: deps.anthropicApiKey,
  })[provider];

/**
 * The Local voice agent: this host's own speech to text, text model and text to
 * speech, each the engine `setups.local` names. Set on a newer build, the setup
 * can name an engine or provider this host does not have: refused, naming it,
 * never swapped for another.
 */
function openCascade(
  deps: FactoryDeps,
  plan: VoicePlan,
  init: SessionInit,
  common: {
    gate: SpeakerGate;
    timeline: Parameters<typeof openCascadeCall>[1]['timeline'];
    link: VoiceAgentLink;
    toolbox: VoiceToolbox;
    instructions: string;
    tone?: string;
    onFatal: (message: string) => void;
  },
  extra: string[],
  managerCall: boolean,
  io: SessionIo,
  log: Logger,
  hooks: SessionHooks,
): VoiceSessionLike {
  const local = plan.agent.setups.local;
  const sttEngine = requireKnown(SpeechToTextEngine, local.stt.engine, 'The speech to text engine');
  const modelProvider = requireKnown(
    LocalModelProvider,
    local.model.provider,
    'The model provider',
  );
  const ttsBackend = requireKnownTtsBackend(local.tts.backend);
  if (!deps.ttsFor) throw new Error('audio server: the Local voice agent needs ttsFor');
  const vad: Vad = deps.makeVad();
  const subscription = modelProvider === SUBSCRIPTION_PROVIDER;
  return openCascadeCall(init, {
    logger: log,
    sendAudio: io.sendAudio,
    sendBinary: io.sendHosted,
    gate: common.gate,
    timeline: common.timeline,
    link: common.link,
    toolbox: common.toolbox,
    instructions: common.instructions,
    ...(common.tone !== undefined ? { tone: common.tone } : {}),
    extra,
    ...(managerCall ? { manager: deps.managerVoice! } : {}),
    makeVad: (): Vad => vad,
    stt: deps.resolveSpeechToText(sttEngine),
    sttEngine,
    tts: deps.ttsFor(ttsBackend),
    ttsBackend,
    ...(local.tts.voice !== undefined ? { voice: local.tts.voice } : {}),
    model: subscription
      ? claudeSubscriptionModel({ model: local.model.id, ...requireClaudeSubscription(deps) })
      : chatModel({
          provider: modelProvider,
          model: local.model.id,
          // The price table's entry, when it has one; a listed model it does not know runs with the provider's defaults.
          reasoningEffort: localModelOf(local)?.reasoningEffort,
          apiKey: localModelKey(deps, modelProvider),
          ...(modelProvider === 'anthropic' && deps.anthropicWorkspaceId !== undefined
            ? { workspaceId: deps.anthropicWorkspaceId }
            : {}),
          ...(deps.cascadeFetch ? { fetchImpl: deps.cascadeFetch } : {}),
        }),
    // Tools are declared in the schema dialect of the model family: Claude's, on the subscription.
    modelProvider: subscription ? 'anthropic' : modelProvider,
    modelId: local.model.id,
    ...(subscription ? { subscription: true } : {}),
    ...(deps.loadTurnDetector
      ? { turnDetector: optionalTurnDetector(deps.loadTurnDetector, log) }
      : {}),
    onFatal: hooks.onFatal,
  });
}

function requireClaudeSubscription(
  deps: FactoryDeps,
): Omit<ClaudeSubscriptionModelOptions, 'model'> {
  if (!deps.claudeSubscription) {
    throw new Error('audio server: a Claude subscription voice agent needs claudeSubscription');
  }
  return deps.claudeSubscription;
}
