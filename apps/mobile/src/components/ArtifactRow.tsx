// A picture of a page, its name and a ⋯ menu: an artifact or a template in the Artifacts screen
// (spec/14 § Artifacts — The library).
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { MoreHorizontal } from 'lucide-react-native';
import { fonts, radii, space, textMin, useTheme } from '../lib/theme';
import { AnchoredMenu, type AnchoredMenuItem } from './AnchoredMenu';
import { ServedImage } from './chat/timeline/FileCards';
import { usePopover } from './ui/Popover';

export function ArtifactRow({
  testID,
  name,
  thumbUrl,
  about,
  menu,
  onOpen,
  onSelect,
}: {
  testID: string;
  name: string;
  thumbUrl: string;
  about: string;
  menu: AnchoredMenuItem[];
  onOpen(): void;
  onSelect(id: string): void;
}): React.ReactElement {
  const colors = useTheme();
  const more = usePopover();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: space.sm,
        borderRadius: radii.radius,
        backgroundColor: colors.paperRaised,
      }}
    >
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`Open ${name}`}
        onPress={onOpen}
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          padding: 10,
        }}
      >
        <ServedImage
          url={thumbUrl}
          resizeMode="cover"
          style={{
            width: 88,
            height: 56,
            borderRadius: radii.sm,
            borderWidth: 1,
            borderColor: colors.lineSoft,
            backgroundColor: colors.bgSoft,
          }}
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ color: colors.ink, fontFamily: fonts.bodyMedium, fontSize: 16 }}
          >
            {name}
          </Text>
          <Text numberOfLines={1} style={{ color: colors.ink3, fontSize: textMin }}>
            {about}
          </Text>
        </View>
      </Pressable>
      <Pressable
        ref={more.ref}
        testID={`${testID}-more`}
        accessibilityRole="button"
        accessibilityLabel={`More for ${name}`}
        onPress={more.open}
        style={{ width: 48, height: 56, alignItems: 'center', justifyContent: 'center' }}
      >
        <MoreHorizontal size={20} color={colors.ink3} />
      </Pressable>
      <AnchoredMenu of={more} items={menu} onSelect={onSelect} />
    </View>
  );
}
