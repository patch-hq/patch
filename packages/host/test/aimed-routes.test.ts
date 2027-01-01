import { describe, expect, it } from 'vitest';
import * as control from '@patch/wire/control';
import { AIMED } from '../src/control/kit.js';

describe('the routes whose input is aimed at a picture', () => {
  it('are exactly the screen and browser input routes', () => {
    const routes = (Object.values(control) as unknown[]).filter(
      (v): v is { path: string } =>
        typeof v === 'object' && v !== null && typeof (v as { path?: unknown }).path === 'string',
    );
    expect(routes.length).toBeGreaterThan(50);
    expect(
      routes
        .map((r) => r.path)
        .filter((p) => AIMED.test(p))
        .sort(),
    ).toEqual(
      [
        'screen/act',
        'screen/mouse',
        'screen/keys',
        'screen/type',
        'browser/click',
        'browser/mouse',
        'browser/key',
        'browser/type',
        'browser/fill_form',
        'browser/select',
        'browser/upload',
        'browser/interact',
        'browser/dialog',
      ]
        .map((p) => `/internal/${p}`)
        .sort(),
    );
  });
});
