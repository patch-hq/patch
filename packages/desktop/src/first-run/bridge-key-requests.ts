// The window's and the updater's requests to a relayed server go to this app's own bridge on
// 127.0.0.1, which answers only a caller holding its key (@patch/wire/bridge-key). A page cannot
// read the key, so the shell adds it as each request leaves.

import { bridgeHeaders } from '@patch/wire/bridge-key';
import type { Session } from 'electron';

export function keyBridgeRequests(ses: Session, patchHome: string): void {
  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    let key: Record<string, string>;
    try {
      key = bridgeHeaders(details.url, patchHome);
    } catch (err) {
      console.error('[patch] request refused:', (err as Error).message);
      callback({ cancel: true });
      return;
    }
    callback({ requestHeaders: { ...details.requestHeaders, ...key } });
  });
}
