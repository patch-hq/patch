// A Patch tool's prompt on the mobile Tools page (spec/06 § Tool prompts): the description the
// model reads is edited in Settings → Prompts with its parameters, so the tool row links there,
// and says when it has been edited.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { ToolsList } from '../src/components/ToolsList';
import { useSettingsStore } from '../src/stores/settingsStore';
import { renderRN, findHost, queryHost, byTestId, actAsync } from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { seedSettings, settingsFixture } from './testUtils/settingsFixtures';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
vi.mock('../src/api/rest', () => ({ api: { settings: vi.fn(), setPreferences: vi.fn() } }));

const get = (r: ReturnType<typeof renderRN>, id: string) => findHost(r.root, byTestId(id));
const query = (r: ReturnType<typeof renderRN>, id: string) => queryHost(r.root, byTestId(id));

beforeEach(() => {
  __resetRouterMock();
  useSettingsStore.getState()._reset();
  seedSettings();
});

describe('ToolsList — a Patch tool prompt', () => {
  it('links to the tool in Prompts, with no editor of its own', async () => {
    expect(PROMPT_CATALOGUE.has('tool.patch_peek')).toBe(true);
    const r = renderRN(<ToolsList chatId="c1" />);
    expect(query(r, 'tool-prompt-input-patch_peek')).toBeNull();
    await actAsync(() => get(r, 'tool-prompt-edit-patch_peek').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: 'tool.patch_peek' },
    });
  });

  it('says Edited once the tool prompt has been edited', () => {
    expect(query(renderRN(<ToolsList chatId="c1" />), 'tool-prompt-edited-patch_peek')).toBeNull();
    seedSettings({
      preferences: {
        ...settingsFixture().preferences,
        promptOverrides: { 'tool.patch_peek': { text: 'Mine.', baseHash: 'x', editedAt: 1 } },
      },
    });
    expect(
      query(renderRN(<ToolsList chatId="c1" />), 'tool-prompt-edited-patch_peek'),
    ).not.toBeNull();
  });

  it('offers no link on a built-in tool, nor on a tool that has no prompt', () => {
    const r = renderRN(<ToolsList chatId="c1" />);
    expect(query(r, 'tool-prompt-edit-Bash')).toBeNull();
    expect(PROMPT_CATALOGUE.has('tool.Bash')).toBe(false);
  });
});
