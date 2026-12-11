// The attached files above the input, with the viewer and the annotator they open
// (spec/15 § Composer → Attachments).

import React from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { FileText, Pencil, X } from 'lucide-react-native';
import { apiUrl } from '../../config';
import { radii, space, textMin, useTheme } from '../../lib/theme';
import { useComposerAttachmentStore } from '../../stores/composerAttachmentStore';
import { ImageAnnotatorModal } from '../ImageAnnotatorModal';
import { ZoomableImageViewer } from '../chat/timeline/ZoomableImageViewer';
import type { useComposerAttachments } from './useComposerAttachments';

export function AttachmentChips({
  chatId,
  files,
}: {
  chatId: string;
  files: ReturnType<typeof useComposerAttachments>;
}): React.ReactElement {
  const colors = useTheme();
  const {
    attachments: visibleAttachments,
    attachmentTarget,
    removeAttachment,
    annotating,
    setAnnotating,
    finishAnnotation,
    viewing,
    setViewing,
    sketching,
    setSketching,
    finishSketch,
  } = files;
  return (
    <>
      {/* Removable thumbnails/chips above the input (spec/15 § Composer). */}
      {visibleAttachments.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: space.xs, paddingBottom: space.xs }}
        >
          {visibleAttachments.map((a) => (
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
                // Tap to look at it full screen — also mid-dictation, to talk about it.
                <Pressable
                  testID="composer-attachment-view"
                  onPress={() => {
                    const src = (a.uri ?? a.url)!;
                    setViewing({ url: src.startsWith('/') ? apiUrl(src) : src, name: a.name });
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
                    onPress={() =>
                      useComposerAttachmentStore.getState().retry(chatId, attachmentTarget, a.key)
                    }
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
                  onPress={() => setAnnotating(a)}
                  accessibilityRole="button"
                  accessibilityLabel={`Annotate ${a.name}`}
                  hitSlop={8}
                >
                  <Pencil size={16} color={colors.ink3} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => removeAttachment(a.key)}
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

      {viewing !== null ? (
        <ZoomableImageViewer
          url={viewing.url}
          name={viewing.name}
          onClose={() => setViewing(null)}
        />
      ) : null}
      <ImageAnnotatorModal
        attachment={annotating}
        onDone={finishAnnotation}
        onCancel={() => setAnnotating(null)}
      />
      <ImageAnnotatorModal
        attachment={null}
        sketch={sketching}
        onDone={finishSketch}
        onCancel={() => setSketching(false)}
      />
    </>
  );
}
