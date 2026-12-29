// Run by osascript (JavaScript), never by Node: `osascript -l JavaScript window.js <folder> <state>`.
// Shows update-window.html#<state> in a floating window until it is killed or a button is
// pressed, whose value it prints.
ObjC.import('Cocoa');
ObjC.import('WebKit');

const WIDTH = 340;

function run([folder, state]) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);

  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, WIDTH, 1),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskFullSizeContentView,
    $.NSBackingStoreBuffered,
    false,
  );
  win.title = 'Patch';
  win.titleVisibility = $.NSWindowTitleHidden;
  win.titlebarAppearsTransparent = true;
  win.level = $.NSFloatingWindowLevel;

  // A WKScriptMessageHandler, undeclared: that protocol cannot be looked up from a script.
  ObjC.registerSubclass({
    name: 'PatchUpdateWindowMessages',
    methods: {
      'userContentController:didReceiveScriptMessage:': {
        types: ['void', ['id', 'id']],
        implementation: (_controller, message) => {
          const { height, answer } = ObjC.deepUnwrap(message.body);
          if (answer) {
            $.NSFileHandle.fileHandleWithStandardOutput.writeData(
              $(answer).dataUsingEncoding($.NSUTF8StringEncoding),
            );
            app.terminate(null);
            return;
          }
          win.setContentSize($.NSMakeSize(WIDTH, height));
          win.center;
          win.makeKeyAndOrderFront(null);
          app.activateIgnoringOtherApps(true);
        },
      },
    },
  });

  const config = $.WKWebViewConfiguration.alloc.init;
  config.userContentController.addScriptMessageHandlerName(
    $.PatchUpdateWindowMessages.alloc.init,
    'patch',
  );
  const view = $.WKWebView.alloc.initWithFrameConfiguration(win.contentView.bounds, config);
  win.contentView = view;
  const dir = $.NSURL.fileURLWithPathIsDirectory(folder, true);
  view.loadFileURLAllowingReadAccessToURL(
    $.NSURL.URLWithStringRelativeToURL(`update-window.html#${state}`, dir).absoluteURL,
    dir,
  );
  app.run;
}
