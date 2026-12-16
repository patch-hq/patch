import React from 'react';
import { isLogged } from '@patch/wire/rows';
import { Clock, X } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { WAITING_BUBBLE_TEXT } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { outbox } from '../../../lib/outbox';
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
  if (entry.held) {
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
  if (entry.deliveryFailed) {
    return (
      <Pressable
        testID="delivery-retry"
        accessibilityRole="button"
        accessibilityLabel="Not delivered — tap to retry"
        onPress={() => outbox.retry(chatId, localId)}
        style={{ alignSelf: 'flex-end', marginTop: 2 }}
      >
        <Text style={{ color: colors.red, fontSize: textMin }}>Not delivered — tap to retry</Text>
      </Pressable>
    );
  }
  if (!entry.deliveryPending && !entry.transcribing) return null;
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
        {entry.transcribing ? 'Transcribing…' : hostOnline ? 'Sending…' : WAITING_BUBBLE_TEXT}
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
      {entry.systemContext && entry.systemContext.length > 0 ? (
        <View testID="system-context-group" style={{ marginTop: space.xs }}>
          {entry.systemContext.map((item, i) => (
            <ContextDisclosure
              key={i}
              testID="system-context"
              summary={item.label}
              text={item.text}
            />
          ))}
        </View>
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
