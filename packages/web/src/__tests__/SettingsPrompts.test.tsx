import { usePresenceStore, requirePreferences } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
// Every prompt Patch sends is previewed on the page for the feature it drives, with a link to its
// entry in Settings → Prompts, where it is edited (PromptsPage.test.tsx).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import {
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_MODEL,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
  DEFAULT_MANAGER_VOICE_PROMPT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  DEFAULT_MANAGER_PROMPT,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
} from '@patch/wire';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '@patch/wire/jobs';
import { setActiveWs } from '../api/ws.js';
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

const serve = () => {
  const server = preferencesServer(() => ({ ...requirePreferences() }));
  vi.stubGlobal('fetch', makeFetch({}, server.handler));
  return server;
};

describe('Settings prompts', () => {
  it('every prompt sits on its own page, previewed (clamped by CSS)', async () => {
    serve();
    const shown = async (id: string): Promise<string | null> =>
      (await screen.findByTestId(`prompt-${id}-shown`)).textContent;
    const pages: Array<[string, Array<[string, string]>]> = [
      [
        'agent',
        [
          ['agent.question-expired', DEFAULT_QUESTION_EXPIRED_PROMPT],
          ['agent.watch-check-in', DEFAULT_WATCH_CHECK_IN_PROMPT],
        ],
      ],
      ['jobs', [['job.autonomy', DEFAULT_JOB_AUTONOMY_PROMPT]]],
      ['goals', [['goal.judge.guidance', 'None']]],
      [
        'manager',
        [
          ['agent.manager-prompt', DEFAULT_MANAGER_PROMPT],
          ['voice.manager.prompt', DEFAULT_MANAGER_VOICE_PROMPT],
        ],
      ],
      [
        'meetings',
        [
          ['meeting.now', DEFAULT_MEETING_NOW_PROMPT],
          ['meeting.notes', DEFAULT_MEETING_NOTES_PROMPT],
          ['meeting.actions', DEFAULT_MEETING_ACTIONS_PROMPT],
        ],
      ],
    ];
    for (const [page, prompts] of pages) {
      const view = renderSettings(`/settings/${page}`);
      for (const [id, text] of prompts) {
        expect(await shown(id)).toBe(text);
      }
      view.unmount();
      useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    }
  });

  it('the provider settings page holds the Claude Code layers', async () => {
    serve();
    renderSettings('/settings/provider-settings');
    expect(await screen.findByTestId('prompt-agent.tools-guidance')).toBeTruthy();
    expect(screen.getByTestId('prompt-agent.system-prompt-shown').textContent).toBe(
      "Claude Code's own system prompt.",
    );
  });

  it('writes the check-in interval, and ignores a value that is not a positive whole number', async () => {
    const server = serve();
    renderSettings('/settings/agent');
    const input = (await screen.findByTestId('watch-check-in-minutes')) as HTMLInputElement;
    expect(input.value).toBe('60');
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.blur(input);
    expect(server.writes).toEqual([]);
    fireEvent.change(input, { target: { value: '15' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(server.writes).toEqual([{ watchCheckInMinutes: 15 }]));
  });

  it('the Meetings page has the now, notes and actions prompts, linked', async () => {
    serve();
    renderSettings('/settings/meetings');
    const group = await screen.findByTestId('settings-meetings');
    expect(group).toBeTruthy();
    const shown = (id: string) => screen.getByTestId(`prompt-${id}-shown`).textContent;
    expect(shown('meeting.now')).toBe(DEFAULT_MEETING_NOW_PROMPT);
    expect(shown('meeting.notes')).toBe(DEFAULT_MEETING_NOTES_PROMPT);
    expect(shown('meeting.actions')).toBe(DEFAULT_MEETING_ACTIONS_PROMPT);
    // Each links to its entry; the editing is on the Prompts page.
    expect(screen.getByTestId('prompt-meeting.notes-open').getAttribute('href')).toBe(
      '/app/settings/prompts?prompt=meeting.notes',
    );
    expect(screen.queryByTestId('prompt-meeting.notes-edit')).toBeNull();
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
    fireEvent.blur(screen.getByTestId('meeting-analyse-seconds'));
    await waitFor(() => expect(server.writes).toContainEqual({ meetingAnalyseSeconds: 40 }));
    // Out of range is never sent.
    fireEvent.change(screen.getByTestId('meeting-analyse-seconds'), { target: { value: '2' } });
    fireEvent.blur(screen.getByTestId('meeting-analyse-seconds'));
    expect(server.writes).not.toContainEqual({ meetingAnalyseSeconds: 2 });
    // The research pass: its own model, and a floor on how often it runs.
    expect((screen.getByTestId('meeting-research-model') as HTMLSelectElement).value).toBe(
      DEFAULT_MEETING_MODEL,
    );
    fireEvent.change(screen.getByTestId('meeting-research-seconds'), { target: { value: '120' } });
    fireEvent.blur(screen.getByTestId('meeting-research-seconds'));
    await waitFor(() => expect(server.writes).toContainEqual({ meetingResearchSeconds: 120 }));
    fireEvent.change(screen.getByTestId('meeting-research-seconds'), { target: { value: '5' } });
    fireEvent.blur(screen.getByTestId('meeting-research-seconds'));
    expect(server.writes).not.toContainEqual({ meetingResearchSeconds: 5 });
  });
});
