// patch-screen — the host's macOS Screen control helper (spec/02 § Screen control).
//
// Ships inside `Patch Host.app/Contents/MacOS/` so it is covered by the host app's own
// Accessibility and Screen Recording grants. It reports what is actually there and never works
// round a missing permission. Threads: this one runs AppKit (the banner and borders); requests
// run on one worker queue (Loop.swift); the input tap has its own thread (Tap.swift).

import AppKit
import ApplicationServices

setvbuf(stdout, nil, _IOLBF, 0)
// One app that does not answer must not stall every request behind it (the default is 6s).
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 2.0)

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
serve()
app.run()
