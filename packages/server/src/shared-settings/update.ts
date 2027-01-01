import { z } from 'zod';
import { mergePromptOverrides, promptOverrideProblems } from '../prompt-overrides.js';
import { posix } from 'node:path';
import {
  needsPerson,
  PROVIDERS,
  permissionModeForProviders,
  SharedSettings,
  SharedSettingsPatch,
  ownSettingsGroups,
  invalidOwnSettingValue,
  BACKGROUND_ACCOUNT_AUTO,
  isJsonObjectText,
} from '@patch/wire';
import { PERSON_ONLY_SETTINGS, RETIRED_SETTINGS } from '@patch/wire/access';
import { withHeldBack } from './held.js';
import { SettingsError } from './types.js';
import { type SettingsStore } from './store.js';
import { catalogue } from './prompts.js';
import { endpointKeysFor, replaceEndpointKeys } from './credentials.js';

/**
 * Takes the patch's input shape: it is parsed here, which fills in a field's default. `person`: someone asked for
 * this on their own app, which is what changing the protected settings takes. `asked`: an agent whose request a person
 * let through; any other caller is a credential on its own, which can neither change those nor end the device check by
 * turning Computer use off.
 */
export function update(
  store: SettingsStore,
  patch: z.input<typeof SharedSettingsPatch>,
  by: { person: boolean; asked?: boolean } = { person: false },
): SharedSettings {
  if (RETIRED_SETTINGS.some((path) => path in patch)) {
    throw new SettingsError(
      400,
      'app_too_old',
      'This app is too old to change what agents may do. Update it, then use Settings → Agent access.',
    );
  }
  const endsCheck =
    store.settings.experimentalComputerUse && patch.experimentalComputerUse === false && !by.asked;
  const saysWho = PERSON_ONLY_SETTINGS.some((path) => path in patch) && !by.asked;
  if (!by.person && (endsCheck || saysWho)) {
    const { error, message } = needsPerson('change what agents may do');
    throw new SettingsError(403, error, message);
  }
  if (typeof patch.claudeSettingsJson === 'string' && !isJsonObjectText(patch.claudeSettingsJson)) {
    throw new SettingsError(400, 'invalid_input', 'The Claude Code settings must be a JSON object');
  }
  const parsed = SharedSettingsPatch.safeParse(patch);
  if (!parsed.success) throw new SettingsError(400, 'invalid_input', parsed.error.message);
  // spec/10 § Provider settings: only a setting a provider (or ACP agent)
  // declares, and only a value it takes.
  const groups = ownSettingsGroups(parsed.data.acpAgents ?? store.settings.acpAgents);
  for (const [id, chosen] of Object.entries(parsed.data.providerSettings ?? {})) {
    const declared = groups.find((g) => g.id === id);
    if (!declared) throw new SettingsError(400, 'invalid_input', `unknown provider: ${id}`);
    for (const [key, value] of Object.entries(chosen)) {
      const setting = declared.settings.find((d) => d.key === key);
      if (!setting) {
        throw new SettingsError(400, 'invalid_input', `${declared.label} has no setting ${key}`);
      }
      const problem = invalidOwnSettingValue(setting, value);
      if (problem !== null) throw new SettingsError(400, 'invalid_input', problem);
    }
  }
  const background = parsed.data.backgroundAccount;
  if (
    background !== undefined &&
    background !== BACKGROUND_ACCOUNT_AUTO &&
    !store.secrets.claude.some((a) => a.id === background)
  ) {
    throw new SettingsError(400, 'invalid_input', `No Claude account ${background}`);
  }
  const ruled = new Set<string>();
  for (const rule of parsed.data.folderAccounts ?? []) {
    if (!store.secrets.claude.some((a) => a.id === rule.accountId)) {
      throw new SettingsError(400, 'invalid_input', `No Claude account ${rule.accountId}`);
    }
    const folder = posix.normalize(rule.folder).replace(/(?<=.)\/+$/, '');
    const key = `${rule.hostId}\u0000${folder}`;
    if (ruled.has(key)) {
      throw new SettingsError(
        400,
        'invalid_input',
        `More than one folder account for ${folder} on ${rule.hostId}`,
      );
    }
    ruled.add(key);
  }
  const callModel = parsed.data.elevenLabsModel;
  if (callModel !== undefined && callModel !== store.settings.elevenLabsModel) {
    const problem = speechModelRefusal(store, callModel, 'call');
    if (problem !== null) throw new SettingsError(400, 'invalid_input', problem);
  }
  const speechModel = parsed.data.elevenLabsSpeechModel;
  if (speechModel !== undefined && speechModel !== store.settings.elevenLabsSpeechModel) {
    const problem = speechModelRefusal(store, speechModel, 'listed');
    if (problem !== null) throw new SettingsError(400, 'invalid_input', problem);
  }
  // An endpoint taken out takes its key with it.
  const keptKeys = parsed.data.modelEndpoints
    ? endpointKeysFor(
        store,
        parsed.data.modelEndpoints.map((e) => e.id),
      )
    : undefined;
  if (keptKeys !== undefined) store.requireSecrets();
  // Merged by id, so two surfaces editing different prompts cannot lose each other's edit.
  const { promptOverrides: promptPatch = {}, ...rest } = parsed.data;
  // An app from before per-provider modes writes one mode for every provider.
  if (rest.permissionModeDefault !== undefined && rest.permissionModes === undefined) {
    const one = rest.permissionModeDefault;
    rest.permissionModes = Object.fromEntries(
      PROVIDERS.map(({ id }) => [id, permissionModeForProviders(one, [id])]),
    );
  }
  delete rest.permissionModeDefault;
  const problems = promptOverrideProblems(promptPatch, catalogue(store));
  if (problems.length > 0)
    throw new SettingsError(
      400,
      'invalid_prompt',
      `A prompt was not saved: ${problems.join('; ')}`,
    );
  store.settings = {
    ...store.settings,
    ...rest,
    ...withHeldBack(rest, store.settings, { shownAll: by.person }),
    promptOverrides: mergePromptOverrides(
      store.settings.promptOverrides,
      promptPatch,
      catalogue(store),
    ),
  };
  if (keptKeys !== undefined) replaceEndpointKeys(store, keptKeys);
  store.commit({ secrets: keptKeys !== undefined });
  return store.current();
}

/**
 * spec/07 § Speech engines for everything outside a call — an ElevenLabs model is only taken
 * when every online host that has read ElevenLabs' models has it: for calls (`call`), one the
 * host found opens on the live speech stream; outside a call (`listed`), any model ElevenLabs
 * lists. With no read to check against, it is refused too: a model nobody has checked is
 * speech that fails later.
 */
function speechModelRefusal(
  store: SettingsStore,
  model: string,
  use: 'call' | 'listed',
): string | null {
  const reads = store.opts.onlineHostIds().flatMap((id) => {
    const read = store.speechModelReads.get(id);
    return read ? [{ id, read }] : [];
  });
  if (reads.length === 0) {
    return `No computer has read ElevenLabs' speech models yet, so ${model} cannot be checked. Add the ElevenLabs key or wait for a computer to come online.`;
  }
  const refusing = reads.find((r) => !r.read[use].includes(model));
  if (refusing === undefined) return null;
  return use === 'call'
    ? `ElevenLabs model ${model} cannot be used for calls. The models that can: ${refusing.read.call.join(', ')}.`
    : `ElevenLabs does not list a speech model ${model}. The models it lists: ${refusing.read.listed.join(', ')}.`;
}
