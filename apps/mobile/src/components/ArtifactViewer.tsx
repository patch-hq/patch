// ArtifactViewer — full-screen in-app view of a published artifact (spec/15 §
// Artifacts). Mobile has no desktop web panel to dock into, so the in-app view
// IS where every artifact opens. A
// sandboxed WebView loads the artifact with a link on it (lib/servedFile.ts);
// Open in browser hands it to the OS browser for anyone who wants it there.
//
// Wiring: call `openArtifactViewer(path, title)` from the transcript card or
// the artifact bar's chip, and mount `<ArtifactViewerHost />` once on the
// chat-detail screen (the same store + Host split as MessageActions.tsx, so
// both triggers share one modal instance).

import React, { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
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
import { Viewer } from './ui/Viewer';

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

/** Test seam: back to closed. */
export function __resetArtifactViewer(): void {
  useArtifactViewerStore.setState({ artifact: null, rev: 0 });
}

/**
 * `chatId` is the chat the viewer was opened from: messages typed under the page go there. Opened
 * from outside a chat, they go to the artifact's own.
 */
export function ArtifactViewerHost({ chatId }: { chatId?: string }): React.ReactElement | null {
  const colors = useTheme();
  const top = useSafeAreaInsets().top;
  const covered = useCoveredBottom();
  const artifact = useArtifactViewerStore((s) => s.artifact);
  const close = useArtifactViewerStore((s) => s.close);
  const rev = useArtifactViewerStore((s) => s.rev);
  const [sharing, setSharing] = useState(false);
  const [shared, setShared] = useState(false);
  const key = artifact?.key;
  const talkTo = chatId ?? key?.chatId;
  useEffect(() => {
    setSharing(false);
    setShared(false);
  }, [key?.chatId, key?.artifactId]);
  if (artifact === null) return null;
  // A published artifact opens outside the app at the address that needs sign-in.
  const openInBrowser = (): void => {
    if (key) void Linking.openURL(absoluteUrl(artifactAddress(artifact.url)));
    else openOutside(artifact.url, artifact.page);
  };

  return (
    <Viewer testID="artifact-viewer" animationType="slide" onClose={close}>
      {/* A Modal is its own window: the keyboard does not resize it (pad past it) and
          it draws under the status and navigation bars (pad past both). */}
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
        <ServedPage
          url={artifact.url}
          page={artifact.page}
          rev={rev}
          onReload={() => useArtifactViewerStore.setState({ rev: rev + 1 })}
        />
        {talkTo === undefined ? null : <QuickMessageBox chatId={talkTo} />}
      </View>
    </Viewer>
  );
}
