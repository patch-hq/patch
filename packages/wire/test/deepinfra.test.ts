import { describe, expect, it } from 'vitest';
import { deepinfraModelLabel, deepinfraVoicesFor, modelPriceText } from '../src/deepinfra.js';

describe('modelPriceText', () => {
  it('reads speech by the million characters and hearing by the minute', () => {
    expect(modelPriceText({ per: 'character', usd: 0.99 / 1_000_000 })).toBe(
      '$0.99 per 1M characters',
    );
    expect(modelPriceText({ per: 'character', usd: 25 / 1_000_000 })).toBe('$25 per 1M characters');
    expect(modelPriceText({ per: 'second', usd: 0.00333 / 100 })).toBe('$0.002 per minute');
  });

  it('says Free for a model priced at nothing and unknown for one with no price', () => {
    expect(modelPriceText({ per: 'character', usd: 0 })).toBe('Free');
    expect(modelPriceText(undefined)).toBe('Price unknown');
  });
});

describe('deepinfraVoicesFor', () => {
  it('gives a known model its own voices and any other the default and the cloned ones', () => {
    expect(deepinfraVoicesFor('canopylabs/orpheus-3b-0.1-ft', ['c1'])).toContain('tara');
    expect(deepinfraVoicesFor('canopylabs/orpheus-3b-0.1-ft', ['c1'])).not.toContain('c1');
    expect(deepinfraVoicesFor('Qwen/Qwen3-TTS', ['c1'])).toEqual(['default', 'c1']);
  });
});

describe('deepinfraModelLabel', () => {
  it('names a model with what it costs, free or unknown included', () => {
    const entry = {
      modelPrices: {
        a: { per: 'character' as const, usd: 0 },
        b: { per: 'character' as const, usd: 1 / 1_000_000 },
      },
    };
    expect(deepinfraModelLabel(entry, 'a')).toBe('a · Free');
    expect(deepinfraModelLabel(entry, 'b')).toBe('b · $1 per 1M characters');
    expect(deepinfraModelLabel(entry, 'c')).toBe('c · Price unknown');
    expect(deepinfraModelLabel(undefined, 'c')).toBe('c · Price unknown');
  });
});
