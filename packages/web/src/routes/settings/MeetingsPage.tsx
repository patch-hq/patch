// Settings → Meetings: how a meeting is transcribed, and whether Patch names
// who is speaking.

import type { JSX } from 'react';
import { SetupLine } from '../../components/SetupLine.js';
import { backendSetupLine, type MeetingEngine } from '@patch/wire/audio';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useAccountKeys } from '../../lib/accountKeys.js';
import { useUiStore } from '../../stores/uiStore.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { reenableSpeakerNames, setNamesDeclined, useMeetingSetup } from '../../lib/meetingSetup.js';
import { Toggle } from '../../components/Toggle.js';
import { Group, Pills, Row, SettingsPage } from './ui.js';
import { errorCopy } from '@patch/wire';
import { MeetingModelRows, MeetingTimingRows } from './MeetingRows.js';
import { PromptLink } from './PromptLink.js';
import { pickerIds, pickerLabels, pickerProviders } from '@patch/wire/providerPickers';

export function MeetingsPage(): JSX.Element {
  return (
    <SettingsPage
      title="Meetings"
      intro="Live notes, actions and research while you're in a meeting."
      testid="settings-meetings"
    >
      <MeetingEngineGroup />
      <Group label="Models" testid="settings-meeting-models">
        <MeetingModelRows />
      </Group>
      <Group label="Timing" testid="settings-meeting-timing">
        <MeetingTimingRows />
      </Group>
      <MeetingPromptsGroup />
    </SettingsPage>
  );
}

const MEETING_ENGINES = pickerIds<MeetingEngine>(pickerProviders('meeting'));
const MEETING_LABELS = pickerLabels<MeetingEngine>(pickerProviders('meeting'));

/**
 * Who transcribes a meeting. On this computer is free; the others are paid and
 * chosen deliberately — a meeting is hours of audio.
 */
function MeetingEngineGroup(): JSX.Element {
  const voiceConfig = usePreferencesStore((s) => s.preferences.voiceConfig);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const accountKeys = useAccountKeys();
  const status = accountKeys === null ? null : backendSetupLine(voiceConfig.meeting, accountKeys);
  return (
    <Group testid="settings-voice-meeting">
      <Row
        title="Transcription"
        sub={status ? <SetupLine text={status} testid="meeting-engine-keys" /> : undefined}
        testid="meeting-engine"
      >
        <Pills
          label="Meeting transcription"
          options={MEETING_ENGINES}
          labels={MEETING_LABELS}
          value={voiceConfig.meeting}
          disabled={!loaded}
          testid="meeting-engine-pills"
          onChange={(meeting) =>
            void update({ voiceConfig: { ...voiceConfig, meeting } }).catch((e: Error) =>
              pushError(errorCopy.title('settingsNotSaved'), { detail: e }),
            )
          }
        />
      </Row>
      <MeetingNamesRow />
    </Group>
  );
}

/** Meeting mode: whether Patch asks for Accessibility to name who is speaking. Desktop only. */
function MeetingNamesRow(): JSX.Element | null {
  const declined = useMeetingSetup((s) => s.namesDeclined);
  if (!getDesktopBridge()?.getMeetingPermissions) return null;
  return (
    <Row
      title="Name speakers on calls"
      sub="Reads Teams, Zoom and Meet through macOS Accessibility. Off, speakers show as Unknown."
      testid="meeting-names-row"
    >
      <Toggle
        checked={!declined}
        onChange={(next) => {
          if (next) void reenableSpeakerNames();
          else setNamesDeclined(true);
        }}
        testid="meeting-names-toggle"
      />
    </Row>
  );
}

/** The three meeting-analysis instructions; the speaker rules and reply shape stay fixed so it parses. */
function MeetingPromptsGroup(): JSX.Element {
  return (
    <Group label="Prompts" testid="settings-meeting-prompts">
      <PromptLink id="meeting.now" title="Now" />
      <PromptLink id="meeting.notes" title="Notes" />
      <PromptLink id="meeting.actions" title="Actions" />
    </Group>
  );
}
