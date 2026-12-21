import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';
import {
  DEFAULT_SHARED_SETTINGS,
  EXPERIMENTAL_FEATURES,
  DEFAULT_AUTO_JOBS,
  MIGRATED_LOCAL_ENDPOINT_ID,
  managerWakeFromSweep,
  resolveAcpAgents,
  type AcpAgentConfig,
} from '@patch/wire';

type Raw = Record<string, unknown>;

// `claudeSettings` was an earlier shape of `claudeSettingsJson`; it is
// dropped on read and gone from the file at the next write.
function dropClaudeSettings(raw: Raw): void {
  delete raw['claudeSettings'];
}

// A per-provider permission default was never read by anything; dropped.
function dropProviderPermissionDefaults(raw: Raw): void {
  delete raw['providerPermissionDefaults'];
}

// The goal judge's prompt was a saved full copy of the default. Its
// verdicts now live in code, and `goalGuidance` holds only extra guidance,
// so an old saved copy is dropped rather than read as guidance.
function dropGoalEvalPrompt(raw: Raw): void {
  delete raw['goalEvalPrompt'];
}

// Rulings no longer refuse, so there is no refusal streak to limit.
function dropGoalRefusalLimit(raw: Raw): void {
  delete raw['goalRefusalLimit'];
}

// Chat titles and status lines were two switches. The status line is gone,
// and the title switch is now `autoJobs.title`, keeping what it was set to.
function generationSwitchesIntoAutoJobs(raw: Raw): void {
  delete raw['statusGenerationEnabled'];
  if ('titleGenerationEnabled' in raw) {
    const title = raw['titleGenerationEnabled'];
    delete raw['titleGenerationEnabled'];
    if (typeof title === 'boolean' && raw['autoJobs'] === undefined) {
      raw['autoJobs'] = { ...DEFAULT_AUTO_JOBS, title };
    }
  }
}

// An earlier Manager redesign retired the stall threshold
// and changed what the sweep prompt must return. A file that still has the
// threshold predates it: the sweep goes back to off (its new default) and
// the old prompt, whose nudge/wake/flag replies the sweep no longer
// accepts, gives way to the default.
function retireStallThreshold(raw: Raw): void {
  if ('stalledThresholdMinutes' in raw) {
    delete raw['stalledThresholdMinutes'];
    delete raw['sweepPrompt'];
    raw['sweepEnabled'] = false;
  }
}

// Local models were one OpenAI-compatible URL run on Patch's own agent
// loop. They are now model endpoints run through Codex (spec/02 § Provider
// adapters): the URL becomes the endpoint retired chats are offered to
// continue on, and the old key is gone from the file at the next write.
function localModelUrlIntoEndpoint(raw: Raw): void {
  if ('localModelBaseUrl' in raw) {
    const url = raw['localModelBaseUrl'];
    delete raw['localModelBaseUrl'];
    if (typeof url === 'string' && url !== '' && raw['modelEndpoints'] === undefined) {
      raw['modelEndpoints'] = [
        { id: MIGRATED_LOCAL_ENDPOINT_ID, label: 'Local model', api: 'openai', baseUrl: url },
      ];
    }
  }
}

// Finished chats replaced the sweep (spec/06 § Finished chats). A file
// from before it gains the `managerWake` its sweep switch and interval
// meant. The sweep prompt is not carried over: its framing (reading chats
// that went idle) is not what the Manager prompt is for.
function sweepIntoManagerWake(raw: Raw): void {
  if (!('managerWake' in raw) && typeof raw['sweepEnabled'] === 'boolean') {
    Object.assign(
      raw,
      managerWakeFromSweep(
        raw['sweepEnabled'],
        typeof raw['sweepIntervalMinutes'] === 'number' ? raw['sweepIntervalMinutes'] : 30,
      ),
    );
  }
}

// An earlier release seeded `managerPrompt` from the sweep's default
// (sometimes with the user's name in place of "the user"). Untouched — its
// placeholder line still there — it goes back to the Manager default; one
// the user edited is theirs and stays.
function dropSweepDefaultManagerPrompt(raw: Raw): void {
  if (isUntouchedSweepDefault(raw['managerPrompt'])) delete raw['managerPrompt'];
}

// Direct calls were set up per device (`deviceDirectCall`); they are now
// one setup for every device (`directCall`). An empty map held nothing and
// goes; one that holds a setup is left for the strict read below to refuse,
// naming it, rather than dropped without a word.
function dropEmptyDeviceDirectCall(raw: Raw): void {
  const perDevice = raw['deviceDirectCall'];
  if (typeof perDevice === 'object' && perDevice !== null && Object.keys(perDevice).length === 0) {
    delete raw['deviceDirectCall'];
  }
}

