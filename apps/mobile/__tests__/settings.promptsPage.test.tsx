// Settings → Prompts on the phone: every prompt Patch gives an AI, grouped, searchable, with an
// editor that shows the slots the code fills in, a word diff against the default, Reset, and the
// server's refusal inline. An edit is one stored override per prompt id in the shared settings.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { PromptsPage } from '../src/components/settings/PromptsPage';
import { hashText, notSentTo, promptRows, rowEdited } from '../src/lib/prompts';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __resetRouterMock } from './stubs/expo-router';
import { __setLocalSearchParams } from './stubs/expo-router';
import { useSettingsStore } from '../src/stores/settingsStore';
import { resetHosts, seedSettings, settingsFixture } from './testUtils/settingsFixtures';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
vi.mock('../src/api/rest', () => ({ api: { settings: vi.fn(), setPreferences: vi.fn() } }));

const ID = 'agent.watch-check-in';
const OTHER = 'job.autonomy';
const entry = PROMPT_CATALOGUE.get(ID);

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
function mount(): R {
  const r = renderRN(<PromptsPage />);
  mounted.push(r);
  return r;
}
const get = (r: R, id: string): ReturnType<typeof findHost> => findHost(r.root, byTestId(id));
const query = (r: R, id: string): ReturnType<typeof queryHost> => queryHost(r.root, byTestId(id));
const typeSearch = (r: R, text: string): Promise<void> =>
  actAsync(() => get(r, 'prompts-search').props.onChangeText(text));

/** The server's answer to a save: the overrides merged by id, null deleting. */
function serverMerges(): void {
  vi.mocked(api.setPreferences).mockImplementation(async (patch) => {
    const merged = { ...useSettingsStore.getState().data!.preferences.promptOverrides };
    for (const [id, o] of Object.entries(patch.promptOverrides ?? {})) {
      if (o === null) delete merged[id];
      else merged[id] = o;
    }
    return { preferences: { ...settingsFixture().preferences, promptOverrides: merged } };
  });
}

const override = (id: string, text: string) => ({
  [id]: { text, baseHash: hashText(PROMPT_CATALOGUE.get(id).default), editedAt: 1 },
});

beforeEach(() => {
  __resetRouterMock();
  __setLocalSearchParams({});
  useSettingsStore.getState()._reset();
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences).mockReset();
  serverMerges();
  resetHosts();
  seedSettings();
});

afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted by the test
    }
  }
});

describe('Settings → Prompts', () => {
  it('lists the catalogue in groups, with a count on each filter', async () => {
    const r = mount();
    await flush();
    const rows = promptRows();
    expect(get(r, 'prompts-filter-All')).toBeTruthy();
    expect(textOf(get(r, 'prompts-filter-All'))).toBe(`All ${rows.length}`);
    expect(textOf(get(r, 'prompts-filter-Edited'))).toBe('Edited 0');
    const groups = new Set(rows.map((x) => x.group));
    for (const g of groups) expect(get(r, `prompts-group-${g}`)).toBeTruthy();
  });

  it('search narrows the rows by title, and says so when nothing matches', async () => {
    const r = mount();
    await flush();
    await typeSearch(r, entry.title);
    expect(get(r, `prompt-${ID}`)).toBeTruthy();
    expect(query(r, `prompt-${OTHER}`)).toBeNull();
    await typeSearch(r, 'zzz no such prompt zzz');
    expect(get(r, 'prompts-none')).toBeTruthy();
  });

  it('Edited shows only the edited prompts, and counts them', async () => {
    seedSettings({
      preferences: { ...settingsFixture().preferences, promptOverrides: override(ID, 'Mine.') },
    });
    const r = mount();
    await flush();
    expect(textOf(get(r, 'prompts-filter-Edited'))).toBe('Edited 1');
    await actAsync(() => get(r, 'prompts-filter-Edited').props.onPress());
    expect(textOf(get(r, `prompt-${ID}-state`))).toBe('Edited');
    expect(query(r, `prompt-${OTHER}`)).toBeNull();
  });

  it('marks each prompt Default or Edited, with its first line', async () => {
    seedSettings({
      preferences: {
        ...settingsFixture().preferences,
        promptOverrides: override(ID, 'Mine.\nSecond line.'),
      },
    });
    const r = mount();
    await flush();
    await typeSearch(r, entry.title);
    expect(textOf(get(r, `prompt-${ID}-state`))).toBe('Edited');
    expect(textOf(get(r, `prompt-${ID}-shown`))).toBe('Mine.');
  });

  it('marks a prompt a provider does not get', async () => {
    const row = promptRows().find((x) => x.entries.some((e) => notSentTo(e).length > 0))!;
    const name = notSentTo(row.entries.find((e) => notSentTo(e).length > 0)!)[0]!;
    const r = mount();
    await flush();
    await typeSearch(r, row.title);
    const mark = query(r, `prompt-${row.id}-not-sent-${name}`);
    expect(mark).not.toBeNull();
    expect(textOf(mark!)).toBe(`Not sent to ${name}`);
  });

  it('shows the prompt a link points at first', async () => {
    __setLocalSearchParams({ prompt: OTHER });
    const r = mount();
    await flush();
    const top = get(r, 'prompts-linked');
    expect(findHost(top, byTestId(`prompt-${OTHER}`))).toBeTruthy();
  });
});

