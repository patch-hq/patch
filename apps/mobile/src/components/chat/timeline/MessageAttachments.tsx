import React from 'react';
import { FileText } from 'lucide-react-native';
import { sentAttachments, useOpenPreview, type ChatEventEntry } from '@patch/client';
import { Pressable, Text, View } from 'react-native';
import { ServedImage } from './ServedImage';
import { MESSAGE_LONG_PRESS_MS, useMessageMenu } from '../../MessageActions';
import { openServed } from '../../ArtifactViewer';
import { radii, space, textMin, useTheme } from '../../../lib/theme';

// Inline attachments of a user turn (spec/15 § Composer). Images open in the chat's gallery; other files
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
  const openPreview = useOpenPreview();
  const openMenu = useMessageMenu();
  const files = sentAttachments(chatId, entry);
  if (files.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs }}>
      {files.map(({ name, served, preview }, i) => {
        const itemKey = `${i}-${name}`;
        if (preview?.kind === 'image') {
          return (
            <Pressable
              key={itemKey}
              onPress={() => openPreview(preview.url)}
              onLongPress={openMenu}
              delayLongPress={MESSAGE_LONG_PRESS_MS}
              accessibilityRole="imagebutton"
              accessibilityLabel={`View ${name}`}
            >
              <ServedImage
                url={preview.url}
                name={name}
                style={{ width: 180, height: 180, borderRadius: radii.sm }}
                resizeMode="cover"
                accessibilityLabel={name}
              />
            </Pressable>
          );
        }
        return (
          <Pressable
            key={itemKey}
            disabled={served === undefined}
            onPress={() => {
              if (served !== undefined) openServed(served, name);
            }}
            onLongPress={openMenu}
            delayLongPress={MESSAGE_LONG_PRESS_MS}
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
            accessibilityLabel={name}
          >
            <FileText size={14} color={colors.ink2} />
            <Text
              numberOfLines={1}
              style={{ color: colors.ink2, fontSize: textMin, maxWidth: 200 }}
            >
              {name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
