import { useSyncExternalStore } from 'react';
import { linkWait } from '@patch/wire';

/** True while a voice upload waits for the connection. */
export const useLinkWait = (): boolean => useSyncExternalStore(linkWait.subscribe, linkWait.get);
