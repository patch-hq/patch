// Preload for the first-run window (src/setup/setup.html): the page's whole
// connection to the shell. It can answer whether to move the app to
// Applications, make one choice, and be told how it is going; it can reach
// nothing else.

import { contextBridge, ipcRenderer } from 'electron';

type Choice =
  | { kind: 'local'; name: string }
  | { kind: 'code'; code: string; host: { name: string } }
  | { kind: 'remote'; input: string; host?: { name: string } };

contextBridge.exposeInMainWorld('patchSetup', {
  move(yes: boolean): void {
    ipcRenderer.send('patch:setup:move', yes === true);
  },
  choose(choice: Choice): void {
    ipcRenderer.send('patch:setup:choose', choice);
  },
  defaultName(): Promise<string> {
    return ipcRenderer.invoke('patch:setup:default-name') as Promise<string>;
  },
  onProgress(cb: (message: string) => void): void {
    ipcRenderer.on('patch:setup:progress', (_e, message: string) => cb(message));
  },
  onFail(cb: (message: string, detail?: string) => void): void {
    ipcRenderer.on('patch:setup:fail', (_e, message: string, detail?: string) =>
      cb(message, detail),
    );
  },
});
