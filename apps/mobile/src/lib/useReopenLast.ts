// The Files tab reopens where the user left it (spec/15 § Files): the first time it is shown after the
// app starts it goes to the last folder or file; every later time it is shown, the user is at the top
// level, so there is nothing to reopen next time.

import { useNavStore } from '@patch/client';
import { useFocusEffect, useRouter } from 'expo-router';
import React from 'react';
import { fileRoute, folderRoute } from './filesRoutes';

let reopened = false;

/** For tests: the next focus counts as the first since the app started. */
export function resetReopen(): void {
  reopened = false;
}

export function useReopenLast(): void {
  const router = useRouter();
  useFocusEffect(
    React.useCallback(() => {
      const { last, setLast } = useNavStore.getState();
      if (!reopened && last) {
        reopened = true;
        router.push(
          last.kind === 'dir'
            ? folderRoute(last.hostId, last.path)
            : fileRoute(last.hostId, last.path),
        );
        return;
      }
      reopened = true;
      setLast(null);
    }, [router]),
  );
}