// The Local voice agent arrived after voice agent setups were stored: a stored
// setup without it gains its default, as a missing setting does.
function addLocalVoiceAgent(raw: Raw): void {
  const agent = raw['voiceAgent'] as { setups?: Record<string, unknown> } | undefined;
  if (
    typeof agent === 'object' &&
    agent !== null &&
    typeof agent.setups === 'object' &&
    agent.setups !== null &&
    agent.setups['local'] === undefined
  ) {
    agent.setups['local'] = structuredClone(DEFAULT_VOICE_AGENT.setups.local);
  }
}

// Turns are never continued on the user's behalf, so the switch for it is gone.
function dropAutoContinueInterrupted(raw: Raw): void {
  delete raw['autoContinueInterrupted'];
}

// Voice devices follow the account's call mode (`callMode`) rather than a
// setting of their own, and have no "speaking aloud" prompt. Hosts and
// calls share one speech-to-text engine (`voiceConfig.speechToText`), so
// the host-only `speechBackend` is folded into it: an engine it named
// explicitly wins, `auto` and `off` named none and drop away.
function speechBackendIntoVoiceConfig(raw: Raw): void {
  delete raw['voiceDevicePrompt'];
  const hostEngine = raw['speechBackend'];
  delete raw['speechBackend'];
  const voiceConfig = raw['voiceConfig'];
  if (typeof voiceConfig === 'object' && voiceConfig !== null) {
    const next: Record<string, unknown> = {
      ...DEFAULT_SHARED_SETTINGS.voiceConfig,
      ...voiceConfig,
    };
    delete next['deviceAnswer'];
    const named = hostEngine === 'local' ? 'whisper' : hostEngine;
    if (named !== undefined && named !== 'auto' && named !== 'off') next['speechToText'] = named;
    raw['voiceConfig'] = next;
  }
}

// The single `experimentalFeatures` switch became one switch per feature.
// A person who had it on keeps every feature they were seeing: copy it into
// each per-feature key the file does not name yet, then drop it for good.
function experimentalSwitchIntoFeatures(raw: Raw): void {
  if (raw['experimentalFeatures'] === true) {
    for (const f of EXPERIMENTAL_FEATURES) {
      if (
        f.key !== 'experimentalInbox' &&
        f.key !== 'experimentalTriage' &&
        f.key !== 'experimentalTasks' &&
        raw[f.key] === undefined
      )
        raw[f.key] = true;
    }
  }
  raw['experimentalFeatures'] = false;
}

// One strategy covered every ACP agent's accounts; each agent now has its own.
function acpStrategyPerAgent(raw: Raw): void {
  const strategy = raw['accountStrategy'] as { acp?: unknown } | undefined;
  if (typeof strategy?.acp === 'string') {
    const shared = strategy.acp;
    strategy.acp = Object.fromEntries(
      resolveAcpAgents(raw['acpAgents'] as AcpAgentConfig[] | undefined)
        .filter((a) => a.apiKeyEnv !== undefined)
        .map((a) => [a.id, shared]),
    );
  }
}

// A remote MCP server named an entry of its host's Secrets for its token.
// Secrets are gone and a token belongs to the account (`mcpTokens`); the
// host hands its value over by URL, so the name is dropped.
function dropMcpTokenSecret(raw: Raw): void {
  if (Array.isArray(raw['harnessMcpServers'])) {
    for (const server of raw['harnessMcpServers'] as Record<string, unknown>[]) {
      delete server['tokenSecret'];
    }
  }
}

/** One small function per retired key or old shape, in the order they must run. Delete one when no file can still need it. */
const MIGRATIONS: ((raw: Raw) => void)[] = [
  dropClaudeSettings,
  dropProviderPermissionDefaults,
  dropGoalEvalPrompt,
  dropGoalRefusalLimit,
  generationSwitchesIntoAutoJobs,
  retireStallThreshold,
  localModelUrlIntoEndpoint,
  sweepIntoManagerWake,
  dropSweepDefaultManagerPrompt,
  dropEmptyDeviceDirectCall,
  addLocalVoiceAgent,
  dropAutoContinueInterrupted,
  speechBackendIntoVoiceConfig,
  experimentalSwitchIntoFeatures,
  acpStrategyPerAgent,
  dropMcpTokenSecret,
];

/** Rewrite a settings.json written by an older server into today's shape, in place. */
export function migrateSettingsFile(raw: Raw): void {
  for (const migrate of MIGRATIONS) migrate(raw);
}

const SWEEP_DEFAULT_OPENING = 'You are the Manager, looking at chats that have just gone idle';
const SWEEP_DEFAULT_PLACEHOLDER = '(No standing instructions yet. Add them here.)';

/** The retired sweep default as an earlier release copied it into `managerPrompt`, never edited. */
export function isUntouchedSweepDefault(prompt: unknown): boolean {
  return (
    typeof prompt === 'string' &&
    prompt.startsWith(SWEEP_DEFAULT_OPENING) &&
    prompt.includes(SWEEP_DEFAULT_PLACEHOLDER)
  );
}
