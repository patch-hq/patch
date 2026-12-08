import type { JSX } from 'react';
import { AudioLines, Ear, Phone, Settings, Video } from 'lucide-react';
import { useExperimental } from '../../stores/preferencesStore.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { endMeeting } from '../../lib/meetingControl.js';
import { beginMeeting } from '../../lib/meetingSetup.js';
import { endVoiceCall, startCall, startVoiceCall } from '../../lib/voiceController.js';
import { isMeetingOpen, useMeetingStore } from '../../stores/meetingStore.js';
import { useVoiceStore } from '../../stores/voiceStore.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../ContextMenu.js';
import { MeetingSetupPopover } from '../MeetingSetup.js';

type CallKind = 'call' | 'hands-free' | 'video';

interface Props {
  chatId: string;
  iconSize: number;
  voiceDisabled: boolean;
  /** Creates the chat first on a not-yet-spawned one; null aborts. */
  resolveChatId?(): Promise<string | null>;
  /** Hand the plain call / meeting over to a caller that must create and open the chat first. */
  onStartCall?(): void;
  onStartMeeting?(): void;
  onOpenVoiceSettings?(): void;
}

export function CallControls({
  chatId,
  iconSize,
  voiceDisabled,
  resolveChatId,
  onStartCall,
  onStartMeeting,
  onOpenVoiceSettings,
}: Props): JSX.Element {
  const callsOn = useExperimental('experimentalCalls');
  const meetingsOn = useExperimental('experimentalMeetings');
  const onCall = useVoiceStore((s) => s.call !== null && s.call.chatId === chatId);
  const inMeeting = useMeetingStore((s) => isMeetingOpen(s.byChat[chatId]));
  const callMenu = useContextMenu();
  // The Manager coordinates other chats; it takes no meeting notes.
  const hasMeetingButton =
    (meetingsOn || inMeeting) &&
    chatId !== SPECIAL_THREAD_IDS.manager &&
    (chatId !== 'new' || onStartMeeting !== undefined);

  async function handleCall(kind: CallKind = 'call'): Promise<void> {
    if (onCall) {
      endVoiceCall();
      return;
    }
    // A hands-free or video start from the menu always goes straight to the call.
    if (onStartCall && kind === 'call') {
      onStartCall();
      return;
    }
    const start = (id: string): Promise<void> =>
      kind === 'call'
        ? startCall(id)
        : kind === 'video'
          ? startVoiceCall(id, 'call', undefined, { video: 'camera' })
          : startVoiceCall(id, kind);
    if (resolveChatId) {
      const target = await resolveChatId();
      if (target !== null) void start(target);
      return;
    }
    void start(chatId);
  }

  const menuItems: ContextMenuItem[] = [
    {
      id: 'call',
      label: 'Call',
      icon: <Phone size={14} aria-hidden />,
      run: () => void handleCall('call'),
    },
    {
      id: 'video-call',
      label: 'Video call',
      icon: <Video size={14} aria-hidden />,
      run: () => void handleCall('video'),
    },
    {
      id: 'hands-free',
      label: 'Hands-free',
      icon: <Ear size={14} aria-hidden />,
      run: () => void handleCall('hands-free'),
    },
    ...(onOpenVoiceSettings
      ? [
          {
            id: 'voice-settings',
            label: 'Voice settings',
            icon: <Settings size={14} aria-hidden />,
            run: onOpenVoiceSettings,
          },
        ]
      : []),
  ];

  return (
    <div className="composer-tools">
      {callsOn ? (
        <button
          type="button"
          className={`call-btn${onCall ? ' live' : ''}`}
          data-testid="call-btn"
          data-live={onCall ? 'true' : undefined}
          aria-pressed={onCall}
          aria-label={onCall ? 'end call' : 'call'}
          title={
            onCall
              ? 'End call'
              : voiceDisabled
                ? 'Voice unavailable while the host is offline'
                : 'Call'
          }
          onClick={() => void handleCall()}
          onContextMenu={(e) => {
            // Mid-call the button only ends the call: no menu to offer.
            if (onCall || voiceDisabled) {
              e.preventDefault();
              return;
            }
            callMenu.openAt(e);
          }}
          aria-haspopup="menu"
          disabled={voiceDisabled && !onCall}
        >
          <Phone size={iconSize} aria-hidden />
        </button>
      ) : null}
      {hasMeetingButton ? (
        <span className="mm-setup-anchor">
          <button
            type="button"
            className={`call-btn meeting-btn${inMeeting ? ' mm-live' : ''}`}
            data-testid="meeting-btn"
            aria-pressed={inMeeting}
            aria-label={inMeeting ? 'end meeting' : 'meeting'}
            title={inMeeting ? 'End meeting' : 'Meeting'}
            onClick={() =>
              onStartMeeting
                ? onStartMeeting()
                : inMeeting
                  ? endMeeting(chatId)
                  : void beginMeeting(chatId)
            }
            disabled={voiceDisabled && !inMeeting}
          >
            <AudioLines size={iconSize} aria-hidden />
          </button>
          <MeetingSetupPopover chatId={chatId} />
        </span>
      ) : null}
      <ContextMenu
        anchor={callMenu.anchor}
        items={menuItems}
        onClose={callMenu.close}
        label="Call"
        testId="call-menu"
      />
    </div>
  );
}
