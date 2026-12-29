// The question card's free-text box dictates: words land in the answer, and Send waits for them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { usePresenceStore, type ChatEventEntry } from '@patch/client';
import { api } from '../api/rest.js';
import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import { QuestionCard } from '../components/QuestionCard.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useQuestionDraftStore } from '../stores/questionDraftStore.js';
import { reportAccount } from './presenceHelpers.js';

const recorder = vi.hoisted(() => ({ stop: vi.fn(), cancel: vi.fn() }));
vi.mock('../lib/voiceRecorder.js', async (orig) => ({
  ...(await orig<typeof import('../lib/voiceRecorder.js')>()),
  startRecording: async () => ({ onLevel: () => {}, onPcm: () => {}, ...recorder }),
}));
const preview = vi.hoisted(() => ({ say: (_text: string): void => {} }));
vi.mock('../lib/dictationPreview.js', () => ({
  startDictationPreview: (_chat: string, cb: { onPartial(t: string): void }) => {
    preview.say = cb.onPartial;
    return { push: () => {}, stop: () => {}, finish: async () => 'a beta channel' };
  },
}));

const entry: ChatEventEntry = {
  seq: 1,
  kind: 'permission',
  tool: 'AskUserQuestion',
  requestId: 'req-1',
  toolArgs: {
    questions: [
      {
        header: 'Channel',
        question: 'Which?',
        multiSelect: false,
        options: [
          { label: 'Stable', description: '' },
          { label: 'Development', description: '' },
        ],
      },
    ],
  },
};

const onAnswer = vi.fn();
const box = () => screen.getByTestId('question-other-input') as HTMLTextAreaElement;
const phase = () => useDictationSessionStore.getState().session?.phase;

async function dictate(): Promise<void> {
  const mic = screen.getByTestId('question-other-mic');
  fireEvent.mouseDown(mic, { button: 0 });
  fireEvent.mouseUp(mic, { button: 0 });
  await waitFor(() => expect(phase()).toBe('listening'));
}

beforeEach(() => {
  onAnswer.mockClear();
  recorder.stop.mockReset().mockResolvedValue(pcm16ToWavBlob(new Int16Array(16000)));
  recorder.cancel.mockReset();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ accountId: 'test-account' });
  usePresenceStore.getState().setHostOnline('d1', true);
  reportAccount('d1', true);
  useQuestionDraftStore.getState().clear('req-1');
  vi.spyOn(api, 'voiceTranscribe').mockResolvedValue({ transcript: 'a beta channel' } as never);
});
afterEach(() => vi.restoreAllMocks());

function open() {
  const r = render(
    <QuestionCard chatId="c1" entry={entry} onAnswer={onAnswer} onCancel={vi.fn()} />,
  );
  fireEvent.click(screen.getByTestId('question-other'));
  return r;
}

describe('dictating into Other', () => {
  it('lands the words after what was typed, editable and unsent', async () => {
    open();
    fireEvent.change(box(), { target: { value: 'use' } });
    await dictate();
    const mic = screen.getByTestId('question-other-mic');
    fireEvent.mouseDown(mic, { button: 0 });
    fireEvent.mouseUp(mic, { button: 0 });
    await waitFor(() => expect(box().value).toBe('use a beta channel'));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('shows the live words in the box while talking', async () => {
    open();
    await dictate();
    await waitFor(() => {
      preview.say('a beta');
      expect(box().value).toBe('a beta');
    });
  });

  it('Send while talking sends the words, not a bare Other', async () => {
    open();
    await dictate();
    fireEvent.click(screen.getByTestId('question-submit'));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    expect(onAnswer).toHaveBeenCalledWith('req-1', { 'Which?': 'a beta channel' });
  });

  it('closing the box ends the dictation', async () => {
    const r = open();
    await dictate();
    r.unmount();
    expect(useDictationSessionStore.getState().session).toBeNull();
    expect(recorder.cancel).toHaveBeenCalled();
  });
});
