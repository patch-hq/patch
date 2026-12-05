// Live check of a provider key (spec/01 § Settings → provider keys).
//
// One free, read-only request per probe, to the provider the key belongs to.
// Each probe that succeeds proves the key can power the features it names, so
// a key that passes some probes and is refused on others is reported as
// `limited` with exactly what it can and cannot do. A refusal of the key
// itself is `rejected`; a network failure or provider outage is `unreachable`
// and says nothing about the key. No retries, no guessing: what the provider
// answered is what is reported.

import { anthropicKeyHeaders, type ProviderKeyCheck, type ProviderKeyId } from '@patch/wire';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface Probe {
  feature: string;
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
      feature: 'Gemini voice',
      url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      headers: (key) => ({ 'x-goog-api-key': key }),
    },
  ],
  openai: [{ feature: 'OpenAI voice', url: 'https://api.openai.com/v1/models', headers: bearer }],
  anthropic: [
    {
      feature: 'Claude voice models',
      url: 'https://api.anthropic.com/v1/models?limit=1',
      headers: anthropicKeyHeaders,
    },
  ],
  groq: [
    {
      feature: 'Groq transcription and models',
      url: 'https://api.groq.com/openai/v1/models',
      headers: bearer,
    },
  ],
  deepgram: [
    {
      feature: 'Live dictation and speech',
      url: 'https://api.deepgram.com/v1/auth/token',
      headers: (key) => ({ Authorization: `Token ${key}` }),
    },
  ],
  deepinfra: [
    {
      feature: 'DeepInfra speech',
      url: 'https://api.deepinfra.com/v1/voices',
      headers: bearer,
    },
  ],
  cartesia: [
    {
      feature: 'Cartesia speech',
      url: 'https://api.cartesia.ai/voices?limit=1',
      headers: (key) => ({ ...bearer(key), 'Cartesia-Version': '2026-08-14' }),
    },
  ],
  googlecloud: [
    {
      feature: 'Google Cloud speech',
      url: 'https://texttospeech.googleapis.com/v1/voices?languageCode=en-GB',
      headers: (key) => ({ 'x-goog-api-key': key }),
    },
  ],
  assemblyai: [
    {
      feature: 'Meeting transcription',
      url: 'https://api.assemblyai.com/v2/transcript?limit=1',
      headers: (key) => ({ Authorization: key }),
    },
  ],
  // One probe per ElevenLabs API-key permission Patch relies on; `feature` is
  // the permission's name in the ElevenLabs key settings. Read-only GETs where
  // one exists. Speech to Text and Text to Speech have no free read, so they
  // POST an empty body: the permission check runs before validation, and a 422
  // proves it passed without generating (or billing) anything.
  elevenlabs: [
    { feature: 'Models', url: `${EL}/v1/models`, headers: xi },
    { feature: 'User', url: `${EL}/v1/user`, headers: xi },
    { feature: 'Voices', url: `${EL}/v1/voices?page_size=1`, headers: xi },
    {
      feature: 'Text to Speech',
      url: `${EL}/v1/text-to-speech/patch-key-check/stream`,
      headers: xi,
      method: 'POST',
      okStatuses: [404, 422],
    },
    {
      feature: 'Speech to Text',
      url: `${EL}/v1/speech-to-text`,
      headers: xi,
      method: 'POST',
      okStatuses: [422],
    },
    { feature: 'ElevenLabs Agents', url: `${EL}/v1/convai/agents?page_size=1`, headers: xi },
    { feature: 'ElevenLabs Agent tools', url: `${EL}/v1/convai/tools`, headers: xi },
    {
      feature: 'ElevenLabs Agent conversations',
      url: `${EL}/v1/convai/conversations?page_size=1`,
      headers: xi,
    },
  ],
};

type ProbeResult =
  | { kind: 'ok' }
  | { kind: 'rejected'; message: string; needsWorkspace?: true }
  | { kind: 'missing_permission'; message: string }
  | { kind: 'unreachable'; message: string };

/** The provider's own error text from a response body, or '' if there is none. */
function providerError(body: string): string {
  const text = body.trim();
  if (!text) return '';
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const err = j.error;
    const detail = j.detail;
    const pick = (v: unknown): string | undefined => {
      if (typeof v === 'string') return v;
      if (v && typeof v === 'object') {
        const m = (v as Record<string, unknown>).message;
        if (typeof m === 'string') return m;
      }
      return undefined;
    };
    const found = pick(err) ?? pick(detail) ?? pick(j.message);
    if (found) return found.slice(0, 300);
  } catch {
    // not JSON: fall through to the raw text
  }
  return text.slice(0, 300);
}

/** Anthropic's answer to an organisation-level key sent without `anthropic-workspace-id`. */
const NEEDS_WORKSPACE = /anthropic-workspace-id/;

