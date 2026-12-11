import { useLayoutStore } from '../stores/layoutStore.js';
// Every prompt Patch sends lives once, on the page for the feature it drives,
// previewed on one line, edited in place, with a way back to the default. The old Prompts
// address lands on the Agent page.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import {
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_MODEL,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
  DEFAULT_LINK_SUMMARY_PROMPT,
  DEFAULT_MANAGER_VOICE_PROMPT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  DEFAULT_MANAGER_PROMPT,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
} from '@patch/wire';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '@patch/wire/jobs';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { setActiveWs } from '../api/ws.js';
import { reportHost } from './presenceHelpers.js';
import {
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

const firstLine = (text: string): string => text.split('\n')[0]!;

const serve = () => {
  const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
  vi.stubGlobal('fetch', makeFetch({}, server.handler));
  return server;
};

describe('Settings prompts', () => {
  it('every prompt sits on its own page, previewed on one line', async () => {
    serve();
    const shown = async (id: string): Promise<string | null> =>
      (await screen.findByTestId(`prompt-${id}-shown`)).textContent;
    const pages: Array<[string, Array<[string, string]>]> = [
      [
        'agent',
        [
          ['question-expired', DEFAULT_QUESTION_EXPIRED_PROMPT],
          ['watch-check-in', DEFAULT_WATCH_CHECK_IN_PROMPT],
          ['job-autonomy', DEFAULT_JOB_AUTONOMY_PROMPT],
          ['link-summary', DEFAULT_LINK_SUMMARY_PROMPT],
        ],
      ],
      ['goals', [['goal-judge', 'None']]],
      [
        'manager',
        [
          ['manager', DEFAULT_MANAGER_PROMPT],
          ['manager-voice', DEFAULT_MANAGER_VOICE_PROMPT],
        ],
      ],
      [
        'meetings',
        [
          ['meeting-now', DEFAULT_MEETING_NOW_PROMPT],
          ['meeting-notes', DEFAULT_MEETING_NOTES_PROMPT],
          ['meeting-actions', DEFAULT_MEETING_ACTIONS_PROMPT],
        ],
      ],
    ];
    for (const [page, prompts] of pages) {
      const view = renderSettings(`/settings/${page}`);
      for (const [id, text] of prompts) {
        expect(await shown(id)).toBe(firstLine(text));
      }
      view.unmount();
      useLayoutStore.getState()._reset();
    }
  });

  it('the provider settings page holds the Claude Code layers', async () => {
    serve();
    renderSettings('/settings/provider-settings');
    expect(await screen.findByTestId('prompt-tools')).toBeTruthy();
    expect(screen.getByTestId('prompt-system-shown').textContent).toBe(
      "Claude Code's own system prompt.",
    );
  });

  it('an emptied tools guidance can be saved, and reads as Off', async () => {
    const server = serve();
    reportHost('d1', { harnessToolsPromptDefault: 'Use the patch tools.' });
    renderSettings('/settings/provider-settings');
    fireEvent.click(await screen.findByTestId('prompt-tools-edit'));
    fireEvent.change(screen.getByTestId('prompt-tools-text'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('prompt-tools-save'));
    await waitFor(() => expect(server.writes).toEqual([{ harnessToolsPrompt: '' }]));
  });

  it('writes the check-in interval, and ignores a value that is not a positive whole number', async () => {
    const server = serve();
    renderSettings('/settings/agent');
    const input = (await screen.findByTestId('watch-check-in-minutes')) as HTMLInputElement;
    expect(input.value).toBe('60');
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.change(input, { target: { value: '15' } });
    await waitFor(() => expect(server.writes).toEqual([{ watchCheckInMinutes: 15 }]));
  });

  it('edits in place seeded with the text in force, saves, then resets to the default', async () => {
    const server = serve();
    renderSettings('/settings/agent');
    fireEvent.click(await screen.findByTestId('prompt-watch-check-in-edit'));
    const box = screen.getByTestId('prompt-watch-check-in-text') as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_WATCH_CHECK_IN_PROMPT);
    expect(screen.queryByTestId('prompt-watch-check-in-reset')).toBeNull();
    fireEvent.change(box, { target: { value: 'Still alive, {description}?' } });
    fireEvent.click(screen.getByTestId('prompt-watch-check-in-save'));
    await waitFor(() =>
      expect(server.writes).toEqual([{ watchCheckInPrompt: 'Still alive, {description}?' }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId('prompt-watch-check-in-shown').textContent).toBe(
        'Still alive, {description}?',
      ),
    );
    fireEvent.click(screen.getByTestId('prompt-watch-check-in-edit'));
    fireEvent.click(screen.getByTestId('prompt-watch-check-in-reset'));
    await waitFor(() =>
      expect(server.writes[1]).toEqual({ watchCheckInPrompt: DEFAULT_WATCH_CHECK_IN_PROMPT }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('prompt-watch-check-in-shown').textContent).toBe(
        firstLine(DEFAULT_WATCH_CHECK_IN_PROMPT),
      ),
    );
  });

  it('cancelling an edit writes nothing', async () => {
    const server = serve();
    renderSettings('/settings/manager');
    fireEvent.click(await screen.findByTestId('prompt-manager-edit'));
    fireEvent.click(screen.getByTestId('prompt-manager-cancel'));
    expect(server.writes).toEqual([]);
    expect(screen.queryByTestId('prompt-manager-text')).toBeNull();
  });

  it('the Meetings page has the now, notes and actions prompts, editable', async () => {
    const server = serve();
    renderSettings('/settings/meetings');
    const group = await screen.findByTestId('settings-meeting-prompts');
    expect(group).toBeTruthy();
    const shown = (id: string) => screen.getByTestId(`prompt-${id}-shown`).textContent;
    expect(shown('meeting-now')).toBe(firstLine(DEFAULT_MEETING_NOW_PROMPT));
    expect(shown('meeting-notes')).toBe(firstLine(DEFAULT_MEETING_NOTES_PROMPT));
    expect(shown('meeting-actions')).toBe(firstLine(DEFAULT_MEETING_ACTIONS_PROMPT));
    fireEvent.click(screen.getByTestId('prompt-meeting-notes-edit'));
    fireEvent.change(screen.getByTestId('prompt-meeting-notes-text'), {
      target: { value: 'Terse.' },
    });
    fireEvent.click(screen.getByTestId('prompt-meeting-notes-save'));
    await waitFor(() => expect(server.writes).toEqual([{ meetingNotesPrompt: 'Terse.' }]));
  });

  it('disables Save for a blank or unchanged prompt draft', async () => {
    const server = serve();
    renderSettings('/settings/meetings');
    fireEvent.click(await screen.findByTestId('prompt-meeting-notes-edit'));
    const save = screen.getByTestId('prompt-meeting-notes-save') as HTMLButtonElement;
    const box = screen.getByTestId('prompt-meeting-notes-text');
    expect(save.disabled).toBe(true);
    fireEvent.change(box, { target: { value: '  ' } });
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    fireEvent.change(box, { target: { value: 'Terse.' } });
    expect(save.disabled).toBe(false);
    expect(server.writes).toEqual([]);
  });

  it('the Meetings page shows the models and interval, with no transcription model field, and writes the interval', async () => {
    const server = serve();
    renderSettings('/settings/meetings');
    const analysis = (await screen.findByTestId('meeting-analysis-model')) as HTMLSelectElement;
    expect(analysis.value).toBe(DEFAULT_MEETING_MODEL);
    expect((screen.getByTestId('meeting-cleanup-model') as HTMLSelectElement).value).toBe(
      DEFAULT_MEETING_MODEL,
    );
    expect(screen.queryByTestId('meeting-transcription-model')).toBeNull();
    fireEvent.change(screen.getByTestId('meeting-analyse-seconds'), { target: { value: '40' } });
    await waitFor(() => expect(server.writes).toContainEqual({ meetingAnalyseSeconds: 40 }));
    // Out of range is never sent.
    fireEvent.change(screen.getByTestId('meeting-analyse-seconds'), { target: { value: '2' } });
    expect(server.writes).not.toContainEqual({ meetingAnalyseSeconds: 2 });
    // The research pass: its own model, and a floor on how often it runs.
    expect((screen.getByTestId('meeting-research-model') as HTMLSelectElement).value).toBe(
      DEFAULT_MEETING_MODEL,
    );
    fireEvent.change(screen.getByTestId('meeting-research-seconds'), { target: { value: '120' } });
    await waitFor(() => expect(server.writes).toContainEqual({ meetingResearchSeconds: 120 }));
    fireEvent.change(screen.getByTestId('meeting-research-seconds'), { target: { value: '5' } });
    expect(server.writes).not.toContainEqual({ meetingResearchSeconds: 5 });
  });
});
