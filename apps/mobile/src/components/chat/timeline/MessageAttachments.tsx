import React from 'react';
import type { AttachmentRef } from '@patch/wire';
import { FileText } from 'lucide-react-native';
import type { ChatEventEntry, LocalAttachment } from '@patch/client';
import { Pressable, Text, View } from 'react-native';
import { ServedImage } from './ServedImage';
import { ZoomableImageViewer } from './ZoomableImageViewer';
import { openServed } from '../../ArtifactViewer';
import { radii, space, textMin, useTheme } from '../../../lib/theme';

// Inline attachments of a user turn (spec/15 § Composer). Images open the in-app zoom viewer; other files
// are chips that open the served copy. A turn sent from this phone draws its LOCAL files (from
// `uri`), matched index for index, once uploaded, by the stored ones: a file chip does nothing until there is one.
export function MessageAttachments({
  chatId,
  entry,
}: {
  chatId: string;
  entry: Pick<ChatEventEntry, 'attachments' | 'localAttachments'>;
}): React.ReactElement | null {
  const colors = useTheme();
  const [viewer, setViewer] = React.useState<{ url: string; name: string } | null>(null);
  const served = (ref: AttachmentRef): string =>
    `/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(ref.id)}`;
  const refs = entry.attachments;
  const attachments = entry.localAttachments?.length ? entry.localAttachments : (refs ?? []);
  if (attachments.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs }}>
      {attachments.map((att: AttachmentRef | LocalAttachment, i) => {
        const ref = 'id' in att ? att : refs?.[i];
        const itemKey = `${i}-${att.name}`;
        if (att.kind === 'image') {
          const url = 'id' in att ? served(att) : att.uri!;
          return (
            <Pressable
              key={itemKey}
              onPress={() => setViewer({ url, name: att.name })}
              accessibilityRole="imagebutton"
              accessibilityLabel={`View ${att.name}`}
            >
              <ServedImage
                url={url}
                name={att.name}
                style={{ width: 180, height: 180, borderRadius: radii.sm }}
                resizeMode="cover"
                accessibilityLabel={att.name}
              />
            </Pressable>
          );
        }
        return (
          <Pressable
            key={itemKey}
            disabled={ref === undefined}
            onPress={() => {
              if (ref !== undefined) openServed(served(ref), att.name);
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.xs,
              paddingHorizontal: space.sm,
              paddingVertical: 6,
              borderRadius: radii.sm,
              borderWidth: 1,
              borderColor: colors.divider,
            }}
            accessibilityRole="link"
            accessibilityLabel={att.name}
          >
            <FileText size={14} color={colors.ink2} />
            <Text
              numberOfLines={1}
              style={{ color: colors.ink2, fontSize: textMin, maxWidth: 200 }}
            >
              {att.name}
            </Text>
          </Pressable>
        );
      })}
      {viewer ? (
        <ZoomableImageViewer url={viewer.url} name={viewer.name} onClose={() => setViewer(null)} />
      ) : null}
    </View>
  );
}
