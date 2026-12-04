import { describe, expect, it } from 'vitest';
import { checkProviderKey, type FetchLike } from '../src/provider-key-check.js';

const KEY = 'k'.repeat(24);
const reply =
  (routes: Record<string, { status: number; body?: string }>): FetchLike =>
  async (url) => {
    const hit = Object.entries(routes).find(([u]) => url.includes(u));
    if (!hit) throw new Error(`unexpected ${url}`);
    return new Response(hit[1].body ?? '{}', { status: hit[1].status });
  };

describe('checkProviderKey', () => {
  it('reports a working key and what it powers', async () => {
    const c = await checkProviderKey('groq', KEY, reply({ 'api.groq.com': { status: 200 } }));
    expect(c).toMatchObject({ status: 'ok', features: ['Groq transcription and models'] });
  });

  it('checks an Anthropic key against its models list with its own headers', async () => {
    let headers: Record<string, string> = {};
    const c = await checkProviderKey('anthropic', KEY, async (_url, init) => {
      headers = init.headers as Record<string, string>;
      return new Response('{}', { status: 200 });
    });
    expect(c).toMatchObject({ status: 'ok', features: ['Claude voice models'] });
    expect(headers['x-api-key']).toBe(KEY);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-workspace-id']).toBeUndefined();
  });

  it('reports a refused key as rejected', async () => {
    const c = await checkProviderKey('openai', KEY, reply({ 'api.openai.com': { status: 401 } }));
    expect(c.status).toBe('rejected');
    expect(c.message).toContain('401');
  });

  it('shows the provider error for a 400 without calling the key bad', async () => {
    const body = '{"error":{"message":"Your credit balance is too low"}}';
    const c = await checkProviderKey(
      'anthropic',
      KEY,
      reply({ 'api.anthropic.com': { status: 400, body } }),
    );
    expect(c.status).toBe('rejected');
    expect(c.message).toBe(
      'The provider refused the request (HTTP 400): Your credit balance is too low',
    );
    expect(c.needsWorkspace).toBeUndefined();
  });

  it('asks for a workspace when an organisation-level Anthropic key has none', async () => {
    const body =
      '{"type":"error","error":{"type":"invalid_request_error","message":"This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use."}}';
    const c = await checkProviderKey(
      'anthropic',
      KEY,
      reply({ 'api.anthropic.com': { status: 400, body } }),
    );
    expect(c).toMatchObject({ status: 'rejected', needsWorkspace: true });
    expect(c.message).toContain('workspace ID');
  });

  it('sends the workspace id with an Anthropic key when one is set', async () => {
    let headers: Record<string, string> = {};
    const c = await checkProviderKey(
      'anthropic',
      KEY,
      async (_url, init) => {
        headers = init.headers as Record<string, string>;
        return new Response('{}', { status: 200 });
      },
      undefined,
      'wrkspc_01abc',
    );
    expect(c.status).toBe('ok');
    expect(headers['anthropic-workspace-id']).toBe('wrkspc_01abc');
  });

  it('keeps 401 as a refused key and shows the provider error', async () => {
    const body = '{"error":{"message":"invalid x-api-key"}}';
    const c = await checkProviderKey(
      'anthropic',
      KEY,
      reply({ 'api.anthropic.com': { status: 401, body } }),
    );
    expect(c.message).toBe('The provider refused this key (HTTP 401): invalid x-api-key');
  });

  it('names each ElevenLabs permission the key lacks', async () => {
    const denied = { status: 401, body: '{"detail":{"status":"missing_permissions"}}' };
    const c = await checkProviderKey(
      'elevenlabs',
      KEY,
      reply({
        '/v1/models': { status: 200 },
        '/v1/user': denied,
        '/v1/voices': { status: 200 },
        '/v1/text-to-speech/': { status: 422 },
        '/v1/speech-to-text': denied,
        '/v1/convai/agents': { status: 200 },
        '/v1/convai/tools': denied,
        '/v1/convai/conversations': { status: 200 },
      }),
    );
    expect(c).toMatchObject({
      status: 'limited',
      features: [
        'Models',
        'Voices',
        'Text to Speech',
        'ElevenLabs Agents',
        'ElevenLabs Agent conversations',
      ],
      missing: ['User', 'Speech to Text', 'ElevenLabs Agent tools'],
    });
  });

  it('reports a network failure as unreachable, not rejected', async () => {
    const c = await checkProviderKey('gemini', KEY, async () => {
      throw new Error('ENOTFOUND');
    });
    expect(c.status).toBe('unreachable');
  });

  it('treats a provider 5xx as unreachable', async () => {
    const c = await checkProviderKey(
      'deepgram',
      KEY,
      reply({ 'api.deepgram.com': { status: 503 } }),
    );
    expect(c.status).toBe('unreachable');
  });
});
