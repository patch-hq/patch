import React from 'react';
import { ScrollView, Switch, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import type { ChatRow } from '../../stores/types';
import { space, useTheme } from '../../lib/theme';
import { toggleDisabled } from '../../lib/chatMeta';
import { ManagerOptions } from '../settings/PreferenceSections';
import { Group } from '../ui/Group';
import { Row } from '../ui/Row';

/** Top of the Manager chat: the Auto manager switch and a collapsed panel of the Manager's options. */
export function ManagerBar({
  chatId,
  row,
}: {
  chatId: string;
  row: ChatRow | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const auto = !(row?.disabled ?? false);
  return (
    <View testID="manager-bar" style={{ marginHorizontal: space.md, marginBottom: space.sm }}>
      <Group>
        <Row
          title="Auto manager"
          right={
            <Switch
              testID="manager-auto"
              accessibilityLabel="Auto manager"
              value={auto}
              onValueChange={() => void toggleDisabled(chatId)}
              trackColor={{ false: colors.divider, true: colors.leafSoft }}
              thumbColor={auto ? colors.leaf : colors.paper}
            />
          }
        />
        <Row
          testID="manager-options-toggle"
          title="Options"
          right={<Chevron size={16} color={colors.ink3} />}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((o) => !o)}
        />
      </Group>
      {open ? (
        <ScrollView
          testID="manager-options-panel"
          nestedScrollEnabled
          style={{ maxHeight: 360, marginTop: space.sm }}
        >
          <ManagerOptions />
        </ScrollView>
      ) : null}
    </View>
  );
}
