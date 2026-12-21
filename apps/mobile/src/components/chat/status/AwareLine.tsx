import React, { type ReactElement } from 'react';
import { Banner } from '../../ui/Banner';
import type { StatusItem } from './types';

/** Something the user must act on (info) or that is broken (danger), as a banner. */
export function AwareLine({ item }: { item: StatusItem }): ReactElement {
  const action = item.actions?.[0];
  return (
    <Banner
      testID={item.testID ?? `status-aware-${item.id}`}
      tone={item.tone === 'broken' ? 'danger' : 'info'}
      icon={item.icon}
      lines={[item.summary]}
      {...(item.onPress === undefined ? {} : { onPress: item.onPress })}
      actions={
        action
          ? [
              {
                label: action.label,
                testID: `${item.testID ?? item.id}-action`,
                onPress: action.onPress,
              },
            ]
          : []
      }
    />
  );
}
