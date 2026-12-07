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
  /** What this host uses it for, in a few words. */
  usedFor: string;
}

/** Every provider key, in the order Settings lists them. */
export const PROVIDER_KEYS: readonly ProviderKeyInfo[] = [
  {
    id: 'gemini',
    label: 'Gemini',
    usedFor: 'Voice on the gemini backend, and Gemini CLI chats',
  },
  {
    id: 'openai',
    label: 'OpenAI Realtime',
    usedFor: 'Voice on the openai backend',
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    usedFor:
      'Voice on the elevenlabs backend, speech out when ElevenLabs is the chosen voice, and Scribe transcription (elevenlabs dictation engine, or the speech setting elevenlabs)',
  },
  {
    id: 'groq',
    label: 'Groq',
    usedFor:
      'Whisper transcription (dictation on the groq engine, calls and notes), and fast hosted models for the Local voice agent',
  },
  {
    id: 'deepgram',
    label: 'Deepgram',
    usedFor: 'Live dictation and meetings on the deepgram engine, and Aura-2 speech',
  },
  {
    id: 'deepinfra',
    label: 'DeepInfra',
    usedFor: 'Speech out on the DeepInfra engines (Kokoro, Chatterbox Turbo, Orpheus, Inworld)',
  },
  {
    id: 'cartesia',
    label: 'Cartesia',
    usedFor: 'Speech out on the Cartesia Sonic engine',
  },
  {
    id: 'googlecloud',
    label: 'Google Cloud Speech',
    usedFor:
      'Speech out on the Google Cloud engines (Neural2, Chirp 3 HD); an API key whose project has the Text-to-Speech API enabled',
  },
  {
    id: 'assemblyai',
    label: 'AssemblyAI',
    usedFor: 'Meeting transcription on the assemblyai engine',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    usedFor: 'Claude models for the Local voice agent',
  },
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
 * Patch uses it for (`missing`). `rejected`: the provider refused it — wrong,
 * revoked or expired. `unreachable`: the provider could not be asked, which
 * says nothing about the key.
 */
export const ProviderKeyCheck = z
  .object({
    status: z.enum(['ok', 'limited', 'rejected', 'unreachable']),
    /** What the key was shown to power. */
    features: z.array(z.string().min(1)),
    /** What a working key could not do. */
    missing: z.array(z.string().min(1)).optional(),
    message: z.string().min(1).optional(),
    /**
     * The key is real but belongs to a whole Anthropic organisation, so it
     * works only once a workspace id is set for it.
     */
    needsWorkspace: z.literal(true).optional(),
    /** Anthropic, organisation-level key: the organisation's workspaces, to choose one from. */
    workspaces: z
      .array(z.object({ id: z.string().min(1), name: z.string().min(1) }).strict())
      .optional(),
    /** Why the organisation's workspaces could not be listed, in the provider's words. */
    workspacesError: z.string().min(1).optional(),
    checkedAt: z.string().min(1),
  })
  .strict();
export type ProviderKeyCheck = z.infer<typeof ProviderKeyCheck>;

/** The one line Settings shows for a check. One copy for web and mobile. */
export function providerKeyCheckText(check: ProviderKeyCheck): string {
  switch (check.status) {
    case 'ok':
      return `Working · ${check.features.join(', ')}`;
    case 'limited':
      return `Works for ${check.features.join(', ')}; not ${(check.missing ?? []).join(', ')}`;
    case 'rejected':
    case 'unreachable':
      return check.message ?? check.status;
  }
}
