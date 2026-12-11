// Provider keys (spec/01 § Settings, spec/02 § Provider keys).
//
// The paid services Patch calls on the account's behalf — hosted voice, Groq,
// Deepgram, Anthropic and the rest — each need an API key. The account holds
// them: set once in Settings → Connected services, stored by the server and sent
// to every host in the settings snapshot. A host has no key of its own, in a
// file or its environment, so any host can run any engine the account has a key
// for. A key's VALUE never reaches a surface: a surface sends one in a single
// write-only request and reads back only whether it is set and its last four
// characters.

import { z } from 'zod';
import { openEnum, type Open } from './openEnum.js';

/** The keys a host can use, by id. */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const ProviderKeyId = openEnum([
  'gemini',
  'openai',
  'elevenlabs',
  'groq',
  'deepgram',
  'deepinfra',
  'cartesia',
  'googlecloud',
  'assemblyai',
  'anthropic',
]);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type ProviderKeyId = (typeof ProviderKeyId.options)[number];

export interface ProviderKeyInfo {
  id: ProviderKeyId;
  /** How the key is named on every screen. */
  label: string;
}

/** Every provider key, in the order Settings lists them. */
export const PROVIDER_KEYS: readonly ProviderKeyInfo[] = [
  { id: 'gemini', label: 'Gemini' },
  { id: 'openai', label: 'OpenAI Realtime' },
  { id: 'elevenlabs', label: 'ElevenLabs' },
  { id: 'groq', label: 'Groq' },
  { id: 'deepgram', label: 'Deepgram' },
  { id: 'deepinfra', label: 'DeepInfra' },
  { id: 'cartesia', label: 'Cartesia' },
  { id: 'googlecloud', label: 'Google Cloud Speech' },
  { id: 'assemblyai', label: 'AssemblyAI' },
  { id: 'anthropic', label: 'Anthropic' },
];

export function providerKeyInfo(id: ProviderKeyId): ProviderKeyInfo {
  const info = PROVIDER_KEYS.find((k) => k.id === id);
  /* v8 ignore next -- the enum and the table are the same ids. */
  if (!info) throw new Error(`unknown provider key: ${id}`);
  return info;
}

/**
 * The shortest value a host will store. Real provider keys are dozens of
 * characters; the floor exists so that showing the last four can never show
 * most of a key.
 */
export const PROVIDER_KEY_MIN_LENGTH = 16;

/**
 * An Anthropic workspace id, as the Claude Console shows it. An Anthropic key
 * created outside any workspace belongs to the whole organisation, and the API
 * refuses its requests (HTTP 400) unless each one names the workspace to use.
 */
export const ANTHROPIC_WORKSPACE_ID = /^wrkspc_[A-Za-z0-9_-]+$/;

/** The headers every Anthropic API-key request carries. */
export function anthropicKeyHeaders(
  key: string,
  workspaceId?: string | undefined,
): Record<string, string> {
  return {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    ...(workspaceId ? { 'anthropic-workspace-id': workspaceId } : {}),
  };
}

/**
 * Which keys the account holds, from the summary every surface already has
 * (`SharedSecretsSummary.providerKeys`). The one place a surface asks whether a
 * voice feature's key exists; hosts hold the same keys from the snapshot.
 */
export function accountKeyIds(
  keys: readonly { id: Open<ProviderKeyId>; set: boolean }[],
): Partial<Record<ProviderKeyId, boolean>> {
  return Object.fromEntries(knownProviderKeys(keys).map((k) => [k.id, k.set]));
}

/**
 * The entries whose provider this build knows. A provider a newer server added
 * has no name, check or use here, so it is left out of what this build shows
 * and decides on until it is updated.
 */
export function knownProviderKeys<E extends { id: Open<ProviderKeyId> }>(
  entries: readonly E[],
): Array<Omit<E, 'id'> & { id: ProviderKeyId }> {
  return entries.filter((e): e is Omit<E, 'id'> & { id: ProviderKeyId } & E =>
    ProviderKeyId.isKnown(e.id),
  );
}

/**
 * What a live check of a saved key found (spec/01 § Settings). `ok`: every
 * probe passed. `limited`: the key works but is scoped away from some of what
 * Patch uses it for. `rejected`: the provider refused it — wrong, revoked or
 * expired. `unreachable`: the provider could not be asked, which says nothing
 * about the key. The words are the surface's (`providerKeyLine`), not the server's.
 */
export const ProviderKeyCheck = z
  .object({
    status: z.enum(['ok', 'limited', 'rejected', 'unreachable']),
    /**
     * The key is real but belongs to a whole Anthropic organisation, so it
     * works only once a workspace id is set for it.
     */
    needsWorkspace: z.literal(true).optional(),
    checkedAt: z.string().min(1),
  })
  .strict();
export type ProviderKeyCheck = z.infer<typeof ProviderKeyCheck>;

/**
 * The one status Settings shows for a key: the line and how it reads. `ok` is Working,
 * `problem` is anything wrong with a set key, `neutral` is Not set or Checking…. The single
 * copy for web and mobile; the dot beside the line follows `tone`, not its own conditions.
 */
export function providerKeyStatus(entry: { set: boolean; check?: ProviderKeyCheck | undefined }): {
  line: string;
  tone: 'ok' | 'problem' | 'neutral';
} {
  const { check } = entry;
  if (!entry.set) return { line: 'Not set', tone: 'neutral' };
  if (check === undefined) return { line: 'Checking…', tone: 'neutral' };
  switch (check.status) {
    case 'ok':
      return { line: 'Working', tone: 'ok' };
    case 'limited':
      return {
        line: 'Missing permissions. Make a new key with all permissions on.',
        tone: 'problem',
      };
    case 'rejected':
      return {
        line:
          check.needsWorkspace === true
            ? 'This key needs a workspace. Add its ID.'
            : 'Key refused. Replace it.',
        tone: 'problem',
      };
    case 'unreachable':
      return { line: "Couldn't check the key. Try again later.", tone: 'problem' };
  }
}

/** Just the words of `providerKeyStatus`. */
export function providerKeyLine(entry: {
  set: boolean;
  check?: ProviderKeyCheck | undefined;
}): string {
  return providerKeyStatus(entry).line;
}
