// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { PINCH_ZOOM_JS } from '../src/lib/pinchZoom';

describe('PINCH_ZOOM_JS', () => {
  const viewport = (): string =>
    document.querySelector('meta[name="viewport"]')!.getAttribute('content')!;

  it('unlocks a locked zoom after what the page set, once however often it runs', () => {
    document.head.innerHTML =
      '<meta name="viewport" content="width=device-width, maximum-scale=1, user-scalable=no">';
    eval(PINCH_ZOOM_JS);
    eval(PINCH_ZOOM_JS);
    expect(viewport()).toBe(
      'width=device-width, maximum-scale=1, user-scalable=no, maximum-scale=10, user-scalable=yes',
    );
  });
  it("keeps the browser's own image page zoomed out to fit the image", () => {
    document.head.innerHTML =
      '<meta name="viewport" content="width=device-width, minimum-scale=0.1">';
    eval(PINCH_ZOOM_JS);
    expect(viewport()).toMatch(/^width=device-width, minimum-scale=0\.1, /);
    expect(viewport()).not.toContain('initial-scale');
  });
  it('adds a viewport when the page has none', () => {
    document.head.innerHTML = '';
    eval(PINCH_ZOOM_JS);
    expect(document.querySelectorAll('meta[name="viewport"]').length).toBe(1);
  });
});
