// The one owner of a shown session: who has the computer, the tap, the banner's state and the
// hand-back wait. Every change happens under `lock`; the main thread never takes it.

import AppKit
import Foundation

final class Session {
    static let shared = Session()

    private let lock = NSLock()
    private let timerQueue = DispatchQueue(label: "patch-screen.session")
    private var control: Control?
    private var title = ""
    private var tap: InputTap?
    /// Requests for the agent to take the computer back, answered when that is settled.
    private var waiting: [Any] = []
    private var timer: DispatchSourceTimer?
    /// These survive the session, for `personSeen`. Epoch seconds.
    private var personAt: Double?
    private var ownPostAt: Double?
    private var remembered: Double?

    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    /// Show, update or (banner nil) clear the session. Returns false when the answer comes later,
    /// once the person has let go of the mouse.
    func show(id: Any, banner: [String: Any]?) throws -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let banner else {
            end()
            return true
        }
        guard let name = banner["driver"] as? String, let driver = Driver(rawValue: name), let title = banner["title"] as? String else {
            throw Failure(code: "screen_error", message: "show needs a driver and a title")
        }
        let fresh = control == nil
        if fresh {
            tap = try InputTap(onPerson: { [self] in person() }, onGap: { [self] in gap() })
            let ago = seen().map { Date().timeIntervalSince1970 - $0 }
            control = Control(lastPerson: ago.map { Session.now() - $0 })
        }
        control!.show(driver, now: Session.now())
        self.title = title
        let draw = control!.driver
        do {
            try onMain {
                if NSScreen.screens.isEmpty { throw Failure(code: "screen_unavailable", message: "no display to draw the banner on") }
                Banner.shared.show(driver: draw, title: title)
            }
        } catch {
            if fresh { end() }
            throw error
        }
        let handingBack = control!.isHandingBack
        if handingBack { waiting.append(id) } else { settle() }
        schedule()
        return !handingBack
    }

    /// Throws unless a session is shown and the agent has it.
    func requireAgent() throws {
        lock.lock()
        defer { lock.unlock() }
        guard let control else {
            throw Failure(code: "screen_error", message: "no screen session is shown, so the helper will not post input")
        }
        guard control.phase == .agent else {
            throw Failure(code: "screen_error", message: "a person has control of the computer")
        }
    }

    func posted() {
        lock.lock()
        ownPostAt = Date().timeIntervalSince1970
        lock.unlock()
    }

    func personSeen() -> Double? {
        lock.lock()
        defer { lock.unlock() }
        return seen()
    }

    private func seen() -> Double? {
        if let seen = personLastSeen(person: personAt, system: systemLastInput(), ownPostFinished: ownPostAt) {
            remembered = max(remembered ?? seen, seen)
        }
        return remembered
    }

    // MARK: Called from the tap thread and the timer

    private func person() { personInput(at: Date().timeIntervalSince1970) }

    /// The tap was off for a moment: input after our last post is a person's.
    private func gap() {
        let system = systemLastInput()
        lock.lock()
        let missed = personLastSeen(person: nil, system: system, ownPostFinished: ownPostAt).map { $0 > (personAt ?? 0) }
        lock.unlock()
        if missed == true { personInput(at: system) }
    }

    private func personInput(at epoch: Double) {
        lock.lock()
        defer { lock.unlock() }
        guard control != nil else { return }
        personAt = epoch
        if control!.personInput(at: Session.now()) { emit("input") }
        changed()
    }

    private func elapse() {
        lock.lock()
        defer { lock.unlock() }
        guard control != nil else { return }
        if control!.elapse(now: Session.now()) { emit("input") }
        changed()
    }

    // MARK: Under the lock

    private func changed() {
        guard let control else { return }
        let driver = control.driver, title = title
        DispatchQueue.main.async { Banner.shared.show(driver: driver, title: title) }
        if !control.isHandingBack { settle() }
        schedule()
    }

    private func settle() {
        for id in waiting { answer(id, [:]) }
        waiting = []
    }

    private func schedule() {
        timer?.cancel()
        timer = nil
        guard let at = control?.deadline() else { return }
        let t = DispatchSource.makeTimerSource(queue: timerQueue)
        t.schedule(deadline: .now() + max(0, at - Session.now()) + 0.002)
        t.setEventHandler { [self] in elapse() }
        t.resume()
        timer = t
    }

    private func end() {
        timer?.cancel()
        timer = nil
        tap?.stop()
        tap = nil
        control = nil
        settle()
        try? onMain { Banner.shared.hide() }
    }
}

/// Runs AppKit work on the main thread and waits for it.
func onMain<T>(_ work: () throws -> T) throws -> T {
    if Thread.isMainThread { return try work() }
    var result: Result<T, Error>!
    DispatchQueue.main.sync { result = Result { try work() } }
    return try result.get()
}
