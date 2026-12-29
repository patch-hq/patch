import React from 'react';
import { isLogged } from '@patch/wire/rows';
import { Clock, X } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { DELIVERY_WORDS } from '@patch/wire';
import {
  type ChatEventEntry,
  type DeliveryState,
  discardChange,
  outbox,
  sendAgain,
  uploadingWords,
  useLinkDown,
  useUnreadReads,
} from '@patch/client';
import { space, textMin, useTheme } from '../../../lib/theme';
import { dictationSession } from '../../../lib/dictationSession';
import { ContextDisclosure } from '../../ContextDisclosure';
import { SideThreadMarkers } from './SideThreadMarkers';

const row = {
  alignSelf: 'flex-end',
  flexDirection: 'row',
  alignItems: 'center',
  gap: space.sm,
  marginTop: 2,
} as const;

/** The one line under a message this phone has not finished sending: its upload, what it waits for, or why it is not sent. */
export function DeliveryLine({
  chatId,
  localId,
  state,
}: {
  chatId: string;
  localId: string;
  state: DeliveryState;
}): React.ReactElement | null {
  const colors = useTheme();
  const [showDetails, setShowDetails] = React.useState(false);
  if (state.upload && (state.phase === 'uploading' || state.phase === 'notSent')) {
    const { percent, failed } = state.upload;
    if (!failed) {
      return (
        <Text
          testID="upload-status"
          style={{ alignSelf: 'flex-end', marginTop: 2, color: colors.ink3, fontSize: textMin }}
        >
          {uploadingWords(percent)}
        </Text>
      );
    }
    return (
      <View style={row}>
        <Text testID="upload-status" style={{ color: colors.red, fontSize: textMin }}>
          Not uploaded
        </Text>
        <Pressable
          testID="upload-retry"
          accessibilityRole="button"
          accessibilityLabel="Retry upload"
          onPress={() => outbox.retry(chatId, localId)}
          hitSlop={8}
        >
          <Text style={{ color: colors.red, fontSize: textMin, fontWeight: '600' }}>Retry</Text>
        </Pressable>
        <Pressable
          testID="upload-discard"
          accessibilityRole="button"
          accessibilityLabel="Discard message"
          onPress={() => outbox.discard(chatId, localId)}
          hitSlop={8}
        >
          <X size={14} color={colors.red} />
        </Pressable>
      </View>
    );
  }
  if (state.phase === 'notSent') {
    return (
      <View style={row}>
        <Text testID="delivery-not-sent" style={{ color: colors.red, fontSize: textMin }}>
          {state.line ?? 'Not sent'}
        </Text>
        {state.detail !== null ? (
          <Pressable
            testID="delivery-details-toggle"
            accessibilityRole="button"
            onPress={() => setShowDetails((v) => !v)}
            hitSlop={8}
          >
            <Text style={{ color: colors.red, fontSize: textMin }}>Details</Text>
          </Pressable>
        ) : null}
        {state.detail !== null && showDetails ? (
          <Text testID="delivery-details" style={{ color: colors.ink3, fontSize: textMin }}>
            {state.detail}
          </Text>
        ) : null}
        <Pressable
          testID="delivery-retry"
          accessibilityRole="button"
          onPress={() => sendAgain(chatId, localId)}
          hitSlop={8}
        >
          <Text style={{ color: colors.red, fontSize: textMin, fontWeight: '600' }}>
            Send again
          </Text>
        </Pressable>
        <Pressable
          testID="delivery-discard"
          accessibilityRole="button"
          onPress={() => discardChange(chatId, localId)}
          hitSlop={8}
        >
          <Text style={{ color: colors.red, fontSize: textMin }}>Discard</Text>
        </Pressable>
      </View>
    );
  }
  if (state.line === null || (state.phase !== 'waiting' && state.phase !== 'sending')) return null;
  return (
    <View style={{ ...row, gap: 4 }}>
      {state.phase === 'waiting' ? (
        <View testID="delivery-pending-icon">
          <Clock size={textMin} color={colors.ink3} />
        </View>
      ) : null}
      <Text testID="delivery-pending" style={{ color: colors.ink3, fontSize: textMin }}>
        {state.line}
      </Text>
      {state.retryable ? (
        <Pressable
          testID="delivery-retry-now"
          accessibilityRole="button"
          onPress={() => sendAgain(chatId, localId)}
          hitSlop={8}
        >
          <Text style={{ color: colors.ink, fontSize: textMin, fontWeight: '600' }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A message awaiting its dictated words: reading them, waiting for the link to read them, or kept unread. */
function Transcribing({ localId }: { localId: string | undefined }): React.ReactElement {
  const colors = useTheme();
  const waiting = useLinkDown();
  // The one owner of a read that could not be read says so; this row only draws it.
  const kept = useUnreadReads((s) =>
    localId === undefined ? undefined : Object.values(s.reads).find((r) => r.row === localId),
  );
  return (
    <View style={row}>
      {kept ? (
        <>
          <Text testID="transcribing-not-sent" style={{ color: colors.red, fontSize: textMin }}>
            {kept.state.kind === 'waiting'
              ? 'Waiting for a host to read it'
              : `Not sent: ${kept.state.detail || kept.state.sentence}`}
          </Text>
          <Pressable
            testID="transcribing-retry"
            accessibilityRole="button"
            onPress={kept.retry}
            hitSlop={8}
          >
            <Text style={{ color: colors.red, fontSize: textMin, fontWeight: '600' }}>
              Send again
            </Text>
          </Pressable>
        </>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <View testID="delivery-pending-icon">
            <Clock size={textMin} color={colors.ink3} />
          </View>
          <Text testID="delivery-pending" style={{ color: colors.ink3, fontSize: textMin }}>
            {waiting ? DELIVERY_WORDS.link : 'Transcribing…'}
          </Text>
        </View>
      )}
      <Pressable
        testID="transcribing-discard"
        accessibilityRole="button"
        onPress={kept ? kept.discard : dictationSession.cancel}
        hitSlop={8}
      >
        <Text style={{ color: kept ? colors.red : colors.ink3, fontSize: textMin }}>Discard</Text>
      </Pressable>
    </View>
  );
}

/** Under a message: its side threads, its delivery state and the notes that rode on it. */
export function MessageFooter({
  chatId,
  entry,
  delivery,
  deliveryId,
}: {
  chatId: string;
  entry: ChatEventEntry;
  delivery: DeliveryState | null;
  deliveryId?: string | undefined;
}): React.ReactElement {
  return (
    <>
      {isLogged(entry) ? <SideThreadMarkers chatId={chatId} seq={entry.seq} /> : null}
      {entry.transcribing ? <Transcribing localId={entry.localId} /> : null}
      {delivery && deliveryId ? (
        <DeliveryLine chatId={chatId} localId={deliveryId} state={delivery} />
      ) : null}
      {entry.hookAdvise && entry.hookAdvise.length > 0 ? (
        <View testID="hook-advise-group" style={{ marginTop: space.xs }}>
          {entry.hookAdvise.map((a) => (
            <ContextDisclosure
              key={a.hookId}
              testID="hook-advise"
              summary={a.hookName}
              text={a.analysis ?? ''}
            />
          ))}
        </View>
      ) : null}
    </>
  );
}
