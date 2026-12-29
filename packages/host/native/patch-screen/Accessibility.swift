// Accessibility: the element registry, look, act, probe and permission prompts.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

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
    walkTree(
        from: root,
        key: { refFor($0) },
        children: children,
        maxDepth: 40,
        maxNodes: 20000
    ) { el, depth in
        let role = str(el, kAXRoleAttribute) ?? "unknown"
        let d = describe(el, depth: depth)
        if containers.contains(role) && d["name"] == nil { return true }
        let size = (try? JSONSerialization.data(withJSONObject: d).count) ?? 80
        if used + size > maxChars { truncated = true; return false }
        used += size
        list.append(d)
        return true
    }
    return ["app": target.localizedName ?? "app", "elements": list, "truncated": truncated]
}

func act(_ req: [String: Any], ref: String, action: String, value: String?) throws -> [String: Any] {
    let el = try element(ref)
    try refuse(req, .control(el))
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

