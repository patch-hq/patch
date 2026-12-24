import { describe, expect, it } from 'vitest';
import { pairedToken, tokenInAddress } from './pairing.js';

async function run(offered: string | null, stored: string | null, answer: boolean) {
  const asked: boolean[] = [];
  const kept: string[] = [];
  const token = await pairedToken({
    offered,
    stored,
    confirm: async (replacing) => {
      asked.push(replacing);
      return answer;
    },
    keep: (t) => kept.push(t),
  });
  return { token, asked, kept };
}

describe('pairedToken', () => {
  it('keeps nothing from a link the person declines', async () => {
    expect(await run('new', null, false)).toEqual({ token: null, asked: [false], kept: [] });
    expect(await run('new', 'mine', false)).toEqual({ token: 'mine', asked: [true], kept: [] });
  });

  it('keeps the offered token once the person confirms', async () => {
    expect(await run('new', 'mine', true)).toEqual({ token: 'new', asked: [true], kept: ['new'] });
  });

  it('does not ask again for the token it already holds, or when none is offered', async () => {
    expect(await run('mine', 'mine', false)).toEqual({ token: 'mine', asked: [], kept: [] });
    expect(await run(null, 'mine', false)).toEqual({ token: 'mine', asked: [], kept: [] });
    expect(await run(null, null, false)).toEqual({ token: null, asked: [], kept: [] });
  });

  it('reads the token from the address', () => {
    expect(tokenInAddress('#token=x%20y')).toBe('x y');
    expect(tokenInAddress('')).toBeNull();
  });
});
