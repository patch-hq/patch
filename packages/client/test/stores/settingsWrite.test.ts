import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  api,
  configureClient,
  problemText,
  savePrompts,
  saveSettings,
  usePreferencesStore,
  writeShared,
  type SharedState,
} from '../../src/index.js';
import { memory, platformBase, toasts } from '../memory.js';

const setPreferences = vi.spyOn(api, 'setPreferences');

const committed = (addressWord: string): SharedState =>
  ({
    version: 1,
    settings: { ...DEFAULT_SHARED_SETTINGS, addressWord },
    secrets: {},
    hosts: [],
  }) as never;

beforeEach(() => {
  configureClient(platformBase);
  usePreferencesStore.getState().forget();
  memory.clear();
  toasts.reset();
  vi.clearAllMocks();
});

describe('saveSettings', () => {
  it('settles on the committed settings and says nothing', async () => {
    setPreferences.mockResolvedValueOnce({ preferences: committed('hey').settings } as never);
    expect(await saveSettings('Address word', { addressWord: 'hey' })).toBe(true);
    expect(usePreferencesStore.getState().preferences?.addressWord).toBe('hey');
    expect(toasts.errors).toEqual([]);
  });

  it('reports a refusal through the toast port, led by the setting’s name, and returns false', async () => {
    setPreferences.mockRejectedValueOnce(
      Object.assign(new Error('no'), { body: { message: 'Too long' } }),
    );
    expect(await saveSettings('Address word', { addressWord: 'x' })).toBe(false);
    expect(toasts.errors).toEqual([
      {
        title: expect.objectContaining({ text: 'Couldn’t save settings' }),
        opts: { detail: 'Address word: Too long' },
      },
    ]);
  });

  it('a write the server did not commit as asked is a refusal', async () => {
    setPreferences.mockResolvedValueOnce({ preferences: committed('other').settings } as never);
    expect(await saveSettings('Address word', { addressWord: 'hey' })).toBe(false);
    expect(toasts.errors[0]!.opts!.detail).toBe(
      'Address word: the server did not save addressWord',
    );
  });
});

describe('writeShared', () => {
  it('names a known verb in the title and leaves the detail as the server’s sentence', async () => {
    expect(await writeShared('sign out', () => Promise.reject(new Error('boom')))).toBe(false);
    expect(toasts.errors).toEqual([
      {
        title: expect.objectContaining({ text: expect.stringContaining('ign out') }),
        opts: { detail: 'boom' },
      },
    ]);
  });

  it('applies the committed state', async () => {
    expect(await writeShared('x', async () => committed('hi'))).toBe(true);
    expect(usePreferencesStore.getState().preferences?.addressWord).toBe('hi');
  });
});

describe('savePrompts', () => {
  const withPrompt = (text: string) =>
    ({
      preferences: {
        ...DEFAULT_SHARED_SETTINGS,
        promptOverrides: { 'agent.system-prompt': { text } },
      },
    }) as never;

  it('settles quietly when the server commits the prompt', async () => {
    setPreferences.mockResolvedValueOnce(withPrompt('hi'));
    expect(await savePrompts({ 'agent.system-prompt': { text: 'hi' } as never })).toEqual({
      ok: true,
    });
    expect(toasts.errors).toEqual([]);
  });

  it('returns an invalid_prompt refusal by prompt, without a toast', async () => {
    setPreferences.mockRejectedValueOnce(
      Object.assign(new Error('no'), {
        body: {
          error: 'invalid_prompt',
          message: 'A prompt was not saved: agent.system-prompt: Too long; Something else',
        },
      }),
    );
    const got = await savePrompts({ 'agent.system-prompt': { text: 'x' } as never });
    expect(got).toEqual({
      ok: false,
      byId: new Map([['agent.system-prompt', ['Too long']]]),
      rest: ['Something else'],
    });
    expect(toasts.errors).toEqual([]);
  });

  it('reports any other failure like every settings write', async () => {
    setPreferences.mockRejectedValueOnce(new Error('offline'));
    const got = await savePrompts({ 'agent.system-prompt': { text: 'x' } as never });
    expect(got).toEqual({ ok: false, byId: new Map(), rest: ['offline'] });
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('problemText', () => {
  it('says a thrown non-error as text', () => {
    expect(problemText('plain')).toBe('plain');
  });
});
