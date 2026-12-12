// Settings → Prompts: the catalogue as a page. Groups, Edited/Default chips, search and the
// All/Edited filter, the editor with its slots, Compare with default, Save and Reset, the server's
// refusal shown under the prompt it names, the "not sent" marks, and the anchor a link lands on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { ErrorToasts } from '../components/ErrorToasts.js';
import { PromptsPage } from '../routes/settings/PromptsPage.js';
import { RequestedPromptProvider } from '../routes/settings/ui.js';
import { SettingsFrame } from './helpers/settingsFrame.js';
import {
  json,
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

const JUDGE = PROMPT_CATALOGUE.get('goal.judge.core');

beforeEach(() => {
  resetSettingsState();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const serve = () => {
  const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
  vi.stubGlobal('fetch', makeFetch({}, server.handler));
  return server;
};

const edit = async (id: string, text: string): Promise<void> => {
  fireEvent.click(await screen.findByTestId(`prompt-${id}-edit`));
  fireEvent.change(screen.getByTestId(`prompt-${id}-text`), { target: { value: text } });
};

describe('Settings → Prompts', () => {
  it('lists the catalogue by group, each prompt with a Default chip', async () => {
    serve();
    renderSettings('/settings/prompts');
    expect(await screen.findByTestId('settings-prompts-page')).toBeTruthy();
    expect(screen.getByTestId('prompts-group-Goal judge')).toBeTruthy();
    expect(screen.getByTestId('prompt-goal.judge.core-state').textContent).toBe('Default');
    expect(screen.getByTestId('prompt-goal.judge.core-shown').textContent).toBe(
      JUDGE.default.split('\n')[0],
    );
    expect(screen.getByTestId('prompts-filter-Edited').textContent).toBe('Edited 0');
  });

  it('a long group shows its first rows and the rest on request', async () => {
    serve();
    renderSettings('/settings/prompts');
    const rows = (): number =>
      screen.getByTestId('prompts-group-Patch tools').querySelectorAll('.set-row[id]').length;
    await screen.findByTestId('prompts-group-Patch tools');
    expect(rows()).toBe(3);
    fireEvent.click(screen.getByTestId('prompts-more-Patch tools'));
    expect(rows()).toBeGreaterThan(3);
  });

  it('edits, compares with the default, saves as one override, and shows it Edited', async () => {
    const server = serve();
    renderSettings('/settings/prompts');
    await edit('goal.judge.core', `${JUDGE.default}\nBe strict.`);
    // The slots the code fills in are shown under the text.
    expect(screen.getByTestId('prompt-goal.judge.core-slots').textContent).toContain('{tools}');
    fireEvent.click(screen.getByTestId('prompt-goal.judge.core-compare'));
    expect(
      screen.getByTestId('prompt-goal.judge.core-diff').querySelector('ins')?.textContent,
    ).toBe('\nBe strict.');
    fireEvent.click(screen.getByTestId('prompt-goal.judge.core-save'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]).toEqual({
      promptOverrides: {
        'goal.judge.core': {
          text: `${JUDGE.default}\nBe strict.`,
          baseHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          editedAt: expect.any(Number),
        },
      },
    });
    await waitFor(() =>
      expect(screen.getByTestId('prompt-goal.judge.core-state').textContent).toBe('Edited'),
    );
    expect(screen.getByTestId('prompts-filter-Edited').textContent).toBe('Edited 1');
  });

  it('Reset to default deletes the override', async () => {
    const server = serve();
    usePreferencesStore.setState({
      preferences: {
        ...usePreferencesStore.getState().preferences,
        promptOverrides: {
          'goal.judge.core': { text: 'Mine {goals}', baseHash: 'x', editedAt: 1 },
        },
      },
    });
    renderSettings('/settings/prompts');
    fireEvent.click(await screen.findByTestId('prompt-goal.judge.core-edit'));
    fireEvent.click(screen.getByTestId('prompt-goal.judge.core-reset'));
    await waitFor(() =>
      expect(server.writes).toEqual([{ promptOverrides: { 'goal.judge.core': null } }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId('prompt-goal.judge.core-state').textContent).toBe('Default'),
    );
  });

  it('the server’s refusal is shown under the prompt it names, and the editor stays open', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (url, init) =>
        url.includes('/api/settings') && init?.method === 'PATCH'
          ? json(
              {
                error: 'invalid_prompt',
                message: 'A prompt was not saved: goal.judge.core: it must keep {goals}',
              },
              400,
            )
          : null,
      ),
    );
    renderSettings('/settings/prompts');
    await edit('goal.judge.core', 'No slots at all');
    fireEvent.click(screen.getByTestId('prompt-goal.judge.core-save'));
    expect((await screen.findByTestId('prompt-goal.judge.core-problem')).textContent).toBe(
      'it must keep {goals}',
    );
    expect(screen.getByTestId('prompt-goal.judge.core-text')).toBeTruthy();
    expect(screen.getByTestId('prompt-goal.judge.core-state').textContent).toBe('Default');
  });

  it('Save is off for an unchanged or emptied text, and Cancel writes nothing', async () => {
    const server = serve();
    renderSettings('/settings/prompts');
    fireEvent.click(await screen.findByTestId('prompt-goal.judge.core-edit'));
    const save = screen.getByTestId('prompt-goal.judge.core-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('prompt-goal.judge.core-text'), { target: { value: ' ' } });
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('prompt-goal.judge.core-cancel'));
    expect(screen.queryByTestId('prompt-goal.judge.core-text')).toBeNull();
    expect(server.writes).toEqual([]);
  });

  it('a prompt that may be empty can be saved empty', async () => {
    const server = serve();
    renderSettings('/settings/prompts');
    fireEvent.click(await screen.findByTestId('prompts-more-Chat agent'));
    await edit('agent.tools-guidance', '');
    fireEvent.click(screen.getByTestId('prompt-agent.tools-guidance-save'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
  });

  it('search and the Edited filter narrow the page', async () => {
    serve();
    usePreferencesStore.setState({
      preferences: {
        ...usePreferencesStore.getState().preferences,
        promptOverrides: { 'note.goal-set': { text: 'Goal: {goal}', baseHash: 'x', editedAt: 1 } },
      },
    });
    renderSettings('/settings/prompts');
    await screen.findByTestId('settings-prompts-page');
    fireEvent.click(screen.getByTestId('prompts-filter-Edited'));
    expect(screen.getByTestId('prompt-note.goal-set')).toBeTruthy();
    expect(screen.queryByTestId('prompt-goal.judge.core')).toBeNull();
    fireEvent.click(screen.getByTestId('prompts-filter-All'));
    fireEvent.change(screen.getByTestId('prompts-search'), { target: { value: 'appeal' } });
    expect(screen.getByTestId('prompt-goal.judge.appeal')).toBeTruthy();
    expect(screen.queryByTestId('prompt-goal.judge.core')).toBeNull();
    fireEvent.change(screen.getByTestId('prompts-search'), { target: { value: 'qqqqqqqq' } });
    expect(screen.getByTestId('prompts-none')).toBeTruthy();
  });

  it('marks what is not sent to a provider', async () => {
    serve();
    renderSettings('/settings/prompts');
    fireEvent.click(await screen.findByTestId('prompts-more-Chat agent'));
    const chip = screen.getAllByTestId('prompt-agent.tools-guidance-not-sent')[0]!;
    expect(chip.textContent).toBe('Not sent to ACP agent');
    expect(screen.queryByTestId('prompt-note.goal-set-not-sent')).toBeNull();
  });

  it('says when the default has changed since the edit', async () => {
    serve();
    usePreferencesStore.setState({
      preferences: {
        ...usePreferencesStore.getState().preferences,
        promptOverrides: {
          'note.goal-set': { text: 'Goal: {goal}', baseHash: 'old', editedAt: 1 },
        },
      },
    });
    renderSettings('/settings/prompts');
    await screen.findByTestId('settings-prompts-page');
    fireEvent.click(screen.getByTestId('prompts-more-Notes added to a chat'));
    expect(await screen.findByTestId('prompt-note.goal-set-moved')).toBeTruthy();
  });

  it('a tool is one row: its description and each parameter in the same editor', async () => {
    const server = serve();
    renderSettings('/settings/prompts');
    fireEvent.change(await screen.findByTestId('prompts-search'), {
      target: { value: 'patch_peek' },
    });
    fireEvent.click(screen.getByTestId('prompt-tool.patch_peek-edit'));
    const params = PROMPT_CATALOGUE.all.filter((e) => e.id.startsWith('tool.patch_peek.'));
    expect(params.length).toBeGreaterThan(0);
    for (const p of params) expect(screen.getByTestId(`prompt-${p.id}-text`)).toBeTruthy();
    fireEvent.change(screen.getByTestId('prompt-tool.patch_peek-text'), {
      target: { value: 'My peek.' },
    });
    fireEvent.click(screen.getByTestId('prompt-tool.patch_peek-save'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    // Only what changed is written.
    expect(Object.keys((server.writes[0] as { promptOverrides: object }).promptOverrides)).toEqual([
      'tool.patch_peek',
    ]);
  });

  it('a link lands on its entry, even inside a collapsed group, and on a tool’s parameter’s row', async () => {
    serve();
    const target = PROMPT_CATALOGUE.all.find((e) => /^tool\.patch_[a-z_]+\.\w+$/.test(e.id))!;
    const row = target.id.split('.').slice(0, 2).join('.');
    render(
      <SettingsFrame>
        <RequestedPromptProvider value={target.id}>
          <PromptsPage />
        </RequestedPromptProvider>
        <ErrorToasts />
      </SettingsFrame>,
    );
    const el = await screen.findByTestId(`prompt-${row}`);
    expect(el.getAttribute('aria-current')).toBe('location');
    expect(el.id).toBe(row);
    await act(async () => {});
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});
