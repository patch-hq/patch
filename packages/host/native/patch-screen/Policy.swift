// The decisions of a screen session, with no AppKit and no clock of their own, so the tests
// can drive them (spec/02 § Screen control — The person comes first).

import CoreGraphics
import Foundation

enum Driver: String { case agent, user }

/// An event is a person's unless this process posted it. Hardware events carry pid 0.
func isPerson(sourcePid: Int64, own: Int32) -> Bool { sourcePid != Int64(own) }

/// Who has the computer during one session. Times are seconds on any one clock.
struct Control {
    enum Phase: Equatable { case agent, person, handingBack(since: Double) }

    /// The agent gets control back once there has been no person input for this long.
    static let stillFor = 1.0
    /// If a person is still using the computer this long after the request, they keep it.
    static let giveUpAfter = 5.0

    private(set) var phase: Phase
    /// The last event that was a person's.
    private(set) var lastPerson: Double?

    /// A session starts with the person, whose last input was at `lastPerson` if known. The first
    /// `show` of the agent then goes through the same wait as any hand back.
    init(lastPerson: Double?) {
        phase = .person
        self.lastPerson = lastPerson
    }

    /// Who the banner shows: a person keeps control while the agent's turn is being awaited.
    var driver: Driver { phase == .agent ? .agent : .user }
    var isHandingBack: Bool { if case .handingBack = phase { return true } else { return false } }

    private func still(at now: Double) -> Bool { lastPerson.map { now - $0 >= Control.stillFor } ?? true }

    /// What the host asks the banner to show. Asking for the driver already in place changes nothing.
    mutating func show(_ driver: Driver, now: Double) {
        switch (phase, driver) {
        case (.agent, .user), (.handingBack, .user): phase = .person
        case (.person, .agent): phase = still(at: now) ? .agent : .handingBack(since: now)
        default: break
        }
    }

    /// A person's event. Returns true when it takes the computer from the agent.
    mutating func personInput(at now: Double) -> Bool {
        lastPerson = now
        guard phase == .agent else { return false }
        phase = .person
        return true
    }

    /// Time passing during a hand back. Returns true when the person keeps control, which is
    /// reported as input.
    mutating func elapse(now: Double) -> Bool {
        guard case .handingBack(let since) = phase else { return false }
        if still(at: now) { phase = .agent; return false }
        guard now - since >= Control.giveUpAfter else { return false }
        phase = .person
        return true
    }

    /// When `elapse` next has something to decide.
    func deadline() -> Double? {
        guard case .handingBack(let since) = phase else { return nil }
        return min((lastPerson ?? since) + Control.stillFor, since + Control.giveUpAfter)
    }
}

/// When a person last used the computer (epoch seconds). `system` is the OS's last input of any
/// kind, our own posts included, so it counts only when it is later than our last post finished.
func personLastSeen(person: Double?, system: Double, ownPostFinished: Double?, slack: Double = 0.05) -> Double? {
    let systemIsPerson = ownPostFinished.map { system > $0 + slack } ?? true
    switch (person, systemIsPerson) {
    case (let p?, true): return max(p, system)
    case (let p?, false): return p
    case (nil, true): return system
    case (nil, false): return nil
    }
}

/// Whether a bundle id is one of `apps`, or a helper of one (`<id>.helper`).
func isApp(_ bundleId: String?, among apps: [String]) -> Bool {
    guard let bundleId else { return false }
    return apps.contains { bundleId == $0 || bundleId.hasPrefix($0 + ".") }
}

enum Edge { case top, bottom }

/// Where the banner sits on the main display. Coordinates have a top-left origin.
struct BannerLayout {
    var display: CGRect
    var size: CGSize
    var topInset: CGFloat
    var bottomInset: CGFloat

    /// The same width in both states keeps Stop where it was.
    static func width(on display: CGRect) -> CGFloat { min(560, display.width - 24) }

    func frame(_ edge: Edge) -> CGRect {
        let y = edge == .top ? display.minY + topInset : display.maxY - bottomInset - size.height
        return CGRect(x: display.midX - size.width / 2, y: y, width: size.width, height: size.height)
    }

    /// The bottom while the agent acts at a point beneath the top banner, otherwise the top.
    func edge(avoiding point: CGPoint?) -> Edge {
        guard let point else { return .top }
        return frame(.top).insetBy(dx: -8, dy: -8).contains(point) ? .bottom : .top
    }
}
