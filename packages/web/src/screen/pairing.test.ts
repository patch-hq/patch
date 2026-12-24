import { describe, expect, it } from 'vitest';
import { pairedToken, tokenInAddress } from './pairing.js';

/** A token for the screen `id`; `sig` tells two tokens for one screen apart. */
const tokenFor = (id: string, sig = 'a') =>
  `h.${btoa(JSON.stringify({ surface_id: id, surface_kind: 'screen' }))}.${sig}`;
const mine = tokenFor('kitchen');
const other = tokenFor('hall');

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
    expect(await run(other, null, false)).toEqual({ token: null, asked: [false], kept: [] });
    expect(await run(other, mine, false)).toEqual({ token: mine, asked: [true], kept: [] });
  });

  it('keeps the offered token once the person confirms', async () => {
    expect(await run(other, mine, true)).toEqual({ token: other, asked: [true], kept: [other] });
  });

  it('does not ask again for the token it already holds, or when none is offered', async () => {
    expect(await run(mine, mine, false)).toEqual({ token: mine, asked: [], kept: [] });
    expect(await run(null, mine, false)).toEqual({ token: mine, asked: [], kept: [] });
    expect(await run(null, null, false)).toEqual({ token: null, asked: [], kept: [] });
  });

  it('keeps its own token, unasked, when the address carries another for the same screen', async () => {
    const renewed = tokenFor('kitchen', 'b');
    expect(await run(mine, renewed, true)).toEqual({ token: renewed, asked: [], kept: [] });
  });

  it('asks before replacing a stored token that cannot be read', async () => {
    expect(await run(mine, 'broken', false)).toEqual({ token: 'broken', asked: [true], kept: [] });
  });

  it('reads the token from the address', () => {
    expect(tokenInAddress('#token=x%20y')).toBe('x y');
    expect(tokenInAddress('')).toBeNull();
  });
});
