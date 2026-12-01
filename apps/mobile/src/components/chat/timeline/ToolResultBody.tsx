import React from 'react';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { Pressable, Text, View } from 'react-native';
import { ToolBox, boxTime } from '../../ToolBox';
import { ToolCodeText } from './toolParts';
import { apiUrl } from '../../../config';
import { asBlobRef, formatBytes } from './helpers';
import { copyableText } from '../../../lib/messageText';
import { showMessageActions } from '../../MessageActions';
import { space, typography, useTheme } from '../../../lib/theme';
import { toolCallSummary } from '../../../lib/toolSummary';
import { toolSource } from '@patch/wire';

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
  const [loaded, setLoaded] = React.useState<unknown>(undefined);
  const [error, setError] = React.useState<string | null>(null);

  const body = (text: string): React.ReactElement => (
    <Text
      testID="tool-call-result"
      style={{ ...typography.code, color: colors.ink3, marginTop: space.xs }}
      selectable
    >
      {text}
    </Text>
  );

  const sha = blob?.$blob;
  const load = React.useCallback((): void => {
    if (sha === undefined) return;
    setError(null);
    fetch(apiUrl(`/api/chats/${encodeURIComponent(chatId)}/blob/${sha}`))
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status}`);
        return (await r.json()) as unknown;
      })
      .then((v) => setLoaded(v))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [chatId, sha]);

  React.useEffect(() => {
    if (sha !== undefined) load();
  }, [sha, load]);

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
          Loading {formatBytes(blob.bytes)}…
        </Text>
      )}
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
      time={boxTime(entry.at)}
      onLongPress={() => showMessageActions(copyableText(entry) ?? '')}
    >
      <ToolCodeText value={entry.toolResult} />
    </ToolBox>
  );
}
