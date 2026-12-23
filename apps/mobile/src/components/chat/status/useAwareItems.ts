// The things the user must act on or that are wrong: each becomes a full-width line.
// (spec/15 § Chat detail → Status). One hook per kind of line, merged by `useAwareItems`.

import { useRouter } from 'expo-router';
import { CircleAlert, Hand, KeyRound, type LucideIcon } from 'lucide-react-native';
import { headerPill, modelAccountConnected, providerLabelForModel } from '@patch/wire';
import { type ChatRow, usePreferencesStore } from '@patch/client';
import type { StatusItem } from './types';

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

export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Signed out of this chat's provider: no account connected at all, or the chat waits on a signed-out one. */
function useSignedOutItem(row: ChatRow | undefined): StatusItem | null {
  const router = useRouter();
  const secrets = usePreferencesStore((s) => s.shared?.secrets);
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

/** A load failure of something the status line depends on: shown, never swallowed. */
export function errorItem(id: string, summary: string): StatusItem {
  return { id, tier: 'aware', tone: 'broken', icon: CircleAlert, summary, testID: `status-${id}` };
}

export function useAwareItems(
  row: ChatRow | undefined,
  onReviewPending: () => void,
): Array<StatusItem | null> {
  return [usePermissionItem(row, onReviewPending), useSignedOutItem(row)];
}
