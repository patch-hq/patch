import { describe, expect, it, vi } from 'vitest';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import {
  ProviderRefusal,
  providerFetch,
  refusalFrom,
  wordsOf,
} from '../src/audio/providerRefusal.js';

const refused = (status: number, body = '', headers: Record<string, string> = {}) =>
  vi.fn().mockResolvedValue(new Response(body, { status, headers }));

describe('a provider refusal', () => {
  it.each([
    [429, 'rate limited'],
    [401, 'the key was refused'],
    [403, 'the key was refused'],
    [402, 'out of credit'],
    [504, 'timed out'],
    [503, 'not answering (HTTP 503)'],
    [422, 'refused the request (HTTP 422)'],
  ])('HTTP %i is a few plain words, the same for every provider', async (status, reason) => {
    const err = await providerFetch(
      'Acme',
      refused(status, '{"error":{"message":"raw"}}'),
      'u',
      {},
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ProviderRefusal);
    expect(err).toMatchObject({ message: `Acme: ${reason}`, reason, status, said: 'raw' });
  });

  it('says how long until asking again is worth it, in seconds or as a date', () => {
    expect((refusalFrom('Acme', 429, '', '30') as ProviderRefusal).retryAfterMs).toBe(30_000);
    const at = new Date(Date.now() + 60_000).toUTCString();
    expect((refusalFrom('Acme', 429, '', at) as ProviderRefusal).retryAfterMs).toBeGreaterThan(
      50_000,
    );
  });

  it('a provider out of credits is the limit every surface names', () => {
    expect(refusalFrom('OpenAI', 429, '{"error":{"code":"insufficient_quota"}}')).toBeInstanceOf(
      ProviderLimitError,
    );
  });

  it('a request that never arrived is a refusal; one aborted on purpose is passed on', async () => {
    const down = vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    await expect(providerFetch('Acme', down, 'u', {})).rejects.toThrow(
      'Acme: could not be reached',
    );
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    await expect(providerFetch('Acme', vi.fn().mockRejectedValue(abort), 'u', {})).rejects.toBe(
      abort,
    );
  });

  it('reads the provider’s words from the places error bodies put them', () => {
    expect(wordsOf('{"error":"bad"}')).toBe('bad');
    expect(wordsOf('{"detail":{"message":"no voice"}}')).toBe('no voice');
    expect(wordsOf('[{"error":{"message":"quota"}}]')).toBe('quota');
    expect(wordsOf('{"detail":[{"msg":"a"},{"msg":"b"}]}')).toBe('a; b');
    expect(wordsOf('<html>down</html>')).toBe('<html>down</html>');
  });
});
