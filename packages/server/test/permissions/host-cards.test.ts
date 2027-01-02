import { describe, expect, it } from 'vitest';
import { HostCards } from '../../src/permissions/host-cards.js';

describe('the cards a host holds', () => {
  it('are known from when the host shows one until it settles it', () => {
    const cards = new HostCards();
    cards.shown('h1', 'r1', 'c1', 'folder.trust');
    expect(cards.requestOf('r1')).toBe('folder.trust');
    cards.settled('r1');
    expect(cards.knows('r1')).toBe(false);
  });

  it('are all forgotten when their host goes, which the host shows again when it is back', () => {
    const cards = new HostCards();
    cards.shown('h1', 'r1', 'c1', 'folder.trust');
    cards.shown('h2', 'r2', 'c2', 'screen.use');
    cards.forgetHost('h1');
    expect(cards.knows('r1')).toBe(false);
    expect(cards.requestOf('r2')).toBe('screen.use');
  });
});
