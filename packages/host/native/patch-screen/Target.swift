// Which app input would reach, so that input nobody allowed on the Patch app is not sent there
// (spec/02 § Screen control — The Patch app). An app is known by its process, never by a title.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

enum Target {
    case control(AXUIElement)
    case point(CGPoint)
    case keyboard
}

/// Whether `target` belongs to one of `apps`. False where no app is there.
func belongs(_ target: Target, to apps: [String]) -> Bool {
    let app: NSRunningApplication?
    switch target {
    case .control(let el):
        var pid: pid_t = 0
        app = AXUIElementGetPid(el, &pid) == .success ? NSRunningApplication(processIdentifier: pid) : nil
    case .point(let at): app = windowOwner(at).flatMap { NSRunningApplication(processIdentifier: $0) }
    case .keyboard: app = NSWorkspace.shared.frontmostApplication
    }
    return isApp(app?.bundleIdentifier, among: apps)
}

/// The process whose window a click at `at` would reach: a window that lets clicks through is not one.
private func windowOwner(_ at: CGPoint) -> pid_t? {
    var number = 0
    onMain {
        // AppKit measures up from the bottom of the main display.
        let height = CGDisplayBounds(CGMainDisplayID()).height
        number = NSWindow.windowNumber(at: NSPoint(x: at.x, y: height - at.y), belowWindowWithWindowNumber: 0)
    }
    guard number > 0,
          let found = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(number)) as? [[String: Any]]
    else { return nil }
    return found.first?[kCGWindowOwnerPID as String] as? pid_t
}

/// Throws when the request names apps its input must not reach and `target` is one of them.
func refuse(_ req: [String: Any], _ target: Target) throws {
    guard let apps = req["refuse"] as? [String], belongs(target, to: apps) else { return }
    throw Failure(code: "patch_app", message: "the Patch app would have this input")
}

/// `aims`: whether a control, any of some points, or (given neither) the keyboard is one of `apps`.
func aims(_ req: [String: Any]) throws -> Bool {
    guard let apps = req["apps"] as? [String] else {
        throw Failure(code: "screen_error", message: "aims needs apps")
    }
    if let ref = req["ref"] as? String { return belongs(.control(try element(ref)), to: apps) }
    guard let points = req["points"] as? [[String: Double]] else { return belongs(.keyboard, to: apps) }
    return points.contains { belongs(.point(CGPoint(x: $0["x"] ?? 0, y: $0["y"] ?? 0)), to: apps) }
}
