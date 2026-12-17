import { describe, expect, it } from 'vitest';
import { artifactRefOf } from '../src/artifact-ref.js';
import type { ArtifactTabRef } from '../src/events.js';

const card = { chatId: 'c1', artifactId: 'a1' };

describe('artifactRefOf', () => {
  it('returns the ref a card carries, whatever its url says', () => {
    const ref = { kind: 'view', chatId: 'c1', viewId: 'v9' } as const;
    expect(artifactRefOf({ ...card, url: '/somewhere/else', ref })).toBe(ref);
  });

  it.each<[string, ArtifactTabRef]>([
    ['/pads/p1', { kind: 'pad', padId: 'p1' }],
    ['/views/v1', { kind: 'view', chatId: 'c1', viewId: 'v1' }],
    ['/api/chats/c1/artifact/a1', { kind: 'artifact', chatId: 'c1', artifactId: 'a1' }],
    ['/api/chats/c1/artifact/a1?sig=s', { kind: 'artifact', chatId: 'c1', artifactId: 'a1' }],
  ])('reads a card stamped before refs from %s', (url, expected) => {
    expect(artifactRefOf({ ...card, url })).toEqual(expected);
  });

  it.each(['/somewhere/else', '/pads/', '/views/a/b', ''])('names nothing for %s', (url) => {
    expect(artifactRefOf({ ...card, url })).toBeUndefined();
  });
});
