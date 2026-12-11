// The one field of an Anthropic key that needs a workspace: its ID, pasted from the Claude Console.

import React from 'react';
import { View } from 'react-native';
import { space } from '../../lib/theme';
import { ButtonRow, Field, SettingsButton } from './ui';

export function WorkspaceForm(props: {
  testID: string;
  initial: string;
  disabled: boolean;
  onSave: (workspaceId: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const { testID, disabled } = props;
  const [draft, setDraft] = React.useState(props.initial);
  return (
    <View style={{ marginTop: space.sm }}>
      <Field
        testID={`${testID}-input`}
        accessibilityLabel="Anthropic workspace ID"
        placeholder="wrkspc_…"
        value={draft}
        onChangeText={setDraft}
        autoFocus
      />
      <ButtonRow>
        <SettingsButton
          testID={`${testID}-save`}
          label="Save"
          disabled={disabled || draft.trim() === ''}
          onPress={() => props.onSave(draft.trim())}
        />
        <SettingsButton
          testID={`${testID}-cancel`}
          label="Cancel"
          variant="quiet"
          onPress={props.onCancel}
        />
      </ButtonRow>
    </View>
  );
}
