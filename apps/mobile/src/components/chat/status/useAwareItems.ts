// The things the user must act on or that are wrong: each becomes a full-width line.
// (spec/15 § Chat detail → Status). One hook per old bar, merged by `useAwareItems`.

import { useRouter } from 'expo-router';
import {
  AlarmClock,
  CircleAlert,
  Hand,
  KeyRound,
  CirclePause,
  RefreshCw,
  Unplug,
  WifiOff,
  type LucideIcon,
} from 'lucide-react-native';
import {
  headerPill,
  hostBanner,
  isHostAway,
  modelAccountConnected,
  providerLabelForModel,
  retiredModelNotice,
} from '@patch/wire';
import { openNewChatHere } from '../../../lib/chatActions';
import { getWs } from '../../../api/ws';
import { useSettingsStore } from '../../../stores/settingsStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ChatRow } from '../../../stores/types';
import { useOfflineBanner } from '../../OfflineBanner';
import type { StatusItem } from './types';

/** The limit line's text, or null when the chat has no limit to speak about. */
export function limitText(
  row: Pick<ChatRow, 'chatStatus'>,
): { text: string; canContinue: boolean } | null {
  const limit = row.chatStatus?.limit;
  if (limit?.creditReturned === true) {
    return { text: 'Credit available again', canContinue: true };
  }
  switch (limit?.next) {
    case 'resume_at_reset':
      return { text: 'Usage limit · resumes when it resets', canContinue: false };
    case 'other_account':
      return { text: 'Usage limit · continues on the next account with room', canContinue: false };
    case 'switch_provider':
      return { text: 'Usage limit · switch provider from the model menu', canContinue: true };
    case 'ask':
      return { text: 'Out of credit · nothing runs until you continue', canContinue: true };
    default:
      return null;
  }
}

function usePermissionItem(row: ChatRow | undefined, onReview: () => void): StatusItem | null {
  // What the chat is parked on, from the server's status alone (spec/15 § Chat status).
  const pill = headerPill(row?.chatStatus);
  if (!pill) return null;
  const icon: LucideIcon = Hand;
  return {
    id: 'permission',
    tier: 'aware',
    tone: 'waiting',
    icon,
    summary: pill.text,
    actions: [{ id: 'review', label: 'Review', onPress: onReview }],
    onPress: onReview,
    testID: 'status-permission',
  };
}

function useOfflineItem(): StatusItem | null {
  const banner = useOfflineBanner();
  const diagnose = useUiStore((s) => s.setDiagnosticsOpen);
  if (banner === null) return null;
  return {
    id: 'offline',
    tier: 'aware',
    tone: 'broken',
    icon: WifiOff,
    summary: banner.label,
    actions: banner.restarting
      ? undefined
      : [{ id: 'diagnose', label: 'Diagnose', onPress: () => diagnose(true) }],
    testID: 'offline-banner',
  };
}

/**
 * This chat's host is away: offline, or updating. Read from the server's status for the
 * chat (spec/05 § Chat status), never from host presence, and kept while a message waits.
 */
export function useHostAwayItem(row: ChatRow | undefined): StatusItem | null {
  if (!row || !isHostAway(row.chatStatus)) return null;
  const banner = hostBanner(row.chatStatus, clock);
  if (banner === null) return null;
  return {
    id: 'host-away',
    tier: 'aware',
    tone: banner.kind === 'updating' ? 'waiting' : 'broken',
    icon: banner.kind === 'updating' ? RefreshCw : Unplug,
    summary: `${banner.title} · ${banner.detail}`,
    testID: 'host-banner',
  };
}

export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Signed out of this chat's provider: no account connected at all, or the chat waits on a signed-out one. */
function useSignedOutItem(row: ChatRow | undefined): StatusItem | null {
  const router = useRouter();
  const secrets = useSettingsStore((s) => s.data?.shared?.secrets);
  if (!row) return null;
  const label = providerLabelForModel(row.model);
  let summary: string | null = null;
  if (secrets && !modelAccountConnected(secrets, row.model)) {
    summary = `Not signed in to ${label}. Chats can’t run.`;
  } else if (row.chatStatus?.state === 'waiting_for_sign_in') {
    summary = `Signed out of ${label}. This chat is waiting.`;
  }
  if (summary === null) return null;
  return {
    id: 'signed-out',
    tier: 'aware',
    tone: 'broken',
    icon: KeyRound,
    summary,
    actions: [{ id: 'sign-in', label: 'Sign in', onPress: () => router.push('/(tabs)/settings') }],
    testID: 'status-signed-out',
  };
}

/** A chat on the retired local-model loop keeps its history but cannot continue. */
function useRetiredModelItem(row: ChatRow | undefined): StatusItem | null {
  const router = useRouter();
  const notice = retiredModelNotice(row?.model);
  if (!row || !notice) return null;
  return {
    id: 'retired-model',
    tier: 'aware',
    tone: 'broken',
    icon: CircleAlert,
    summary: notice.message,
    actions: [
      {
        id: 'new-chat',
        label: 'New chat with this model',
        onPress: () => openNewChatHere(router, row.chatId, row, notice.replacementModel),
      },
    ],
    testID: 'status-retired-model',
  };
}

function useLimitItem(row: ChatRow | undefined): StatusItem | null {
  const shown = row ? limitText(row) : null;
  if (!row || shown === null) return null;
  return {
    id: 'limit',
    tier: 'aware',
    tone: 'waiting',
    icon: shown.canContinue ? CirclePause : AlarmClock,
    summary: shown.text,
    actions: shown.canContinue
      ? [
          {
            id: 'continue',
            label: 'Continue',
            onPress: () => getWs().send({ type: 'chat.resume_now_request', chatId: row.chatId }),
          },
        ]
      : undefined,
    testID: 'status-limit',
  };
}

/** A load failure of something the status line depends on: shown, never swallowed. */
export function errorItem(id: string, summary: string): StatusItem {
  return { id, tier: 'aware', tone: 'broken', icon: CircleAlert, summary, testID: `status-${id}` };
}

export function useAwareItems(
  row: ChatRow | undefined,
  onReviewPending: () => void,
): Array<StatusItem | null> {
  return [
    usePermissionItem(row, onReviewPending),
    useOfflineItem(),
    useHostAwayItem(row),
    useSignedOutItem(row),
    useRetiredModelItem(row),
    useLimitItem(row),
  ];
}
