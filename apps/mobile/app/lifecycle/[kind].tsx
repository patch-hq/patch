// A cold-storage screen of the Chats tab (spec/15 ## Lifecycle screens), found by
// its `kind` in the wire's view table. Back always returns to the Chats tab.

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { isViewKind } from '@patch/wire';
import { LifecycleScreen } from '../../src/components/lifecycle/LifecycleScreen';

export default function LifecycleRoute(): React.ReactElement {
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  if (!isViewKind(kind)) throw new Error(`unknown lifecycle screen: ${String(kind)}`);
  return <LifecycleScreen kind={kind} />;
}
