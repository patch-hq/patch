// patch-screen — the host's macOS Screen control helper (spec/02 § Screen control).
//
// Ships inside `Patch Host.app/Contents/MacOS/` so it is covered by the host app's own
// Accessibility and Screen Recording grants. Long-lived: one JSON request per stdin line,
// one JSON answer per stdout line, `{ "id", "ok": true, "result" }` or
// `{ "id", "ok": false, "code", "message" }`. It reports what is actually there and never
// works round a missing permission.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

setvbuf(stdout, nil, _IOLBF, 0)
// One app that does not answer must not stall every request behind it (the default is 6s).
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 2.0)

struct Failure: Error {
    let code: String
    let message: String
}

func out(_ obj: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: obj, options: [])
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

// MARK: - Accessibility registry: stable refs while an element exists

var elements: [Int: AXUIElement] = [:]
var byHash: [UInt: [Int]] = [:]
var nextRef = 1

func refFor(_ el: AXUIElement) -> String {
    let h = CFHash(el)
    for id in byHash[h] ?? [] where CFEqual(elements[id], el) { return "e\(id)" }
    let id = nextRef
    nextRef += 1
    elements[id] = el
    byHash[h, default: []].append(id)
    return "e\(id)"
}

func element(_ ref: String) throws -> AXUIElement {
    guard ref.hasPrefix("e"), let id = Int(ref.dropFirst()), let el = elements[id] else {
        throw Failure(code: "ref_not_found", message: "no control with ref \(ref)")
    }
    var role: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &role) == .invalidUIElement {
        throw Failure(code: "ref_not_found", message: "the control \(ref) is no longer on screen")
    }
    return el
}

func attr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}

func str(_ el: AXUIElement, _ name: String) -> String? {
    guard let v = attr(el, name) else { return nil }
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}

func children(_ el: AXUIElement) -> [AXUIElement] {
    (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func actions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    return AXUIElementCopyActionNames(el, &names) == .success ? (names as? [String]) ?? [] : []
}

func describe(_ el: AXUIElement, depth: Int) -> [String: Any] {
    let role = str(el, kAXRoleAttribute) ?? "unknown"
    let subrole = str(el, kAXSubroleAttribute)
    var d: [String: Any] = ["ref": refFor(el), "role": role, "depth": depth]
    let name = str(el, kAXTitleAttribute) ?? str(el, kAXDescriptionAttribute)
        ?? str(el, "AXLabel") ?? str(el, kAXHelpAttribute)
    if let name { d["name"] = name }
    if role == "AXSecureTextField" || subrole == "AXSecureTextField" {
        d["value"] = "[redacted]"
    } else if let v = str(el, kAXValueAttribute) {
        d["value"] = v.count > 500 ? String(v.prefix(500)) + "…" : v
    }
    if let e = attr(el, kAXEnabledAttribute) as? Bool, !e { d["enabled"] = false }
    if let f = attr(el, kAXFocusedAttribute) as? Bool, f { d["focused"] = true }
    return d
}

/** Roles that only hold other things; listed only when they carry a name. */
let containers: Set<String> = ["AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXUnknown"]

func runningApp(named name: String?) throws -> NSRunningApplication {
    if let name {
        let wanted = name.lowercased()
        if let app = NSWorkspace.shared.runningApplications.first(where: {
            $0.activationPolicy == .regular && ($0.localizedName?.lowercased() == wanted
                || $0.bundleIdentifier?.lowercased() == wanted)
        }) { return app }
        throw Failure(code: "screen_error", message: "no running app is called \(name); open it with patch_screen_open first")
    }
    guard let front = NSWorkspace.shared.frontmostApplication else {
        throw Failure(code: "screen_error", message: "no app is in front")
    }
    return front
}

/// An app the person has not allowed Patch to control answers apiDisabled; say which, and where.
func requireAllowed(_ app: NSRunningApplication) throws {
    if AXIsProcessTrusted() || axReachable(app.processIdentifier) { return }
    let name = app.localizedName ?? app.bundleIdentifier ?? "this app"
    throw Failure(code: "screen_app_not_allowed", message: "Patch is not allowed to control \(name). Someone at the computer can add it for Patch Host in System Settings → Privacy & Security.")
}

func look(app: String?, maxChars: Int) throws -> [String: Any] {
    let target = try runningApp(named: app)
    let root = AXUIElementCreateApplication(target.processIdentifier)
    try requireAllowed(target)
    // Chromium and Electron build their accessibility tree only when asked.
    AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    var list: [[String: Any]] = []
    var used = 0
    var truncated = false
    var visited = 0
    func walk(_ el: AXUIElement, _ depth: Int) {
        if truncated || depth > 40 || visited > 20000 { return }
        visited += 1
        let role = str(el, kAXRoleAttribute) ?? "unknown"
        let d = describe(el, depth: depth)
        if !(containers.contains(role) && d["name"] == nil) {
            let size = (try? JSONSerialization.data(withJSONObject: d).count) ?? 80
            if used + size > maxChars { truncated = true; return }
            used += size
            list.append(d)
        }
        for c in children(el) { walk(c, depth + 1) }
    }
    walk(root, 0)
    return ["app": target.localizedName ?? "app", "elements": list, "truncated": truncated]
}

func act(ref: String, action: String, value: String?) throws -> [String: Any] {
    let el = try element(ref)
    var err: AXError = .success
    switch action {
    case "press":
        err = AXUIElementPerformAction(el, kAXPressAction as CFString)
    case "focus":
        err = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    case "set_value":
        guard let value else { throw Failure(code: "screen_error", message: "set_value needs a value") }
        err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value as CFString)
    case "show_menu":
        err = AXUIElementPerformAction(el, kAXShowMenuAction as CFString)
    case "raise":
        let window = (attr(el, kAXWindowAttribute) as! AXUIElement?) ?? el
        var pid: pid_t = 0
        AXUIElementGetPid(el, &pid)
        NSRunningApplication(processIdentifier: pid)?.activate()
        err = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    default:
        throw Failure(code: "screen_error", message: "unknown action \(action)")
    }
    if err != .success {
        let can = actions(el)
        throw Failure(code: "screen_error", message: "\(action) did not work on \(ref) (AXError \(err.rawValue)); it offers: \(can.isEmpty ? "no actions" : can.joined(separator: ", "))")
    }
    return describe(el, depth: 0)
}

