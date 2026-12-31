import React from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { FileText } from 'lucide-react-native';
import { fitFiles, type ReadFile, type ReadPreview } from '@patch/wire/rows';
import { useOpenFile } from '../../../lib/workspace';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { ServedImage } from './ServedImage';
import { ZoomableImageViewer } from './ZoomableImageViewer';

const SLOTS = 3;
const THUMB_HEIGHT = 76;
const PAGE_SCALE = 0.43;

/** The files a tool box read, as a row of small previews (spec/14 § Main chat panel — Files read). */
export function ReadStrip({
  hostId,
  files,
  onMore,
}: {
  hostId: string | undefined;
  files: readonly ReadFile[];
  onMore: () => void;
}): React.ReactElement | null {
  const openFile = useOpenFile();
  const [viewing, setViewing] = React.useState<{ url: string; name: string } | null>(null);
  if (files.length === 0) return null;
  const { shown, more } = fitFiles(files, SLOTS);
  const press = ({ path, name, preview }: ReadFile): (() => void) | undefined => {
    if (preview.kind === 'image') return () => setViewing({ url: preview.image.src, name });
    return hostId === undefined ? undefined : () => openFile(hostId, path);
  };
  return (
    <View
      testID="read-strip"
      style={{
        flexDirection: 'row',
        gap: 10,
        paddingHorizontal: space.md + 2,
        paddingTop: 2,
        paddingBottom: space.md,
      }}
    >
      {shown.map((file) => (
        <Tile key={file.path} label={file.name} name={file.name} onPress={press(file)}>
          <Thumb name={file.name} preview={file.preview} />
        </Tile>
      ))}
      {more > 0 ? (
        <Tile label={`${more} more files`} onPress={onMore}>
          <More count={more} />
        </Tile>
      ) : null}
      {viewing ? (
        <ZoomableImageViewer
          url={viewing.url}
          name={viewing.name}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </View>
  );
}

function Tile({
  label,
  name,
  onPress,
  children,
}: {
  label: string;
  name?: string;
  onPress: (() => void) | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID="read-tile"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ flex: 1, maxWidth: 104 }}
    >
      <View
        style={{
          height: THUMB_HEIGHT,
          overflow: 'hidden',
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: colors.divider,
          borderRadius: radii.sm,
          backgroundColor: colors.bgSoft,
        }}
      >
        {children}
      </View>
      {name !== undefined ? (
        <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3, marginTop: 4 }}>
          {name}
        </Text>
      ) : null}
    </Pressable>
  );
}

function More({ count }: { count: number }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.ink2 }}>+{count}</Text>
  );
}

function Thumb({ name, preview }: { name: string; preview: ReadPreview }): React.ReactElement {
  const colors = useTheme();
  switch (preview.kind) {
    case 'reading':
      return <Pulse />;
    case 'image': {
      const { src } = preview.image;
      return (
        <ServedImage
          url={src.startsWith('/') ? `${src}?w=320` : src}
          name={name}
          resizeMode="cover"
          style={{ width: '100%', height: '100%' }}
        />
      );
    }
    case 'text':
      return (
        <Text
          allowFontScaling={false}
          importantForAccessibility="no"
          // The page in miniature: set at its normal size and shrunk whole. Wider than the tile, so
          // a long line is cut by its edge rather than wrapped.
          style={{
            ...typography.code,
            position: 'absolute',
            top: 7,
            left: space.sm,
            width: 1000,
            color: colors.ink2,
            transformOrigin: 'top left',
            transform: [{ scale: PAGE_SCALE }],
          }}
        >
          {preview.text}
        </Text>
      );
    case 'file':
      return <FileText size={26} color={colors.ink3} />;
  }
}

function Pulse(): React.ReactElement {
  const colors = useTheme();
  const opacity = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return (
    <Animated.View
      testID="read-pulse"
      style={{ width: '100%', height: '100%', backgroundColor: colors.divider, opacity }}
    />
  );
}
