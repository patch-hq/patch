import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { permissionModeForProviders, PermissionMode, PROVIDERS } from '@patch/wire';
import { agentAccessFromSensitiveActions } from '@patch/wire/access';
import { editSettings, isRecord, type Raw } from './saved-json.js';
import type { Upgrade } from './index.js';

/** What the one experimental switch showed when it was on. */
const EXPERIMENTAL = [
  'experimentalTerminal',
  'experimentalEditor',
  'experimentalManager',
  'experimentalBatch',
  'experimentalCalls',
  'experimentalMeetings',
  'experimentalComputerUse',
  'experimentalPhoneControl',
  'experimentalDictation',
  'experimentalHooks',
  'experimentalScreens',
  'experimentalViews',
];

/** Each switch a release retired sets what replaced it, unless that is set already. */
export function oldSwitchesInto(raw: Raw): void {
  const take = (key: string): unknown => {
    const value = raw[key];
    delete raw[key];
    return value;
  };
  const title = take('titleGenerationEnabled');
  if (typeof title === 'boolean')
    raw['autoJobs'] ??= { title, toolRunLabels: true, sendBackSummary: false };

  // With a stall threshold the sweep was an earlier thing of the same name, which nothing replaced.
  const earlier = take('stalledThresholdMinutes') !== undefined;
  const sweep = take('sweepEnabled');
  const every = take('sweepIntervalMinutes');
  if (typeof sweep === 'boolean' && raw['managerWake'] === undefined) {
    raw['managerWake'] = !sweep || earlier ? 'off' : every === 0 ? 'each' : 'batched';
    if (raw['managerWake'] === 'batched') raw['managerWakeIntervalMinutes'] = every;
  }

  const resume = take('autoResumeRateLimit');
  if (typeof resume === 'boolean')
    raw['limitBehaviour'] ??= resume ? 'other_account' : 'switch_provider';

  if (take('experimentalFeatures') === true) for (const key of EXPERIMENTAL) raw[key] ??= true;

  const baseUrl = take('localModelBaseUrl');
  if (typeof baseUrl === 'string' && baseUrl !== '')
    raw['modelEndpoints'] ??= [{ id: 'local', label: 'Local model', api: 'openai', baseUrl }];

  const hearing = take('speechBackend');
  if (typeof hearing === 'string' && hearing !== 'auto' && hearing !== 'off')
    raw['voiceConfig'] = {
      ...(isRecord(raw['voiceConfig']) ? raw['voiceConfig'] : {}),
      speechToText: hearing === 'local' ? 'whisper' : hearing,
    };
}

export const oldSwitches: Upgrade = {
  name: 'retired switches set what replaced them',
  run: (ctx) => editSettings(ctx, oldSwitchesInto),
};

/** The old per-model engines: `ttsBackend` / `directCall.tts.engine` value, its voice setting and its model. */
const LEGACY_ENGINES = {
  'deepinfra-kokoro': { voice: 'deepinfraKokoroVoice', model: 'hexgrad/Kokoro-82M' },
  'deepinfra-chatterbox': {
    voice: 'deepinfraChatterboxVoice',
    model: 'ResembleAI/chatterbox-turbo',
  },
  'deepinfra-orpheus': { voice: 'deepinfraOrpheusVoice', model: 'canopylabs/orpheus-3b-0.1-ft' },
  'deepinfra-inworld': {
    voice: 'deepinfraInworldVoice',
    model: 'inworld-ai/realtime-tts-1.5-mini',
  },
} as const;
type LegacyEngine = keyof typeof LEGACY_ENGINES;
const isLegacyEngine = (v: unknown): v is LegacyEngine =>
  typeof v === 'string' && Object.hasOwn(LEGACY_ENGINES, v);

/**
 * Settings stored by a build with one engine per DeepInfra model, as the one
 * engine with a model. The model is the account's (`deepinfraModel`): the one
 * the chosen engine named, else the Local voice agent's, else the direct
 * call's, which also keeps it as its own model step. The voice kept is the
 * chosen engine's; the other engines' voices are dropped with them. Settings
 * with none of the old keys come back as they were.
 */
export function deepInfraAsOneEngine(raw: Raw): Raw {
  const out: Raw = { ...raw };
  let model: string | undefined;
  const chosen = out.ttsBackend;
  if (isLegacyEngine(chosen)) {
    const legacy = LEGACY_ENGINES[chosen];
    out.ttsBackend = 'deepinfra';
    model = legacy.model;
    if (out[legacy.voice] !== undefined) out.deepinfraVoice = out[legacy.voice];
  }
  for (const { voice } of Object.values(LEGACY_ENGINES)) delete out[voice];
  const agent = out.voiceAgent;
  const local = isRecord(agent) && isRecord(agent.setups) ? agent.setups.local : undefined;
  if (isRecord(agent) && isRecord(agent.setups) && isRecord(local) && isRecord(local.tts)) {
    if (isLegacyEngine(local.tts.backend)) {
      model ??= LEGACY_ENGINES[local.tts.backend].model;
      const tts = { ...local.tts, backend: 'deepinfra' };
      out.voiceAgent = { ...agent, setups: { ...agent.setups, local: { ...local, tts } } };
    }
  }
  const call = out.directCall;
  if (isRecord(call) && isRecord(call.tts) && isLegacyEngine(call.tts.engine)) {
    const legacy = LEGACY_ENGINES[call.tts.engine];
    model ??= legacy.model;
    out.directCall = {
      ...call,
      tts: { ...call.tts, engine: 'deepinfra', model: legacy.model },
    };
  }
  if (model !== undefined && out.deepinfraModel === undefined) out.deepinfraModel = model;
  return out;
}

export const deepInfra: Upgrade = {
  name: 'DeepInfra is one speech engine',
  run: (ctx) => editSettings(ctx, deepInfraAsOneEngine),
};

/** One switch for every sensitive action and one mode for every provider become a level a group and a mode a provider. */
export function accessByGroup(raw: Raw): void {
  const old = raw['sensitiveActions'];
  raw['agentAccess'] ??= agentAccessFromSensitiveActions(
    old === 'off' || old === 'always' ? old : 'ask',
  );
  const mode = PermissionMode.safeParse(raw['permissionModeDefault']);
  if (mode.success)
    raw['permissionModes'] ??= Object.fromEntries(
      PROVIDERS.map(({ id }) => [id, permissionModeForProviders(mode.data, [id])]),
    );
}

export const agentAccess: Upgrade = {
  name: 'agent access is set by group',
  run(ctx) {
    editSettings(ctx, accessByGroup);
    rmSync(join(ctx.accountDir(), 'always-allowed.json'), { force: true });
  },
};