export const NEEDS_WORKSPACE_MESSAGE =
  'This key belongs to your whole Anthropic organisation rather than one workspace, so Anthropic needs to be told which workspace to use. Enter the workspace ID (Claude Console → Settings → Workspaces), or replace it with a key created inside a workspace.';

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
  } catch (err) {
    return { kind: 'unreachable', message: (err as Error).message };
  }
  if (res.ok || probe.okStatuses?.includes(res.status)) return { kind: 'ok' };
  const body = await res.text().catch(() => '');
  const detail = providerError(body);
  const suffix = detail ? `: ${detail}` : '';
  if (res.status === 401 || res.status === 403 || res.status === 400) {
    // ElevenLabs answers 401 `missing_permissions` for a valid key scoped away
    // from this endpoint; every other refusal is the key itself.
    if (/missing_permissions/.test(body)) {
      return { kind: 'missing_permission', message: `HTTP ${res.status}` };
    }
    if (res.status === 400) {
      // Providers answer 401/403 for a bad key; a 400 is the provider refusing
      // the request for a reason of its own, which its message names.
      if (NEEDS_WORKSPACE.test(detail)) {
        return { kind: 'rejected', message: NEEDS_WORKSPACE_MESSAGE, needsWorkspace: true };
      }
      return { kind: 'rejected', message: `The provider refused the request (HTTP 400)${suffix}` };
    }
    return {
      kind: 'rejected',
      message: `The provider refused this key (HTTP ${res.status})${suffix}`,
    };
  }
  return { kind: 'unreachable', message: `HTTP ${res.status}${suffix}` };
}

const ANTHROPIC_WORKSPACES_URL = 'https://api.anthropic.com/v1/organizations/workspaces';

/**
 * The workspaces of the organisation an organisation-level Anthropic key belongs to, every
 * page, archived ones left out. Anthropic lets such a key read them, so Settings can offer
 * a choice instead of asking for an id. Free: a read, nothing generated.
 */
export async function listAnthropicWorkspaces(
  fetchFn: FetchLike,
  key: string,
): Promise<{ workspaces: { id: string; name: string }[] } | { workspacesError: string }> {
  const workspaces: { id: string; name: string }[] = [];
  let after: string | undefined;
  do {
    let res: Response;
    try {
      res = await fetchFn(
        `${ANTHROPIC_WORKSPACES_URL}?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        { method: 'GET', headers: anthropicKeyHeaders(key), signal: AbortSignal.timeout(10_000) },
      );
    } catch (err) {
      return { workspacesError: `Could not list the workspaces: ${(err as Error).message}` };
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const detail = providerError(text);
      return {
        workspacesError: `Anthropic would not list the workspaces (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
      };
    }
    let body: {
      data?: { id?: string; name?: string; archived_at?: string | null }[];
      has_more?: boolean;
      last_id?: string | null;
    };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return {
        workspacesError: 'Anthropic answered the workspace list with something that is not JSON',
      };
    }
    if (!Array.isArray(body.data)) {
      return { workspacesError: 'Anthropic answered the workspace list with no data' };
    }
    for (const w of body.data) {
      if (w.id && !w.archived_at) workspaces.push({ id: w.id, name: w.name || w.id });
    }
    after = body.has_more && body.last_id ? body.last_id : undefined;
  } while (after);
  return { workspaces };
}

/** Run every probe for `id` and summarise what the key can do. */
export async function checkProviderKey(
  id: ProviderKeyId,
  key: string,
  fetchFn: FetchLike = fetch,
  now: () => Date = () => new Date(),
  /** Anthropic only: the workspace an organisation-level key works in. */
  workspaceId?: string,
): Promise<ProviderKeyCheck> {
  const probes = PROBES[id];
  const results = await Promise.all(probes.map((p) => runProbe(fetchFn, p, key, workspaceId)));
  const checkedAt = now().toISOString();
  const works = probes.filter((_, i) => results[i]!.kind === 'ok').map((p) => p.feature);
  const lacks = probes
    .filter((_, i) => results[i]!.kind === 'missing_permission')
    .map((p) => p.feature);
  const unreachable = results.find((r) => r.kind === 'unreachable');
  const rejected = results.find(
    (r): r is Extract<ProbeResult, { kind: 'rejected' }> => r.kind === 'rejected',
  );
  // An organisation-level Anthropic key (it needs a workspace, or has one set): the
  // workspaces to choose from.
  const workspaceChoice =
    id === 'anthropic' && (rejected?.needsWorkspace || workspaceId)
      ? await listAnthropicWorkspaces(fetchFn, key)
      : {};

  if (works.length > 0 && lacks.length > 0) {
    return { status: 'limited', features: works, missing: lacks, ...workspaceChoice, checkedAt };
  }
  if (works.length > 0) return { status: 'ok', features: works, ...workspaceChoice, checkedAt };
  if (rejected) {
    return {
      status: 'rejected',
      features: [],
      message: rejected.message,
      ...(rejected.needsWorkspace ? { needsWorkspace: true as const } : {}),
      ...workspaceChoice,
      checkedAt,
    };
  }
  if (unreachable) {
    return {
      status: 'unreachable',
      features: [],
      message: `Could not reach the provider to check the key: ${(unreachable as { message: string }).message}`,
      checkedAt,
    };
  }
  // Every probe said the key is valid but lacks permission for it.
  return {
    status: 'rejected',
    features: [],
    message: 'This key is valid but has no permission for anything Patch uses it for',
    checkedAt,
  };
}
