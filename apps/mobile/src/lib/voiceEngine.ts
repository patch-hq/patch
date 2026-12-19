// Which voice engine a phone session is on
// (spec/07 § Voice — a config matrix; spec/15 § Voice states).
//
// The phone never talks to Gemini or OpenAI itself and holds no provider key
// or token: every backend rides the same host audio WSS, and the host picks
// the engine per session from the account's voice config. So nothing here
// chooses an engine — it only names the one the config says a session is on,
// so the call bar can say "Gemini Live · heavy" while the line is paid for.

import {
  VOICE_AGENT_PROVIDER_LABEL,
  hostedAgent,
  localAgent,
  type VoiceAgentSetting,
} from '@patch/wire/audio';

/**
 * What the call bar names a voice agent call by (spec/15 § Voice states): the
 * provider and the model, `Gemini · gemini-2.5-flash-native-audio`. Null until
 * the setup has loaded (no guess) and when no model is chosen (the host
 * refuses that call and says so).
 */
export function callEngineLabel(agent: VoiceAgentSetting | null): string | null {
  if (agent === null) return null;
  const model = localAgent(agent)?.model.id ?? hostedAgent(agent)!.setup.model;
  if (model === undefined) return null;
  return `${VOICE_AGENT_PROVIDER_LABEL[agent.provider]} · ${model.replace(/^models\//, '')}`;
}
