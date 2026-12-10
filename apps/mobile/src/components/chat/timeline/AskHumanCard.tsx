import React from 'react';
import * as Clipboard from 'expo-clipboard';
import { Hand } from 'lucide-react-native';
import { Linking, Text, View } from 'react-native';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { splitActionText } from '@patch/wire';

export function ActionText({ text }: { text: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text style={{ ...typography.body, color: colors.ink }} selectable>
      {splitActionText(text).map((seg, i) => {
        if (seg.kind === 'link') {
          return (
            <Text
              key={i}
              testID="ask-human-link"
              accessibilityRole="link"
              style={{ color: colors.leaf, textDecorationLine: 'underline' }}
              onPress={() => void Linking.openURL(seg.href)}
            >
              {seg.text}
            </Text>
          );
        }
        if (seg.kind === 'code') {
          return (
            <Text
              key={i}
              testID="ask-human-code"
              accessibilityRole="button"
              accessibilityLabel={`Copy code ${seg.text}`}
              style={{ ...typography.code, color: colors.leaf }}
              onPress={() => void Clipboard.setStringAsync(seg.text)}
            >
              {seg.text}
            </Text>
          );
        }
        return seg.text;
      })}
    </Text>
  );
}

export function AskHumanCard({
  task,
  why,
}: {
  task: string;
  why: string | undefined;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="ask-human-card"
      style={{
        backgroundColor: colors.paperRaised,
        borderColor: colors.lineSoft,
        borderWidth: 1,
        borderRadius: radii.lg,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        marginBottom: space.sm,
        flexDirection: 'row',
        gap: space.sm,
      }}
    >
      <Hand size={14} color={colors.leaf} style={{ marginTop: 4 }} />
      <View style={{ flex: 1, gap: space.xs }}>
        <ActionText text={task} />
        {why ? <ActionText text={why} /> : null}
      </View>
    </View>
  );
}
