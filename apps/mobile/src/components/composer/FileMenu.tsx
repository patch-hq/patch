import { activeFileToken, fileToken, spliceCompletion, useFileChoices } from '@patch/client';
import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { FileRow } from '../files/FileRow';
import { Marked } from '../files/FileSearchResults';
import type { ComposerDraft } from './useComposerDraft';
import type { SlashMenu } from './useSlashMenu';

/** The `@` file list; tapping a row names that file or folder in the message (spec/15 § File references). */
export function FileMenu({
  d,
  slash,
  hostId,
  folder,
}: {
  d: ComposerDraft;
  slash: SlashMenu;
  hostId: string | null;
  folder: string | undefined;
}): React.ReactElement | null {
  const colors = useTheme();
  const token = d.selecting ? null : activeFileToken(d.body, d.cursorPos, slash.chips);
  const choices = useFileChoices(hostId, (folder ?? '').trim(), token?.query ?? null);
  if (token === null || choices === null) return null;
  const { items, error } = choices;
  return (
    <View
      testID="file-menu"
      style={{
        marginBottom: space.xs,
        borderRadius: radii.radius,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        overflow: 'hidden',
        maxHeight: 264,
      }}
    >
      {error !== null || items.length === 0 ? (
        <Text
          testID="file-menu-note"
          style={{
            ...typography.secondary,
            color: error !== null ? colors.red : colors.ink3,
            padding: space.md,
          }}
        >
          {error ?? 'No matching file'}
        </Text>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled">
          {items.map((file) => (
            <FileRow
              key={file.path}
              testID={`file-option-${file.path}`}
              label={file.name}
              name={<Marked text={file.name} query={token.query} />}
              kind={file.kind}
              detail={file.folder}
              stacked
              onPress={() => {
                const { text, cursor } = spliceCompletion(
                  d.body,
                  token.start,
                  d.cursorPos,
                  fileToken(file.path),
                );
                d.setBody(text);
                d.placeCaret(cursor);
              }}
            />
          ))}
        </ScrollView>
      )}
    </View>
  );
}
