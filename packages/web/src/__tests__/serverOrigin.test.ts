// The server's address, for codes and commands that must name it (spec/05 § Desktop web bundle).
import { afterEach, describe, expect, it } from 'vitest';
import { serverOrigin } from '../lib/serverOrigin.js';

afterEach(() => {
  delete (window as unknown as { patch?: unknown }).patch;
});

describe('serverOrigin', () => {
  it("is the page's own origin in a browser", () => {
    expect(serverOrigin()).toBe(window.location.origin);
  });

  it("is the server the shell names when the page is served from the app's own screens", () => {
    (window as unknown as { patch: unknown }).patch = { serverOrigin: 'https://patch.example.com' };
    expect(serverOrigin()).toBe('https://patch.example.com');
  });

  it("is the page's own origin on a shell that still loads the page from the server", () => {
    (window as unknown as { patch: unknown }).patch = {};
    expect(serverOrigin()).toBe(window.location.origin);
  });
});
