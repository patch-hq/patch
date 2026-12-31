// A link someone wrote into content, and plain text with every address in it such a link.

import React from 'react';
import { Text, View, type TextProps, type TextStyle } from 'react-native';
import { ExternalLink } from 'lucide-react-native';
import { splitLinks } from '@patch/wire';
import { canOpenLink, routeLink } from '../../lib/linkRouter';
import { openLink } from '../../lib/openLink';
import { useTheme } from '../../lib/theme';
import { copyMessageText } from '../MessageActions';

export function LinkText({
  href,
  style,
  icon = false,
  testID,
  children,
}: {
  href: string;
  style: TextStyle;
  /** End a link that opens the browser with an icon that says so (spec/14 § Message links). */
  icon?: boolean;
  testID?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Text
      testID={testID}
      accessibilityRole="link"
      style={style}
      onPress={() => openLink(href)}
      onLongPress={() => void copyMessageText(href)}
    >
      {children}
      {icon && routeLink(href).kind === 'browser' ? (
        // Inside a line of Text only a View's own box is laid out: a margin is ignored.
        <View style={{ paddingLeft: 2, transform: [{ translateY: 1 }] }}>
          <ExternalLink testID="link-external" size={13} color={style.color} />
        </View>
      ) : null}
    </Text>
  );
}

/** A Text whose words may hold addresses. */
export function LinkedText({ text, ...props }: TextProps & { text: string }): React.ReactElement {
  const colors = useTheme();
  const style = { color: colors.leaf, textDecorationLine: 'underline' } as const;
  return (
    <Text {...props}>
      {splitLinks(text, canOpenLink).map((seg, i) =>
        seg.href === null ? (
          seg.text
        ) : (
          <LinkText key={i} testID="text-link" href={seg.href} style={style}>
            {seg.text}
          </LinkText>
        ),
      )}
    </Text>
  );
}
