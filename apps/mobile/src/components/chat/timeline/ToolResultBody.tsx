import React from 'react';
import { type ChatEventEntry, request, useScreenLoad, waitWords } from '@patch/client';
import { Pressable, Text, View } from 'react-native';
import { LinkedText } from '../../markdown/LinkedText';
import { ToolBox } from '../../ToolBox';
import { ToolCodeText } from './toolParts';
import { asBlobRef } from './helpers';
import { copyableText } from '../../../lib/messageText';
import { showMessageActions } from '../../MessageActions';
import { space, typography, useTheme } from '../../../lib/theme';
import { toolCallSummary } from '@patch/wire/rows';
import { toolSource, formatBytes } from '@patch/wire';

/**
 * A tool result's body. Replay sends a reference for bulky output (spec/04 § History — blobs); it
 * draws as its preview plus what the rest would cost, fetched on mount (the row only mounts when
 * expanded). A failed fetch says so and offers a retry: the preview is never left up unlabelled.
 */
export function ToolResultBody({
  chatId,
  value,
}: {
  chatId: string;
  value: unknown;
}): React.ReactElement {
  const colors = useTheme();
  const blob = asBlobRef(value);
  const body = (text: string): React.ReactElement => (
    <LinkedText
      testID="tool-call-result"
      style={{ ...typography.code, color: colors.ink3, marginTop: space.xs }}
      selectable
      text={text}
    />
  );

  const sha = blob?.$blob;
  const read = useScreenLoad(sha === undefined ? null : `${chatId}:${sha}`, () =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/blob/${sha}`),
  );
  const loaded = read.value;
  const error = read.view === 'failed' ? read.error : null;
  const load = (): void => void read.retry();

  if (!blob) return body(JSON.stringify(value, null, 2));
  if (loaded !== undefined) return body(JSON.stringify(loaded, null, 2));

  return (
    <View testID="tool-blob" style={{ marginTop: space.xs }}>
      {blob.preview ? body(blob.preview) : null}
      {error !== null ? (
        <>
          <Text testID="tool-blob-error" style={{ ...typography.meta, color: colors.red }}>
            Could not load the rest: {error}
          </Text>
          <Pressable
            testID="tool-blob-load"
            accessibilityRole="button"
            onPress={load}
            style={{ marginTop: space.xs, alignSelf: 'flex-start' }}
          >
            <Text style={{ ...typography.meta, color: colors.leaf }}>
              Retry ({formatBytes(blob.bytes)})
            </Text>
          </Pressable>
        </>
      ) : (
        <Text
          testID="tool-blob-load"
          style={{ ...typography.meta, color: colors.ink3, marginTop: space.xs }}
        >
          {waitWords(read.view, `Loading ${formatBytes(blob.bytes)}…`)}
        </Text>
      )}
      {error === null && read.view === 'slow' ? (
        <Pressable testID="tool-blob-retry" accessibilityRole="button" onPress={load}>
          <Text style={{ ...typography.meta, color: colors.leaf }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// A settled tool result: the quiet line under the call it belongs to.
export function ToolResultItem({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  return (
    <ToolBox
      testID="tool-result"
      state={entry.toolIsError ? 'failed' : 'done'}
      summary={toolCallSummary(entry.tool, undefined, undefined, true)}
      source={toolSource(entry.tool)}
      onLongPress={() => showMessageActions(copyableText(entry) ?? '')}
    >
      <ToolCodeText value={entry.toolResult} />
    </ToolBox>
  );
}
