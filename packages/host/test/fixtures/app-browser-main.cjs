// The Patch app's agent browser (packages/desktop/src/agent-browser.ts) alone in Electron, for app-browser.test.ts.
const { app, BrowserWindow, session } = require('electron');
const { AgentBrowser } = require(process.env.DESKTOP_DIST + '/agent-browser.js');
const { guardEverySession } = require(process.env.DESKTOP_DIST + '/permissions.js');
app.commandLine.appendSwitch('disable-gpu');
// A microphone and camera to be refused: with none, every request fails the same way.
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
// As main.ts does.
guardEverySession(app);

/** A web tab, held by a window as the app's own holds one, on the page that says what it may use. */
function webTab(name, partition) {
  const win = new BrowserWindow({ width: 600, height: 400, webPreferences: { webviewTag: true } });
  const tag = `<webview src="${process.env.SITE}/allowed?tab=${name}" partition="${partition}"></webview>`;
  void win.loadURL(`data:text/html,${encodeURIComponent(tag)}`);
}

app.whenReady().then(async () => {
  webTab('web', 'persist:patch-agent-browser');
  // Electron as it is with no rule at all.
  const bare = session.fromPartition('bare');
  bare.setPermissionRequestHandler(null);
  bare.setPermissionCheckHandler(null);
  webTab('bare', 'bare');
  const ab = new AgentBrowser({
    endpointFile: process.env.ENDPOINT_FILE,
    appPath: process.execPath,
    version: 'test',
    log: (m, e) => console.log(m, e ?? ''),
    onUserInput: () => {},
  });
  await ab.start();
  console.log('AGENT BROWSER UP');
});
app.on('window-all-closed', () => {});
