import { describe, expect, it } from 'vitest';
import { APP_CSP, appCsp } from '../src/app-csp.js';

const SERVER = 'https://patch.example.com';

describe('the app policy', () => {
  it('is the same on the web and in the desktop app, but for the server the desktop names', () => {
    const desktop = appCsp(SERVER);
    expect(Object.keys(desktop)).toEqual(Object.keys(APP_CSP));
    const added = Object.fromEntries(
      Object.entries(desktop)
        .map(([name, values]) => [name, values.filter((v) => !APP_CSP[name]!.includes(v))])
        .filter(([, values]) => values!.length > 0),
    );
    expect(added).toEqual({
      'connect-src': [SERVER, 'wss://patch.example.com'],
      'img-src': [SERVER],
      'media-src': [SERVER],
      'frame-src': [SERVER],
    });
  });

  it('reaches a server on plain HTTP over ws', () => {
    expect(appCsp('http://127.0.0.1:3000')['connect-src']).toContain('ws://127.0.0.1:3000');
  });

  it('runs no script, picture or frame from another site', () => {
    for (const policy of [APP_CSP, appCsp(SERVER)]) {
      const elsewhere = (name: string): string[] =>
        policy[name]!.filter((v) => v !== "'self'" && v !== SERVER);
      expect(elsewhere('default-src')).toEqual([]);
      expect(elsewhere('script-src')).toEqual(["'wasm-unsafe-eval'"]);
      expect(elsewhere('img-src')).toEqual(['data:', 'blob:']);
      expect(elsewhere('frame-src')).toEqual([]);
      expect(elsewhere('media-src')).toEqual(['blob:']);
      expect(policy['object-src']).toEqual(["'none'"]);
    }
  });
});
