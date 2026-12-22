// A web app is asked whether it can be framed before it is put on a screen (spec/16 § Screens).

import { describe, expect, it } from 'vitest';
import { assertEmbeddable, framingRefusal } from '../src/embeddable.js';

const csp = (v: string): Headers => new Headers({ 'content-security-policy': v });
const answers =
  (init: ResponseInit): typeof fetch =>
  async () =>
    new Response('hi', init);

describe('framingRefusal', () => {
  it('lets a site through unless it says no', () => {
    expect(framingRefusal(new Headers())).toBeNull();
    expect(framingRefusal(csp("default-src 'self'"))).toBeNull();
    expect(framingRefusal(csp('frame-ancestors *'))).toBeNull();
    expect(framingRefusal(new Headers({ 'x-frame-options': 'SAMEORIGIN' }))).toBe(
      'X-Frame-Options',
    );
    expect(framingRefusal(csp("default-src *; frame-ancestors 'none'"))).toBe('frame-ancestors');
    expect(framingRefusal(csp("frame-ancestors 'self' https://a.example"))).toBe('frame-ancestors');
  });
  it('goes by frame-ancestors when a site sends both', () => {
    const both = csp('frame-ancestors https:');
    both.set('x-frame-options', 'DENY');
    expect(framingRefusal(both)).toBeNull();
  });
});

describe('assertEmbeddable', () => {
  it('says why an app cannot be shown', async () => {
    await expect(assertEmbeddable('https://a.example', answers({}))).resolves.toBeUndefined();
    await expect(assertEmbeddable('http://a.example', answers({}))).rejects.toThrow(/https/);
    await expect(assertEmbeddable('forage', answers({}))).rejects.toThrow(/https/);
    await expect(assertEmbeddable('https://a.example', answers({ status: 404 }))).rejects.toThrow(
      'answered 404',
    );
    await expect(
      assertEmbeddable('https://a.example', answers({ headers: { 'x-frame-options': 'DENY' } })),
    ).rejects.toThrow('a.example does not let itself be shown');
    await expect(
      assertEmbeddable('https://a.example', () => Promise.reject(new Error('no route'))),
    ).rejects.toThrow('could not be reached: no route');
  });
});
