// A listen-only tap on the input stream, alive only while a session is shown. It runs on its own
// thread so that nothing slow in the helper can get it disabled by timeout.

import CoreGraphics
import Foundation

final class InputTap {
    private var port: CFMachPort?
    private var loop: CFRunLoop?
    private let onPerson: () -> Void
    private let onGap: () -> Void

    private static let mask: CGEventMask = [
        CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp, .leftMouseDragged,
        .rightMouseDown, .rightMouseUp, .rightMouseDragged,
        .otherMouseDown, .otherMouseUp, .otherMouseDragged,
        .scrollWheel, .keyDown, .keyUp, .flagsChanged,
    ].reduce(0) { $0 | (1 << $1.rawValue) }

    /// `onPerson` runs for each event that is a person's; `onGap` after the system switched the
    /// tap off and it was switched back on, when events may have been missed.
    init(onPerson: @escaping () -> Void, onGap: @escaping () -> Void) throws {
        self.onPerson = onPerson
        self.onGap = onGap
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread { [self] in
            let info = Unmanaged.passUnretained(self).toOpaque()
            guard let port = CGEvent.tapCreate(
                tap: .cghidEventTap, place: .headInsertEventTap, options: .listenOnly,
                eventsOfInterest: InputTap.mask, callback: tapCallback, userInfo: info
            ) else { ready.signal(); return }
            let loop = CFRunLoopGetCurrent()!
            self.port = port
            self.loop = loop
            CFRunLoopAddSource(loop, CFMachPortCreateRunLoopSource(nil, port, 0), .commonModes)
            CGEvent.tapEnable(tap: port, enable: true)
            ready.signal()
            CFRunLoopRun()
            CGEvent.tapEnable(tap: port, enable: false)
            CFMachPortInvalidate(port)
        }
        thread.name = "patch-screen.tap"
        thread.start()
        ready.wait()
        guard port != nil else {
            throw Failure(code: "screen_error", message: "Patch Host could not listen for keyboard and mouse use, so it cannot tell when a person is using this Mac. Check that Accessibility is allowed for Patch Host in System Settings → Privacy & Security.")
        }
    }

    func stop() { if let loop { CFRunLoopStop(loop) } }

    fileprivate func handle(_ type: CGEventType, _ event: CGEvent) {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            if let port { CGEvent.tapEnable(tap: port, enable: true) }
            onGap()
        default:
            if isPerson(sourcePid: event.getIntegerValueField(.eventSourceUnixProcessID), own: getpid()) { onPerson() }
        }
    }
}

private func tapCallback(_ proxy: CGEventTapProxy, _ type: CGEventType, _ event: CGEvent, _ info: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    Unmanaged<InputTap>.fromOpaque(info!).takeUnretainedValue().handle(type, event)
    return Unmanaged.passUnretained(event)
}
