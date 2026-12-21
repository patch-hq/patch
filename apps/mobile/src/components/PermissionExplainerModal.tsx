// Explains why a permission is needed before the OS dialog (permissionGate).

import React from 'react';
import { Text } from 'react-native';
import { space, typography, useTheme } from '../lib/theme';
import { Dialog } from './ui/Dialog';
import { SheetHeader } from './ui/SheetHeader';
import { SettingsButton, ButtonRow } from './settings/ui';
import { PERMISSION_EXPLAINERS, answerExplainer, usePermissionGate } from '../lib/permissionGate';

export function PermissionExplainerModal(): React.ReactElement | null {
  const colors = useTheme();
  const pending = usePermissionGate((s) => s.pending);
  if (!pending) return null;
  const copy = PERMISSION_EXPLAINERS[pending.kind];
  return (
    <Dialog testID="permission-explainer" onClose={() => answerExplainer(false)}>
      <SheetHeader title={copy.title} />
      <Text style={{ ...typography.body, color: colors.ink, marginBottom: space.md }}>
        {copy.body}
      </Text>
      <ButtonRow>
        <SettingsButton
          label="Not now"
          testID="permission-explainer-decline"
          onPress={() => answerExplainer(false)}
        />
        <SettingsButton
          label="Continue"
          testID="permission-explainer-continue"
          onPress={() => answerExplainer(true)}
        />
      </ButtonRow>
    </Dialog>
  );
}
