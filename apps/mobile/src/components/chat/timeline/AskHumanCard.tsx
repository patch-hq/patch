import React from 'react';
import * as Clipboard from 'expo-clipboard';
import { Hand } from 'lucide-react-native';
import { Text } from 'react-native';
import { canOpenLink } from '../../../lib/linkRouter';
import { space, typography, useTheme } from '../../../lib/theme';
import { LinkText } from '../../markdown/LinkedText';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { splitActionText } from '@patch/wire';

export function ActionText({ text }: { text: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text style={{ ...typography.body, color: colors.ink }} selectable>
      {splitActionText(text, canOpenLink).map((seg, i) => {
        if (seg.kind === 'link') {
          return (
            <LinkText
              key={i}
              testID="ask-human-link"
              href={seg.href}
              style={{ color: colors.leaf, textDecorationLine: 'underline' }}
            >
              {seg.text}
            </LinkText>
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

/** What the agent needs the person to do, and why. */
export function AskHumanCard({
  task,
  why,
}: {
  task: string;
  why: string | undefined;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Group testID="ask-human-card" style={{ marginBottom: space.sm }}>
      <Row
        leading={<Hand size={16} color={colors.leaf} />}
        title={<ActionText text={task} />}
        subtitle={why ? <ActionText text={why} /> : undefined}
      />
    </Group>
  );
}
