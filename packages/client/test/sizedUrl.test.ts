import { describe, expect, it } from 'vitest';
import { sizedUrl } from '../src/lib/mediaLinks.js';

const PATH = '/api/chats/c/artifact/a';

describe('sizedUrl', () => {
  it.each([
    [360, 3, 1440],
    [360, 1, 480],
    [351, 2.625, 960],
    [800, 3, 2048],
    [100, 0.5, 320],
  ])('asks for %d at density %d as %d pixels', (width, density, w) => {
    expect(sizedUrl(PATH, width, density)).toBe(`${PATH}?w=${w}`);
  });

  it('keeps what else the address asks for', () => {
    expect(sizedUrl(`${PATH}?sig=x`, 480, 1)).toBe(`${PATH}?sig=x&w=480`);
  });

  it.each(['data:image/png;base64,AAAA', 'blob:http://x/1', 'file:///a.png', '/api/padx/p/t.png'])(
    'leaves %s as it is',
    (address) => expect(sizedUrl(address, 480, 1)).toBe(address),
  );
});
