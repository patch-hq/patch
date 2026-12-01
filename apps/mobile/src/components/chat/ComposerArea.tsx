import React from 'react';
import { Composer } from '../Composer';
import { Text, View } from 'react-native';
import { space, typography, useTheme } from '../../lib/theme';

/** The read-only mirror line, or the composer. */
export function ComposerArea({
  chatId,
  folder,
  readOnlyMirror,
}: {
  chatId: string;
  folder: string | undefined;
  readOnlyMirror: boolean;
}): React.ReactElement {
  const colors = useTheme();

  return readOnlyMirror ? (
    <View
      testID="composer-readonly"
      style={{
        paddingVertical: space.md,
        paddingHorizontal: space.md,
        backgroundColor: colors.paperRaised,
        borderTopWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      <Text style={{ ...typography.meta, color: colors.ink3, fontStyle: 'italic' }}>
        Read-only transcript — speak to a voice device.
      </Text>
    </View>
  ) : (
    <Composer key={chatId} chatId={chatId} folder={folder} />
  );
}
