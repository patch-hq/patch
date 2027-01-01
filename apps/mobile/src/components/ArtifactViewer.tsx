// ArtifactViewer — full-screen in-app view of a published artifact (spec/15 §
// Artifacts). Mobile has no desktop web panel to dock into, so the in-app view
// IS where every artifact opens. A
// sandboxed WebView loads the artifact with a link on it (lib/servedFile.ts);
// Open in browser hands it to the OS browser for anyone who wants it there.
//
// Wiring: call `openArtifactViewer(path, title)` from anywhere; the root layout
// mounts the one `<ArtifactViewerHost />`. It is a view over the screens and not a
// Modal, whose content is destroyed when it closes: the last few pages stay loaded,
// so going back to one shows it at once.

import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  BackHandler,
  Keyboard,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { QuickMessageBox } from './QuickMessageBox';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCoveredBottom } from '../lib/keyboardInset';
import { ExternalLink, Share2, X } from 'lucide-react-native';
import { ServedPage } from './ServedPage';
import { ArtifactSharePanel } from './ArtifactSharePanel';
import type { ArtifactKey } from '../lib/pads';
import { space, typography, useTheme } from '../lib/theme';
import { pageLink } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { absoluteUrl, isRelayed, servedUrl } from '../lib/servedFile';
import { useUiStore } from '../stores/uiStore';
import { artifactAddress, useArtifactViewerStore } from '../stores/artifactViewerStore';
import { registerViewer } from '../lib/openViewers';
import { useCurrentRoute } from '../lib/currentRoute';
import { positionFromRoute } from '../lib/viewPosition';

/** Open the full-screen artifact viewer for the file at the server path `url`. */
export function openArtifactViewer(
  url: string,
  title: string,
  key?: ArtifactKey,
  page?: boolean,
): void {
  useArtifactViewerStore.getState().open(url, title, key, page);
}

/** Hand the file at `address` to the OS, with a link on it; `page` as in the viewer. */
export function openOutside(address: string, page = false): void {
  const url =
    page && address.startsWith('/') ? pageLink(address).then(absoluteUrl) : servedUrl(address);
  url
    .then((u) => Linking.openURL(u))
    .catch((e: Error) => useUiStore.getState().pushError(errorCopy.failed('open'), { detail: e }));
}

/**
 * Open a served file the best way this route allows: handed to the OS on a
 * direct route, shown in the in-app viewer on a relayed one (the OS cannot reach
 * a server that is only there through the tunnel).
 */
export function openServed(url: string, title: string): void {
  if (isRelayed()) openArtifactViewer(url, title, undefined, false);
  else openOutside(url);
}

/** Test seam: back to closed, with nothing loaded. */
export function __resetArtifactViewer(): void {
  useArtifactViewerStore.setState({ pages: [], isOpen: false });
}

const SLIDE_MS = 250;

/** Slides the viewer up as it opens and down as it closes; `drawn` until it is out of sight. */
function useSlide(isOpen: boolean): {
  drawn: boolean;
  offset: Animated.AnimatedInterpolation<number>;
} {
  const { height } = useWindowDimensions();
  const up = useRef(new Animated.Value(0)).current;
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (isOpen) setLeaving(true);
    const slide = Animated.timing(up, {
      toValue: isOpen ? 1 : 0,
      duration: SLIDE_MS,
      useNativeDriver: true,
    });
    slide.start(({ finished }) => {
      if (finished && !isOpen) setLeaving(false);
    });
    return () => slide.stop();
  }, [isOpen, up]);
  return {
    drawn: isOpen || leaving,
    offset: up.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }),
  };
}

/**
 * What is typed under the page goes to the chat the viewer was opened from. Opened from outside a
 * chat, it goes to the artifact's own.
 */
export function ArtifactViewerHost(): React.ReactElement | null {
  const colors = useTheme();
  const top = useSafeAreaInsets().top;
  const covered = useCoveredBottom();
  const { pages, isOpen, close, reload, gone } = useArtifactViewerStore();
  const { drawn, offset } = useSlide(isOpen);
  const [sharing, setSharing] = useState(false);
  const [shared, setShared] = useState(false);
  const under = positionFromRoute(useCurrentRoute().pathname, {}, null);
  const artifact = pages[0];
  const key = artifact?.key;
  const talkTo = under?.page === 'chat' ? under.id : key?.chatId;
  useEffect(() => {
    setSharing(false);
    setShared(false);
  }, [isOpen, artifact?.id]);
  useEffect(() => {
    if (!isOpen) return;
    Keyboard.dismiss();
    const unregister = registerViewer(close);
    const press = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => {
      Keyboard.dismiss();
      unregister();
      press.remove();
    };
  }, [isOpen, close]);
  if (artifact === undefined) return null;
  // A published artifact opens outside the app at the address that needs sign-in.
  const openInBrowser = (): void => {
    if (key) void Linking.openURL(absoluteUrl(artifactAddress(artifact.url)));
    else openOutside(artifact.url, artifact.page);
  };

  return (
    <Animated.View
      testID="artifact-viewer"
      accessibilityViewIsModal
      style={[
        StyleSheet.absoluteFill,
        { display: drawn ? 'flex' : 'none', transform: [{ translateY: offset }] },
      ]}
    >
      {/* It fills the window, under the system bars and the keyboard: pad past all of them. */}
      <View
        testID="artifact-viewer-frame"
        style={{
          flex: 1,
          backgroundColor: colors.paper,
          paddingTop: top,
          paddingBottom: covered,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: space.sm,
            paddingVertical: space.sm,
            borderBottomWidth: 1,
            borderColor: colors.divider,
          }}
        >
          <Text
            testID="artifact-viewer-title"
            numberOfLines={1}
            style={{ ...typography.title, color: colors.ink, flex: 1 }}
          >
            {artifact.title}
          </Text>
          {key ? (
            <Pressable
              testID="artifact-viewer-share"
              onPress={() => setSharing((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel="Share"
              accessibilityState={{ expanded: sharing }}
              hitSlop={space.sm}
              style={{ padding: space.sm }}
            >
              <Share2 size={20} color={shared ? colors.leaf : colors.ink} />
            </Pressable>
          ) : null}
          {isRelayed() ? null : (
            <Pressable
              testID="artifact-viewer-open-browser"
              onPress={openInBrowser}
              accessibilityRole="button"
              accessibilityLabel="Open in browser"
              hitSlop={space.sm}
              style={{ padding: space.sm }}
            >
              <ExternalLink size={20} color={colors.ink} />
            </Pressable>
          )}
          <Pressable
            testID="artifact-viewer-close"
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Close artifact"
            hitSlop={space.sm}
            style={{ padding: space.sm }}
          >
            <X size={22} color={colors.ink} />
          </Pressable>
        </View>
        {key && sharing ? <ArtifactSharePanel artifact={key} onShared={setShared} /> : null}
        {pages.map((p) => (
          <View key={p.id} style={{ flex: 1, display: p === artifact ? 'flex' : 'none' }}>
            <ServedPage
              url={p.url}
              page={p.page}
              rev={p.rev}
              onReload={() => reload(p.id)}
              onGone={() => gone(p.id)}
            />
          </View>
        ))}
        {talkTo === undefined ? null : (
          <QuickMessageBox key={`${talkTo}#${artifact.id}`} chatId={talkTo} />
        )}
      </View>
    </Animated.View>
  );
}
