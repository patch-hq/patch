import React from 'react';
import type { AttachmentRef } from '@patch/wire';
import { FileText } from 'lucide-react-native';
import type { LocalAttachment } from '../../../stores/chatStore';
import { Pressable, Text, View } from 'react-native';
import { ServedImage } from './FileCards';
import { ZoomableImageViewer } from './ZoomableImageViewer';
import { apiUrl } from '../../../config';
import { openServed } from '../../ArtifactViewer';
import { radii, space, textMin, useTheme } from '../../../lib/theme';

// Inline attachments of a user turn (spec/15 § Composer). Images open the in-app zoom viewer; other files
// are chips that open the served copy. A turn sent from this phone passes its LOCAL files (drawn from
// `uri`) plus, once uploaded, the matching `refs` index for index: a file chip does nothing until there is one.
export function MessageAttachments({
  chatId,
  attachments,
  refs,
  onGreen,
}: {
  chatId: string;
  attachments: AttachmentRef[] | LocalAttachment[];
  refs?: AttachmentRef[];
  onGreen: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const chipFg = onGreen ? colors.onAccent : colors.ink2;
  const [viewer, setViewer] = React.useState<{ url: string; name: string } | null>(null);
  const served = (ref: AttachmentRef): string =>
    apiUrl(`/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(ref.id)}`);
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs }}>
      {attachments.map((att: AttachmentRef | LocalAttachment, i) => {
        const ref = 'uri' in att ? refs?.[i] : att;
        const itemKey = `${i}-${att.name}`;
        if (att.kind === 'image') {
          const url = 'uri' in att ? att.uri : served(att);
          return (
            <Pressable
              key={itemKey}
              onPress={() => setViewer({ url, name: att.name })}
              accessibilityRole="imagebutton"
              accessibilityLabel={`View ${att.name}`}
            >
              <ServedImage
                url={url}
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
              borderColor: onGreen ? colors.onAccentLine : colors.divider,
            }}
            accessibilityRole="link"
            accessibilityLabel={att.name}
          >
            <FileText size={14} color={chipFg} />
            <Text numberOfLines={1} style={{ color: chipFg, fontSize: textMin, maxWidth: 200 }}>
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
