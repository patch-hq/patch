import { describe, expect, it } from 'vitest';
import {
  githubHeaders,
  githubTokenProblem,
  ProblemReporter,
  RateLimitedError,
  throwIfRefused,
} from '../src/github-api.js';

describe('githubHeaders', () => {
  it('adds the token when configured', () => {
    expect(githubHeaders({}, { PATCH_GITHUB_TOKEN: ' t ' }).authorization).toBe('Bearer t');
  });
  it('sends no authorization without one', () => {
    expect(githubHeaders({}, {}).authorization).toBeUndefined();
  });
});

describe('githubTokenProblem', () => {
  it('names the variable when it is missing or blank', () => {
    expect(githubTokenProblem({})).toMatch(/PATCH_GITHUB_TOKEN is not set/);
    expect(githubTokenProblem({ PATCH_GITHUB_TOKEN: '  ' })).not.toBeNull();
  });
  it('is quiet when a token is set', () => {
    expect(githubTokenProblem({ PATCH_GITHUB_TOKEN: 'x' })).toBeNull();
  });
});

describe('throwIfRefused', () => {
  it('reports a spent quota as rate limiting with the reset time', async () => {
    const res = new Response('{}', {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
    });
    const err = await throwIfRefused(res, 'x', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).resetAt?.getTime()).toBe(1800000000_000);
    expect((err as Error).message).toMatch(/unauthenticated, set PATCH_GITHUB_TOKEN/);
  });
  it('reports another 403 as a plain refusal with GitHub’s reason', async () => {
    const res = new Response(JSON.stringify({ message: 'Forbidden thing' }), { status: 403 });
    await expect(throwIfRefused(res, 'listing', {})).rejects.toThrow(
      'listing answered 403: Forbidden thing',
    );
  });
});

describe('ProblemReporter', () => {
  it('says a repeated message once and again after recovery', () => {
    const out: string[] = [];
    const r = new ProblemReporter((m) => out.push(m));
    r.report('a');
    r.report('a');
    r.report('b');
    expect(r.clear()).toBe(true);
    expect(r.clear()).toBe(false);
    r.report('b');
    expect(out).toEqual(['a', 'b', 'b']);
  });
});
