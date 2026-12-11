import { describe, expect, it } from 'vitest';
import { providerErrorOf } from '../src/providerError.js';

describe('providerErrorOf', () => {
  it('reads the status and type the provider stated, and keeps its text verbatim', () => {
    const text =
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
    expect(providerErrorOf('claude', text)).toEqual({
      name: 'claude',
      status: 529,
      type: 'overloaded_error',
      text,
    });
  });

  it('states a status alone when the body is not JSON', () => {
    expect(providerErrorOf('claude', 'API Error: 502 {bad gateway}')).toEqual({
      name: 'claude',
      status: 502,
      text: 'API Error: 502 {bad gateway}',
    });
  });

  it('adds nothing the provider did not state', () => {
    expect(providerErrorOf('codex', 'Something broke')).toEqual({
      name: 'codex',
      text: 'Something broke',
    });
  });
});
