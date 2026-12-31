import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, X } from 'lucide-react-native';
import type { Gallery, Preview } from '@patch/client';
import { useCoveredBottom } from '../../lib/keyboardInset';
import { isRelayed } from '../../lib/servedFile';
import { fixed, radii, space, typography } from '../../lib/theme';
import { openOutside, openServed } from '../ArtifactViewer';
import { copyImageToClipboard } from '../MessageActions';
import { QuickMessageBox } from '../QuickMessageBox';
import { ServedPage } from '../ServedPage';
import { Viewer } from '../ui/Viewer';
import { ZoomableImage } from './ZoomableImage';

/**
 * A gallery full screen (spec/14 § Previews): the arrows under a preview step through it, and so does a
 * swipe across a picture. `chatId` is the chat it was opened from: what is typed under a page goes there.
 */
export function PreviewViewer({
  gallery,
  chatId,
}: {
  gallery: Gallery;
  chatId?: string;
}): React.ReactElement {
  const { previews, index, step, close } = gallery;
  const insets = useSafeAreaInsets();
  const coveredBottom = useCoveredBottom();
  const preview = previews[index]!;
  const isPage = preview.kind === 'page';
  return (
    <Viewer testID="preview-viewer" transparent animationType="fade" onClose={close}>
      {/* A Modal is its own window: the keyboard does not resize it, and it draws under the system bars. */}
      <View
        testID="preview-frame"
        style={{
          flex: 1,
          backgroundColor: fixed.lightbox,
          paddingTop: insets.top,
          paddingBottom: coveredBottom,
        }}
      >
        <View style={{ ...bar, zIndex: 1 }}>
          <Text
            testID="preview-name"
            numberOfLines={1}
            style={{ ...typography.meta, color: fixed.onShade, flex: 1 }}
          >
            {preview.name}
          </Text>
          {preview.kind === 'image' ? (
            <RoundButton
              label="Copy image"
              icon={Copy}
              onPress={() => void copyImageToClipboard(preview.url)}
            />
          ) : preview.kind === 'pdf' || isRelayed() ? null : (
            <RoundButton
              label="Open in browser"
              icon={ExternalLink}
              onPress={() => openOutside(preview.file ?? preview.url, isPage)}
            />
          )}
          <RoundButton label="Close viewer" icon={X} onPress={close} />
        </View>
        <PreviewBody key={preview.url} preview={preview} onSwipe={step} />
        {isPage && chatId !== undefined ? <QuickMessageBox chatId={chatId} /> : null}
        {previews.length > 1 ? (
          <View style={{ ...bar, justifyContent: 'space-between', zIndex: 1 }}>
            <RoundButton
              label="Previous"
              icon={ChevronLeft}
              disabled={index === 0}
              onPress={() => step(-1)}
            />
            <Text testID="preview-position" style={{ ...typography.meta, color: fixed.onShade }}>
              {index + 1} of {previews.length}
            </Text>
            <RoundButton
              label="Next"
              icon={ChevronRight}
              disabled={index === previews.length - 1}
              onPress={() => step(1)}
            />
          </View>
        ) : null}
      </View>
    </Viewer>
  );
}

const bar = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: space.sm,
  paddingHorizontal: space.md,
  paddingVertical: space.sm,
} as const;

function PreviewBody({
  preview,
  onSwipe,
}: {
  preview: Preview;
  onSwipe: (delta: -1 | 1) => void;
}): React.ReactElement {
  const [rev, setRev] = React.useState(0);
  const { kind, url, name } = preview;
  if (kind === 'image') return <ZoomableImage url={url} name={name} onSwipe={onSwipe} />;
  if (kind === 'pdf') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md }}>
        <FileText size={56} color={fixed.onShade} />
        <Pressable
          testID="preview-open-pdf"
          onPress={() => openServed(url, name)}
          accessibilityRole="button"
          style={{
            minHeight: 44,
            justifyContent: 'center',
            paddingHorizontal: space.md,
            borderRadius: radii.pill,
            backgroundColor: fixed.onShade,
          }}
        >
          <Text style={{ ...typography.meta, color: fixed.shadow }}>Open PDF</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: fixed.onShade }}>
      <ServedPage url={url} page={kind === 'page'} rev={rev} onReload={() => setRev(rev + 1)} />
    </View>
  );
}

function RoundButton({
  label,
  icon: Icon,
  disabled = false,
  onPress,
}: {
  label: string;
  icon: typeof X;
  disabled?: boolean;
  onPress: () => void;
}): React.ReactElement {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={space.xs}
      style={{
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: fixed.control,
      }}
    >
      <Icon size={22} color={fixed.onShade} opacity={disabled ? 0.35 : 1} />
    </Pressable>
  );
}
