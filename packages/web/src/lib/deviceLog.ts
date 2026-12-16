// Answering `patch logs pull` (spec/21): the desktop app uploads its ui.log;
// a browser keeps no developer log and says so.

import { api } from '../api/rest.js';
import { getDesktopBridge } from './desktopBridge.js';

export async function answerDeviceLogRequest(requestId: string, sinceMs: number): Promise<void> {
  try {
    const bridge = getDesktopBridge();
    if (!bridge?.readUiLog) throw new Error('this browser keeps no developer log');
    await api.deviceLogUpload(requestId, { content: await bridge.readUiLog(sinceMs) });
  } catch (e) {
    await api.deviceLogUpload(requestId, { error: (e as Error).message });
  }
}
