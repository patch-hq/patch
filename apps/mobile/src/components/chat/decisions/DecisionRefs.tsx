// A card's refs (spec/15 § Decision cards): chips, and a Pad shown as its preview with the name under it.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import type { DecisionView } from '@patch/wire';
import { api } from '../../../api/rest';
import { openLink } from '../../../lib/openLink';
import { padRoute } from '../../../lib/pads';
import { radii, space, textMin, useTheme } from '../../../lib/theme';
import { ServedImage } from '../timeline/ServedImage';

type Ref = NonNullable<DecisionView['refs']>[number];

/** What tapping a ref does, or null when the phone cannot open it. */
export function refOpener(r: Ref, push: (href: Href) => void): (() => void) | null {
  if (r.url !== undefined) {
    const url = r.url;
    return /^(?:https?|patch):\/\//i.test(url) ? () => openLink(url) : null;
  }
  if (r.pad !== undefined) {
    const href = padRoute(r.pad) as Href;
    return () => push(href);
  }
  return null;
}

export function DecisionRefs({ refs }: { refs: readonly Ref[] }): React.ReactElement {
  const router = useRouter();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {refs.map((r, i) => (
        <DecisionRef
          key={`${i}-${r.label}`}
          r={r}
          open={refOpener(r, (href) => router.push(href))}
        />
      ))}
    </View>
  );
}

/** A ref chip; a Pad ref shows its thumbnail with the name under it once that loads. */
function DecisionRef({ r, open }: { r: Ref; open: (() => void) | null }): React.ReactElement {
  const colors = useTheme();
  const padId = r.pad;
  const [pad, setPad] = React.useState<{ name: string; thumbUrl: string } | null>(null);
  const [padFailed, setPadFailed] = React.useState(false);
  React.useEffect(() => {
    if (padId === undefined) return;
    let live = true;
    api
      .getPad(padId)
      .then((v) => {
        if (live && v.thumbUrl !== null) setPad({ name: v.name, thumbUrl: v.thumbUrl });
      })
      .catch((e: unknown) => {
        console.error(`Decision card: could not load Pad ${padId}`, e);
        if (live) setPadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [padId]);
  if (pad !== null) {
    return (
      <Pressable
        testID="decision-ref-pad"
        accessibilityRole="link"
        accessibilityLabel={`Open Pad ${pad.name}`}
        onPress={open ?? undefined}
        disabled={!open}
        style={{ width: 160, gap: space.xs }}
      >
        <ServedImage
          url={pad.thumbUrl}
          style={{
            width: 160,
            height: 110,
            borderRadius: radii.sm,
            borderWidth: 1,
            borderColor: colors.divider,
          }}
          resizeMode="cover"
          accessibilityLabel={pad.name}
        />
        <Text numberOfLines={1} style={{ color: colors.ink2, fontSize: textMin }}>
          {pad.name}
        </Text>
      </Pressable>
    );
  }
  return (
    <Pressable
      testID="decision-ref"
      accessibilityRole={open ? 'link' : 'text'}
      disabled={!open}
      onPress={open ?? undefined}
      style={{
        minHeight: 44,
        justifyContent: 'center',
        paddingHorizontal: space.md,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.pill,
      }}
    >
      <Text style={{ color: colors.ink2, fontSize: textMin }}>
        {r.label}
        {padFailed ? (
          <Text testID="decision-pad-error" style={{ color: colors.red }}>
            {'  Preview failed'}
          </Text>
        ) : null}
      </Text>
    </Pressable>
  );
}
