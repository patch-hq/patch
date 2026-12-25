import { describe, expect, it } from 'vitest';
import { GENERATED_TOOL_PROMPTS, patchToolId } from '@patch/wire';
import { TOOL_CATALOG } from '../src/index.js';

describe('TOOL_CATALOG', () => {
  it('lists native tools first, then every tool the Patch server registers', () => {
    const categories = TOOL_CATALOG.map((t) => t.category);
    expect(categories.lastIndexOf('native')).toBeLessThan(categories.indexOf('patch'));
    const patch = TOOL_CATALOG.filter((t) => t.category === 'patch').map((t) => t.name);
    expect(patch).toEqual(GENERATED_TOOL_PROMPTS.patch.map((t) => patchToolId(t.name)));
  });
});
