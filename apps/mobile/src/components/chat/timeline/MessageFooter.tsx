import React from 'react';
import { isLogged } from '@patch/wire/rows';
import { Clock, CloudOff, X } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { WAITING_BUBBLE_TEXT } from '@patch/wire';
import { notSentDetail, notSentReason } from '@patch/outbox';
import {
  type ChatEventEntry,
  discardChange,
  outbox,
  sendAgain,
  useLinkDown,
  useQueueStats,
} from '@patch/client';
import { space, textMin, useTheme } from '../../../lib/theme';
import { ContextDisclosure } from '../../ContextDisclosure';
import { SideThreadMarkers } from './SideThreadMarkers';

/** An outgoing turn's state: upload progress, then a retry for a failed delivery or the pending line. */
function DeliveryState({
  chatId,
  entry,
  hostOnline,
}: {
  chatId: string;
  entry: ChatEventEntry;
  hostOnline: boolean;
}): React.ReactElement | null {
  const colors = useTheme();
  const linkDown = useLinkDown();
  const localId = entry.localId;
  if (!localId) return null;
  if (entry.upload) {
    if (!entry.upload.failed) {
      return (
        <Text
          testID="upload-status"
          style={{ alignSelf: 'flex-end', marginTop: 2, color: colors.ink3, fontSize: textMin }}
        >
          {`Uploading ${entry.upload.done}/${entry.upload.total}`}
        </Text>
      );
    }
    return (
      <View
        style={{
          alignSelf: 'flex-end',
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          marginTop: 2,
        }}
      >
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
  if (entry.held && !linkDown) {
    return (
      <View
        style={{
          alignSelf: 'flex-end',
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          marginTop: 2,
        }}
      >
        <Text testID="hook-checking" style={{ color: colors.ink3, fontSize: textMin }}>
          Checking…
        </Text>
        <Pressable
          testID="hook-cancel"
          accessibilityRole="button"
          accessibilityLabel="Cancel message"
          onPress={() => outbox.discard(chatId, localId)}
          hitSlop={8}
        >
          <X size={14} color={colors.ink3} />
        </Pressable>
      </View>
    );
  }
  if (entry.deliveryFailed || (entry.deliveryPending && !entry.transcribing)) {
    return <Unsent chatId={chatId} localId={localId} hostOnline={hostOnline} />;
  }
  if (!entry.transcribing) return null;
  return (
    <View
      style={{
        alignSelf: 'flex-end',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        marginTop: 2,
      }}
    >
      <View testID="delivery-pending-icon">
        <Clock size={textMin} color={colors.ink3} />
      </View>
      <Text testID="delivery-pending" style={{ color: colors.ink3, fontSize: textMin }}>
        Transcribing…
      </Text>
    </View>
  );
}

/** A turn the outbox still holds: waiting for the link or the host, or not sent with its reason and what to do. */
function Unsent({
  chatId,
  localId,
  hostOnline,
}: {
  chatId: string;
  localId: string;
  hostOnline: boolean;
}): React.ReactElement | null {
  const colors = useTheme();
  const linkDown = useLinkDown();
  useQueueStats();
  const turn = outbox.turn(chatId, localId);
  const reason = turn ? notSentReason(turn) : null;
  const detail = turn ? notSentDetail(turn) : null;
  const [showDetails, setShowDetails] = React.useState(false);
  const row = {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  } as const;
  if (reason !== null) {
    return (
      <View style={{ ...row, gap: space.sm }}>
        <Text testID="delivery-not-sent" style={{ color: colors.red, fontSize: textMin }}>
          {`Not sent: ${reason}`}
        </Text>
        {detail !== null ? (
          <Pressable
            testID="delivery-details-toggle"
            accessibilityRole="button"
            onPress={() => setShowDetails((v) => !v)}
            hitSlop={8}
          >
            <Text style={{ color: colors.red, fontSize: textMin }}>Details</Text>
          </Pressable>
        ) : null}
        {detail !== null && showDetails ? (
          <Text testID="delivery-details" style={{ color: colors.ink3, fontSize: textMin }}>
            {detail}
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
  return (
    <View style={row}>
      <View testID="delivery-pending-icon">
        {linkDown ? (
          <CloudOff size={textMin} color={colors.ink3} />
        ) : (
          <Clock size={textMin} color={colors.ink3} />
        )}
      </View>
      <Text testID="delivery-pending" style={{ color: colors.ink3, fontSize: textMin }}>
        {linkDown ? "Sends when you're back online" : hostOnline ? 'Sending…' : WAITING_BUBBLE_TEXT}
      </Text>
    </View>
  );
}

/** Under a message: its side threads, its delivery state and the notes that rode on it. */
export function MessageFooter({
  chatId,
  entry,
  hostOnline,
}: {
  chatId: string;
  entry: ChatEventEntry;
  hostOnline: boolean;
}): React.ReactElement {
  return (
    <>
      {isLogged(entry) ? <SideThreadMarkers chatId={chatId} seq={entry.seq} /> : null}
      <DeliveryState chatId={chatId} entry={entry} hostOnline={hostOnline} />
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
