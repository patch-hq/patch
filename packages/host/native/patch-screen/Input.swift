// Synthetic input. Every post goes through the session: nothing is posted unseen.

import CoreGraphics
import Foundation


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

/// A release (button up, key up) always posts, so nothing is left held; anything else needs the
/// agent to be driving a shown session.
func post(_ e: CGEvent?, release: Bool = false) throws {
    guard let e else { throw Failure(code: "screen_error", message: "could not create the input event") }
    if !release { try Session.shared.requireAgent() }
    e.post(tap: .cghidEventTap)
    Session.shared.posted()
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
    if kind != "up" { Banner.avoid(at) }
    let button = (req["button"] as? String) == "right" ? CGMouseButton.right : .left
    let clicks = (req["clicks"] as? Int) ?? 1
    let type: CGEventType
    switch kind {
    case "move": type = .mouseMoved
    case "down": type = button == .right ? .rightMouseDown : .leftMouseDown
    case "up": type = button == .right ? .rightMouseUp : .leftMouseUp
    case "drag": type = .leftMouseDragged
    case "scroll":
        try refuse(req, .point(at))
        let dy = clampedWheel(req["scrollY"])
        let dx = clampedWheel(req["scrollX"])
        try post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0))
        return
    default: throw Failure(code: "screen_error", message: "unknown mouse event \(kind)")
    }
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: button)
    e?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
    try refuse(req, .point(at))
    try post(e, release: kind == "up")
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
    try refuse(req, .keyboard)
    try post(e, release: !down)
}

func charEvent(_ req: [String: Any]) throws {
    guard let text = req["text"] as? String else { throw Failure(code: "screen_error", message: "char needs text") }
    try refuse(req, .keyboard)
    let units = Array(text.utf16)
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        units.withUnsafeBufferPointer { e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
        try post(e)
    }
}

/// When the system last saw any input, hardware or synthetic (epoch seconds).
func systemLastInput() -> Double {
    let any = CGEventType(rawValue: ~0)!
    return Date().timeIntervalSince1970 - CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: any)
}

