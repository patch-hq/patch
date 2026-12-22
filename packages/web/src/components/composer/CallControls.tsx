import { useExperimental, useLinkDown } from '@patch/client';
import type { JSX } from 'react';
import { AudioLines, Ear, Phone, Settings, Video } from 'lucide-react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { endMeeting } from '../../lib/meetingControl.js';
import { beginMeeting } from '../../lib/meetingSetup.js';
import { endVoiceCall, startCall, startVoiceCall } from '../../lib/voiceController.js';
import { isMeetingOpen, useMeetingStore } from '../../stores/meetingStore.js';
import { remoteCallsOf, useVoiceStore } from '../../stores/voiceStore.js';
import { mySurfaceId } from '../../lib/callSurface.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../ContextMenu.js';
import { MeetingSetupPopover } from '../MeetingSetup.js';

type CallKind = 'call' | 'hands-free' | 'video';

interface CallButtonProps {
  chatId: string;
  iconSize: number;
  voiceDisabled: boolean;
  /** Creates the chat first on a not-yet-spawned one; null aborts. */
  resolveChatId?(): Promise<string | null>;
  /** Hand the plain call over to a caller that must create and open the chat first. */
  onStartCall?(): void;
  onOpenVoiceSettings?(): void;
}

interface Props {
  chatId: string;
  iconSize: number;
  voiceDisabled: boolean;
  /** Draw the call button here; false where the chat's header carries it (spec/14 § Chat header). */
  showCall?: boolean;
  /** Creates the chat first on a not-yet-spawned one; null aborts. */
  resolveChatId?(): Promise<string | null>;
  /** Hand the plain call / meeting over to a caller that must create and open the chat first. */
  onStartCall?(): void;
  onStartMeeting?(): void;
  onOpenVoiceSettings?(): void;
}

/**
 * The chat's call control (spec/07 § 2. Voice call): lit while a call is on this chat, where
 * pressing it ends the call; while a call is live on another chat, pressing it moves that call
 * here (spec/07 § A call stays on its chat); otherwise it starts one. Its menu is Call, Video call,
 * Hands-free and Voice settings.
 */
export function CallButton({
  chatId,
  iconSize,
  voiceDisabled,
  resolveChatId,
  onStartCall,
  onOpenVoiceSettings,
}: CallButtonProps): JSX.Element | null {
  const callsOn = useExperimental('experimentalCalls');
  const linkDown = useLinkDown();
  const onCall = useVoiceStore((s) => s.call !== null && s.call.chatId === chatId);
  // A live call on another chat, held by this device or by another one: this button brings it here.
  const elsewhere = useVoiceStore(
    (s) =>
      !onCall &&
      ((s.call !== null && s.call.paused == null) ||
        remoteCallsOf(s.calls, mySurfaceId()).some((r) => r.chatId !== chatId)),
  );
  const callMenu = useContextMenu();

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

  if (!callsOn) return null;
  return (
    <>
      <button
        type="button"
        className={`call-btn${onCall ? ' live' : ''}`}
        data-testid="call-btn"
        data-live={onCall ? 'true' : undefined}
        aria-pressed={onCall}
        aria-label={onCall ? 'end call' : elsewhere ? 'switch call here' : 'call'}
        title={
          onCall
            ? 'End call'
            : linkDown
              ? 'Calls need a connection'
              : voiceDisabled
                ? 'Voice unavailable while the host is offline'
                : elsewhere
                  ? 'Switch the call here'
                  : 'Call'
        }
        onClick={() => void handleCall()}
        onContextMenu={(e) => {
          // Mid-call the button only ends or moves the call: no menu to offer.
          if (onCall || elsewhere || voiceDisabled) {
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
      <ContextMenu
        anchor={callMenu.anchor}
        items={menuItems}
        onClose={callMenu.close}
        label="Call"
        testId="call-menu"
      />
    </>
  );
}

export function CallControls({
  chatId,
  iconSize,
  voiceDisabled,
  showCall = true,
  resolveChatId,
  onStartCall,
  onStartMeeting,
  onOpenVoiceSettings,
}: Props): JSX.Element {
  const meetingsOn = useExperimental('experimentalMeetings');
  const inMeeting = useMeetingStore((s) => isMeetingOpen(s.byChat[chatId]));
  // The Manager coordinates other chats; it takes no meeting notes.
  const hasMeetingButton =
    (meetingsOn || inMeeting) &&
    chatId !== SPECIAL_THREAD_IDS.manager &&
    (chatId !== 'new' || onStartMeeting !== undefined);

  return (
    <div className="composer-tools">
      {showCall ? (
        <CallButton
          chatId={chatId}
          iconSize={iconSize}
          voiceDisabled={voiceDisabled}
          {...(resolveChatId ? { resolveChatId } : {})}
          {...(onStartCall ? { onStartCall } : {})}
          {...(onOpenVoiceSettings ? { onOpenVoiceSettings } : {})}
        />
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
    </div>
  );
}
