// A link to a screen the app does not have.

import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Link2Off } from 'lucide-react-native';
import { EmptyState } from '../src/components/EmptyState';
import { goHome } from '../src/lib/goBack';
import { useTheme } from '../src/lib/theme';

export default function NotFound(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <View
      testID="not-found"
      style={{ flex: 1, backgroundColor: colors.paper, justifyContent: 'center' }}
    >
      <EmptyState
        icon={Link2Off}
        title="Nothing here"
        body="This link doesn’t open anything in Patch."
        action={{ label: 'Go to Chats', onPress: () => goHome(router) }}
      />
    </View>
  );
}
