import React from 'react';
import { Text, View } from 'react-native';
import { outsideAccessLabel } from '@patch/client';
import type { OutsideAccess } from '@patch/wire/jobs';
import { api } from '../../api/rest';
import { useTheme } from '../../lib/theme';
import { SwitchRow } from '../jobEditor/fields';

/** Full access to what outside content starts, on or off. `changed` re-reads what holds it. */
export function OutsideAccessRow({
  id,
  access,
  changed,
}: {
  id: string;
  access: OutsideAccess | undefined;
  changed: () => unknown;
}): React.ReactElement {
  const colors = useTheme();
  const [error, setError] = React.useState<string | null>(null);
  const set = (full: boolean): void => {
    setError(null);
    void api
      .setOutsideAccess(id, full)
      .then(changed)
      .catch((e: Error) => setError(e.message));
  };
  return (
    <View>
      <SwitchRow
        label={`Outside content: ${outsideAccessLabel(access)}`}
        value={access !== undefined}
        onChange={set}
        testID={`outside-access-${id}`}
      />
      {error !== null ? <Text style={{ color: colors.red }}>{error}</Text> : null}
    </View>
  );
}
