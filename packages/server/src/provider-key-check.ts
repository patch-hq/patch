// Live check of a provider key (spec/01 § Settings → provider keys).
//
// One free, read-only request per probe, to the provider the key belongs to.
// A key that passes some probes and is scoped away from others is `limited`.
// A refusal of the key itself is `rejected`; a network failure or provider
// outage is `unreachable` and says nothing about the key. No retries, no
// guessing. The server reports only the status; the words are the surface's.

import { anthropicKeyHeaders, type ProviderKeyCheck, type ProviderKeyId } from '@patch/wire';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface Probe {
  url: string;
  headers: (key: string, workspaceId?: string) => Record<string, string>;
  /** Defaults to GET. A POST probe sends an empty body so nothing is spent. */
  method?: 'GET' | 'POST';
  /**
   * Statuses that prove the key passed the permission check even though the
   * request itself was refused (e.g. 422 for an empty body on a POST probe).
   */
  okStatuses?: number[];
}

const bearer = (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` });

const EL = 'https://api.elevenlabs.io';
const xi = (key: string): Record<string, string> => ({ 'xi-api-key': key });

export const PROBES: Record<ProviderKeyId, Probe[]> = {
  gemini: [
    {
      url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      headers: (key) => ({ 'x-goog-api-key': key }),
    },
  ],
  openai: [{ url: 'https://api.openai.com/v1/models', headers: bearer }],
  anthropic: [
    {
      url: 'https://api.anthropic.com/v1/models?limit=1',
      headers: anthropicKeyHeaders,
    },
  ],
  groq: [
    {
      url: 'https://api.groq.com/openai/v1/models',
      headers: bearer,
    },
  ],
  deepgram: [
    {
      url: 'https://api.deepgram.com/v1/auth/token',
      headers: (key) => ({ Authorization: `Token ${key}` }),
    },
  ],
  deepinfra: [
    {
      url: 'https://api.deepinfra.com/v1/voices',
      headers: bearer,
    },
  ],
  cartesia: [
    {
      url: 'https://api.cartesia.ai/voices?limit=1',
      headers: (key) => ({ ...bearer(key), 'Cartesia-Version': '2026-08-14' }),
    },
  ],
  googlecloud: [
    {
      url: 'https://texttospeech.googleapis.com/v1/voices?languageCode=en-GB',
      headers: (key) => ({ 'x-goog-api-key': key }),
    },
  ],
  assemblyai: [
    {
      url: 'https://api.assemblyai.com/v2/transcript?limit=1',
      headers: (key) => ({ Authorization: key }),
    },
  ],
  // One probe per ElevenLabs API-key permission Patch relies on. Read-only GETs where
  // one exists. Speech to Text and Text to Speech have no free read, so they
  // POST an empty body: the permission check runs before validation, and a 422
  // proves it passed without generating (or billing) anything.
  elevenlabs: [
    { url: `${EL}/v1/models`, headers: xi },
    { url: `${EL}/v1/user`, headers: xi },
    { url: `${EL}/v1/voices?page_size=1`, headers: xi },
    {
      url: `${EL}/v1/text-to-speech/patch-key-check/stream`,
      headers: xi,
      method: 'POST',
      okStatuses: [404, 422],
    },
    {
      url: `${EL}/v1/speech-to-text`,
      headers: xi,
      method: 'POST',
      okStatuses: [422],
    },
    { url: `${EL}/v1/convai/agents?page_size=1`, headers: xi },
    { url: `${EL}/v1/convai/tools`, headers: xi },
    {
      url: `${EL}/v1/convai/conversations?page_size=1`,
      headers: xi,
    },
  ],
};

type ProbeResult = 'ok' | 'rejected' | 'needs_workspace' | 'missing_permission' | 'unreachable';

/** Anthropic's answer to an organisation-level key sent without `anthropic-workspace-id`. */
const NEEDS_WORKSPACE = /anthropic-workspace-id/;

async function runProbe(
  fetchFn: FetchLike,
  probe: Probe,
  key: string,
  workspaceId: string | undefined,
): Promise<ProbeResult> {
  let res: Response;
  try {
    res = await fetchFn(probe.url, {
      method: probe.method ?? 'GET',
      headers: probe.headers(key, workspaceId),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return 'unreachable';
  }
  if (res.ok || probe.okStatuses?.includes(res.status)) return 'ok';
  if (res.status !== 401 && res.status !== 403 && res.status !== 400) return 'unreachable';
  const body = await res.text().catch(() => '');
  // ElevenLabs answers 401 `missing_permissions` for a valid key scoped away
  // from this endpoint; every other refusal is the key itself.
  if (/missing_permissions/.test(body)) return 'missing_permission';
  // Providers answer 401/403 for a bad key; Anthropic answers 400 for a key
  // that needs a workspace named.
  return res.status === 400 && NEEDS_WORKSPACE.test(body) ? 'needs_workspace' : 'rejected';
}

/** Run every probe for `id` and say whether the key works. */
export async function checkProviderKey(
  id: ProviderKeyId,
  key: string,
  fetchFn: FetchLike = fetch,
  now: () => Date = () => new Date(),
  /** Anthropic only: the workspace an organisation-level key works in. */
  workspaceId?: string,
): Promise<ProviderKeyCheck> {
  const results = await Promise.all(PROBES[id].map((p) => runProbe(fetchFn, p, key, workspaceId)));
  const checkedAt = now().toISOString();
  const has = (r: ProbeResult): boolean => results.includes(r);
  if (has('ok')) {
    return { status: has('missing_permission') ? 'limited' : 'ok', checkedAt };
  }
  if (has('needs_workspace')) return { status: 'rejected', needsWorkspace: true, checkedAt };
  if (has('rejected')) return { status: 'rejected', checkedAt };
  if (has('unreachable')) return { status: 'unreachable', checkedAt };
  // Every probe said the key is valid but lacks permission for it.
  return { status: 'rejected', checkedAt };
}