describe('the prompt editor', () => {
  async function openEditor(r: R, id = ID): Promise<void> {
    await typeSearch(r, PROMPT_CATALOGUE.get(id).title);
    await actAsync(() => get(r, `prompt-${id}-edit`).props.onPress());
  }

  it('opens on the text in force, with the slots the code fills in', async () => {
    const r = mount();
    await flush();
    await openEditor(r);
    expect(get(r, `prompt-${ID}-text`).props.value).toBe(entry.default);
    expect(get(r, `prompt-${ID}-save`).props.disabled).toBe(true);
    expect(get(r, `prompt-${ID}-slots`)).toBeTruthy();
    expect(textOf(get(r, `prompt-${ID}-slots`))).toContain(`{${entry.slots[0]!.name}}`);
  });

  it('Save writes one override with the hash of the default it was made against', async () => {
    const r = mount();
    await flush();
    await openEditor(r);
    await actAsync(() => get(r, `prompt-${ID}-text`).props.onChangeText('Still alive?'));
    await actAsync(async () => {
      get(r, `prompt-${ID}-save`).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      promptOverrides: {
        [ID]: {
          text: 'Still alive?',
          baseHash: hashText(entry.default),
          editedAt: expect.any(Number),
        },
      },
    });
    // The editor closes on the committed answer, and the row now reads Edited.
    expect(query(r, `prompt-${ID}-text`)).toBeNull();
    expect(textOf(get(r, `prompt-${ID}-state`))).toBe('Edited');
  });

  it('saving the default text deletes the override', async () => {
    seedSettings({
      preferences: { ...settingsFixture().preferences, promptOverrides: override(ID, 'Mine.') },
    });
    const r = mount();
    await flush();
    await openEditor(r);
    await actAsync(() => get(r, `prompt-${ID}-text`).props.onChangeText(entry.default));
    await actAsync(async () => {
      get(r, `prompt-${ID}-save`).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ promptOverrides: { [ID]: null } });
  });

  it('Reset to default deletes an edit, and is offered only when there is one', async () => {
    const r = mount();
    await flush();
    await openEditor(r);
    expect(query(r, `prompt-${ID}-reset`)).toBeNull();

    seedSettings({
      preferences: { ...settingsFixture().preferences, promptOverrides: override(ID, 'Mine.') },
    });
    const r2 = mount();
    await flush();
    await openEditor(r2);
    await actAsync(async () => {
      get(r2, `prompt-${ID}-reset`).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ promptOverrides: { [ID]: null } });
    expect(rowEdited(promptRows().find((x) => x.id === ID)!, {})).toBe(false);
  });

  it('Compare with default shows what the edit removes and adds', async () => {
    const r = mount();
    await flush();
    await openEditor(r);
    await actAsync(() => get(r, `prompt-${ID}-compare`).props.onPress());
    expect(textOf(get(r, `prompt-${ID}-diff`))).toBe('Same as the default');
    await actAsync(() => get(r, `prompt-${ID}-text`).props.onChangeText('Brand new words'));
    // Words of the default are struck and the new ones added, in one run of text.
    const diff = textOf(get(r, `prompt-${ID}-diff`));
    expect(diff).not.toBe('Same as the default');
    expect(diff).toContain('Brand');
    expect(diff).toContain('Background');
  });

  it('refuses to save blank text on a prompt that cannot be empty', async () => {
    const r = mount();
    await flush();
    await openEditor(r);
    await actAsync(() => get(r, `prompt-${ID}-text`).props.onChangeText('   '));
    expect(get(r, `prompt-${ID}-save`).props.disabled).toBe(true);
  });

  it("shows the server's invalid_prompt refusal under the text, and the editor stays", async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(
      Object.assign(new Error('HTTP 400'), {
        body: {
          error: 'invalid_prompt',
          message: `A prompt was not saved: ${ID}: {nope} is not a slot of this prompt`,
        },
      }),
    );
    const r = mount();
    await flush();
    await openEditor(r);
    await actAsync(() => get(r, `prompt-${ID}-text`).props.onChangeText('Hello {nope}'));
    await actAsync(async () => {
      get(r, `prompt-${ID}-save`).props.onPress();
      await flush();
    });
    expect(textOf(get(r, `prompt-${ID}-problem`))).toBe('{nope} is not a slot of this prompt');
    expect(get(r, `prompt-${ID}-text`).props.value).toBe('Hello {nope}');
  });
});
