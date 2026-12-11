import { useEffect } from 'react';
import { useLayoutStore } from '../../stores/layoutStore.js';

export function useTabDirty(tabId: string, dirty: boolean): void {
  useEffect(() => useLayoutStore.getState().setDirty(tabId, dirty), [tabId, dirty]);
  useEffect(() => () => useLayoutStore.getState().setDirty(tabId, false), [tabId]);
}