// MARK: - Probe

/// Whether this process may use the accessibility API on one app. Since macOS 27.3 a person can
/// allow Patch for chosen apps only (System & App Protection Override), and then
/// AXIsProcessTrusted() is false although those apps answer.
func axReachable(_ pid: pid_t) -> Bool {
    let el = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(el, 0.25)
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &v) == .success
}

func probe() -> [String: Any] {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    var apps: [[String: Any]] = []
    let trusted = AXIsProcessTrusted()
    var allowed: [String] = []
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
        let name = app.localizedName ?? app.bundleIdentifier ?? "app"
        var windows = 0
        if trusted || axReachable(app.processIdentifier) {
            if !trusted { allowed.append(name) }
            // A window count is only a hint: a busy app gets a quarter of a second, not the probe.
            let el = AXUIElementCreateApplication(app.processIdentifier)
            AXUIElementSetMessagingTimeout(el, 0.25)
            windows = children(el).filter { str($0, kAXRoleAttribute) == "AXWindow" }.count
        }
        var a: [String: Any] = ["name": name, "pid": Int(app.processIdentifier), "windows": windows]
        if app.processIdentifier == front { a["front"] = true }
        apps.append(a)
    }
    var r: [String: Any] = ["apps": apps]
    if !trusted && allowed.isEmpty {
        r["reach"] = "none"
        r["reason"] = "Accessibility is not allowed for Patch"
        r["blocked"] = ["permission": "accessibility", "label": "Accessibility", "canOpenSettings": true]
        return r
    }
    let limited = trusted ? nil : "Patch may control only \(allowed.joined(separator: ", "))"
    func done(_ r: [String: Any]) -> [String: Any] {
        guard let limited, r["reason"] == nil else { return r }
        var r = r
        r["reason"] = limited
        return r
    }
    var count: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &count)
    if count == 0 || CGDisplayIsAsleep(CGMainDisplayID()) != 0 {
        r["reach"] = "controls"
        r["reason"] = count == 0 ? "No display attached" : "The display is asleep"
        return done(r)
    }
    if !CGPreflightScreenCaptureAccess() {
        r["reach"] = "controls"
        r["reason"] = "Screen Recording is not allowed for Patch"
        r["blocked"] = ["permission": "screen-recording", "label": "Screen Recording", "canOpenSettings": true]
        return done(r)
    }
    r["reach"] = "full"
    return done(r)
}

// MARK: - Screenshot

func screenshot(maxSide: Int) throws -> [String: Any] {
    let sem = DispatchSemaphore(value: 0)
    var image: CGImage?
    var failure: Error?
    Task {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                throw Failure(code: "screen_unavailable", message: "no display to capture")
            }
            let filter = SCContentFilter(display: display, excludingWindows: [])
            let config = SCStreamConfiguration()
            let scale = min(1.0, Double(maxSide) / Double(max(display.width, display.height)))
            config.width = Int(Double(display.width) * scale)
            config.height = Int(Double(display.height) * scale)
            config.showsCursor = true
            image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        } catch { failure = error }
        sem.signal()
    }
    sem.wait()
    if let f = failure as? Failure { throw f }
    if let failure { throw Failure(code: "screen_error", message: "screen capture failed: \(failure.localizedDescription)") }
    guard let image else { throw Failure(code: "screen_error", message: "screen capture returned nothing") }
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
        throw Failure(code: "screen_error", message: "could not encode PNG")
    }
    CGImageDestinationAddImage(dest, image, nil)
    CGImageDestinationFinalize(dest)
    let bounds = CGDisplayBounds(CGMainDisplayID())
    return ["png": (data as Data).base64EncodedString(), "width": image.width, "height": image.height,
            "screenWidth": Int(bounds.width), "screenHeight": Int(bounds.height)]
}

