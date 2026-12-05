// The colour behind the status bar (spec/15 § Safe area). The root wrapper paints
// the top inset `paper`; a screen whose own top bar is white (`paperRaised`: chat
// detail, Jobs, the job editor) turns it white while it is focused, so the strip
// and the bar read as one block instead of a beige band over a white header.

import React from 'react';
import { create } from 'zustand';
import { useFocusEffect } from 'expo-router';

export type StatusBarTone = 'paper' | 'raised';

export const useStatusBarTone = create<{ tone: StatusBarTone }>(() => ({ tone: 'paper' }));

/** Paint the status-bar strip white while this screen is focused. */
export function useRaisedStatusBar(): void {
  useFocusEffect(
    React.useCallback(() => {
      useStatusBarTone.setState({ tone: 'raised' });
      return () => useStatusBarTone.setState({ tone: 'paper' });
    }, []),
  );
}
