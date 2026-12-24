// The colour behind the status bar (spec/15 § Safe area). The root wrapper paints
// the top inset `paper`; a screen whose own top bar is white (`paperRaised`: chat
// detail, Jobs, the job editor) turns it white while it is focused, so the strip
// and the bar read as one block instead of a beige band over a white header.

import React from 'react';
import { createDeviceStore } from '@patch/client';
import { useFocusEffect } from 'expo-router';

type StatusBarTone = 'paper' | 'raised';

export const useStatusBarTone = createDeviceStore<{ tone: StatusBarTone }>(
  'how this device draws its status bar',
  () => ({ tone: 'paper' }),
);

/** Paint the status-bar strip white while this screen is focused. */
export function useRaisedStatusBar(): void {
  useFocusEffect(
    React.useCallback(() => {
      useStatusBarTone.setState({ tone: 'raised' });
      return () => useStatusBarTone.setState({ tone: 'paper' });
    }, []),
  );
}
