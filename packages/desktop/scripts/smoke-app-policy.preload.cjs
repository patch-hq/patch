// What preload.ts gives the page that the policy smoke needs: the server the
// page talks to. It also tells the smoke of every request the policy refuses.
const { contextBridge, ipcRenderer } = require('electron');

const server = process.argv.find((a) => a.startsWith('--smoke-server='));
if (server) contextBridge.exposeInMainWorld('patch', { serverOrigin: server.split('=')[1] });
document.addEventListener('securitypolicyviolation', (e) =>
  ipcRenderer.send('smoke:violation', `${e.violatedDirective} refused ${e.blockedURI}`),
);