// MARK: - Input: one synthetic event per request, so the host can check for a person between them

let source = CGEventSource(stateID: .hidSystemState)

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
    "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
    "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
    "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
    ".": 47, "`": 50,
    "enter": 36, "return": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "esc": 53,
    "delete": 117, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
    "f10": 109, "f11": 103, "f12": 111,
]

func flags(_ mods: [String]) throws -> CGEventFlags {
    var f: CGEventFlags = []
    for m in mods {
        switch m.lowercased() {
        case "meta", "command", "cmd": f.insert(.maskCommand)
        case "control", "ctrl": f.insert(.maskControl)
        case "alt", "option": f.insert(.maskAlternate)
        case "shift": f.insert(.maskShift)
        default: throw Failure(code: "screen_error", message: "unknown modifier \(m)")
        }
    }
    return f
}

func post(_ e: CGEvent?) throws {
    guard let e else { throw Failure(code: "screen_error", message: "could not create the input event") }
    e.post(tap: .cghidEventTap)
}

/** A wheel delta in pixels, held to a range a wheel event can carry (Int32 would trap past it). */
func clampedWheel(_ v: Any?) -> Int32 {
    let d = (v as? Double) ?? 0
    guard d.isFinite else { return 0 }
    return Int32(max(-100_000, min(100_000, d.rounded())))
}

func mouseEvent(_ req: [String: Any]) throws {
    guard let kind = req["kind"] as? String, let x = req["x"] as? Double, let y = req["y"] as? Double else {
        throw Failure(code: "screen_error", message: "mouse needs kind, x and y")
    }
    let at = CGPoint(x: x, y: y)
    let button = (req["button"] as? String) == "right" ? CGMouseButton.right : .left
    let clicks = (req["clicks"] as? Int) ?? 1
    let type: CGEventType
    switch kind {
    case "move": type = .mouseMoved
    case "down": type = button == .right ? .rightMouseDown : .leftMouseDown
    case "up": type = button == .right ? .rightMouseUp : .leftMouseUp
    case "drag": type = .leftMouseDragged
    case "scroll":
        let dy = clampedWheel(req["scrollY"])
        let dx = clampedWheel(req["scrollX"])
        try post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0))
        return
    default: throw Failure(code: "screen_error", message: "unknown mouse event \(kind)")
    }
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: button)
    e?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
    try post(e)
}

func keyEvent(_ req: [String: Any]) throws {
    guard let key = req["key"] as? String, let down = req["down"] as? Bool else {
        throw Failure(code: "screen_error", message: "key needs key and down")
    }
    guard let code = keyCodes[key.lowercased()] else {
        throw Failure(code: "screen_error", message: "unknown key \(key)")
    }
    let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    e?.flags = try flags((req["modifiers"] as? [String]) ?? [])
    try post(e)
}

func charEvent(_ req: [String: Any]) throws {
    guard let text = req["text"] as? String else { throw Failure(code: "screen_error", message: "char needs text") }
    let units = Array(text.utf16)
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        units.withUnsafeBufferPointer { e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
        try post(e)
    }
}

func lastInput() -> [String: Any] {
    let any = CGEventType(rawValue: ~0)!
    let secs = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: any)
    return ["at": Date().timeIntervalSince1970 * 1000 - secs * 1000]
}

// MARK: - Permission prompts

/// Makes macOS show its own prompt for the permission, naming the app this helper ships in.
func requestPermission(_ permission: String) throws {
    switch permission {
    case "accessibility":
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
    case "screen-recording":
        _ = CGRequestScreenCaptureAccess()
    default:
        throw Failure(code: "screen_error", message: "macOS has no prompt for \(permission)")
    }
}

// MARK: - Loop

func handle(_ req: [String: Any]) throws -> Any {
    switch req["cmd"] as? String {
    case "probe": return probe()
    case "look": return try look(app: req["app"] as? String, maxChars: (req["maxChars"] as? Int) ?? 50000)
    case "act": return try act(ref: req["ref"] as? String ?? "", action: req["action"] as? String ?? "", value: req["value"] as? String)
    case "screenshot": return try screenshot(maxSide: (req["maxSide"] as? Int) ?? 1600)
    case "mouse": try mouseEvent(req); return [:]
    case "key": try keyEvent(req); return [:]
    case "char": try charEvent(req); return [:]
    case "last-input": return lastInput()
    case "request": try requestPermission(req["permission"] as? String ?? ""); return [:]
    default: throw Failure(code: "screen_error", message: "unknown command")
    }
}

while let line = readLine() {
    guard let data = line.data(using: .utf8),
          let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        out(["ok": false, "code": "screen_error", "message": "not a JSON object"])
        continue
    }
    let id = req["id"] ?? NSNull()
    do {
        out(["id": id, "ok": true, "result": try handle(req)])
    } catch let f as Failure {
        out(["id": id, "ok": false, "code": f.code, "message": f.message])
    } catch {
        out(["id": id, "ok": false, "code": "screen_error", "message": "\(error)"])
    }
}
