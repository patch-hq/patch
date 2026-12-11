import React from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { FileText, Pencil, X } from 'lucide-react-native';
import { apiUrl } from '../../config';
import { radii, space, textMin, useTheme } from '../../lib/theme';
import { ImageAnnotatorModal } from '../ImageAnnotatorModal';
import { ZoomableImageViewer } from '../chat/timeline/ZoomableImageViewer';
import type { Attachments } from './useAttachments';

/** Removable chips above the input, and the viewer and annotator they open. */
export function AttachmentStrip({
  att,
  disabled,
}: {
  att: Attachments;
  /** Held while the new chat is being created. */
  disabled: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <>
      {att.visible.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: space.xs, paddingBottom: space.xs }}
          style={{ opacity: disabled ? 0.6 : 1 }}
        >
          {att.visible.map((a) => (
            <View
              key={a.key}
              testID="composer-attachment"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.xs,
                paddingHorizontal: space.xs,
                paddingVertical: 4,
                borderRadius: radii.sm,
                borderWidth: 1,
                borderColor: a.status === 'failed' ? colors.red : colors.divider,
                backgroundColor: colors.paper,
                maxWidth: 220,
              }}
            >
              {a.kind === 'image' && (a.uri ?? a.url) ? (
                <Pressable
                  testID="composer-attachment-view"
                  onPress={() => {
                    const src = (a.uri ?? a.url)!;
                    att.setViewing({ url: src.startsWith('/') ? apiUrl(src) : src, name: a.name });
                  }}
                  accessibilityRole="imagebutton"
                  accessibilityLabel={`View ${a.name}`}
                >
                  <Image
                    source={{ uri: a.uri ?? a.url }}
                    style={{ width: 36, height: 36, borderRadius: 4 }}
                  />
                </Pressable>
              ) : (
                <FileText size={18} color={colors.ink2} />
              )}
              <Text
                numberOfLines={1}
                style={{ color: colors.ink2, fontSize: textMin, flexShrink: 1 }}
              >
                {a.name}
              </Text>
              {a.status === 'failed' ? (
                <>
                  <Text style={{ color: colors.red, fontSize: textMin }}>Not uploaded</Text>
                  <Pressable
                    testID="composer-attachment-retry"
                    onPress={() => att.retry(a.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Retry ${a.name}`}
                    hitSlop={8}
                  >
                    <Text style={{ color: colors.leaf, fontSize: textMin }}>Retry</Text>
                  </Pressable>
                </>
              ) : null}
              {a.kind === 'image' ? (
                <Pressable
                  onPress={() => att.setAnnotating(a)}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel={`Annotate ${a.name}`}
                  hitSlop={8}
                >
                  <Pencil size={16} color={colors.ink3} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => att.remove(a.key)}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${a.name}`}
                hitSlop={8}
              >
                <X size={16} color={colors.ink3} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
      {att.viewing !== null ? (
        <ZoomableImageViewer
          url={att.viewing.url}
          name={att.viewing.name}
          onClose={() => att.setViewing(null)}
        />
      ) : null}
      <ImageAnnotatorModal
        attachment={att.annotating}
        onDone={att.finishAnnotation}
        onCancel={() => att.setAnnotating(null)}
      />
      <ImageAnnotatorModal
        attachment={null}
        sketch={att.sketching}
        onDone={att.finishSketch}
        onCancel={() => att.setSketching(false)}
      />
    </>
  );
}
