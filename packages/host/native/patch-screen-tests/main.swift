import Foundation

// Run with `npm run test:native` on a machine with swiftc.

var failures = 0
func check(_ ok: Bool, _ what: String) {
    if !ok { failures += 1; print("FAIL: \(what)") }
}

func collect(_ graph: [Int: [Int]], maxDepth: Int = 40, maxNodes: Int = 20000) -> [Int] {
    var order: [Int] = []
    walkTree(from: 0, key: { $0 }, children: { graph[$0] ?? [] },
             maxDepth: maxDepth, maxNodes: maxNodes) { node, _ in order.append(node); return true }
    return order
}

check(collect([0: [1, 0], 1: [0, 2], 2: [0]]) == [0, 1, 2], "a cycle back to the root is visited once")
check(collect([0: [1, 2], 1: [3], 2: [3]]) == [0, 1, 3, 2], "a node reachable twice is visited once")
check(collect([0: [1], 1: [2], 2: [3]], maxDepth: 1) == [0, 1], "depth is capped")
check(collect([0: [1, 2, 3]], maxNodes: 2) == [0, 1], "node count is capped")

var stopped: [Int] = []
walkTree(from: 0, key: { $0 }, children: { node in node == 0 ? [1, 2] : [] }, maxDepth: 40, maxNodes: 100) { node, _ in
    stopped.append(node)
    return node != 1
}
check(stopped == [0, 1], "visit returning false stops the walk")

// MARK: - Session policy

/// A session whose first show was the agent's, on a computer nobody has touched.
func agentControl() -> Control {
    var c = Control(lastPerson: nil)
    c.show(.agent, now: 0)
    return c
}

check(isPerson(sourcePid: 0, own: 100), "a hardware event is a person's")
check(isPerson(sourcePid: 200, own: 100), "another process's event is a person's")
check(!isPerson(sourcePid: 100, own: 100), "the helper's own event is not")

do {
    var c = agentControl()
    c.personInput(at: 1)
    check(c.phase == .agent && c.lastPerson == 1, "a person's event is noted and leaves the agent in control")
    check(c.takeOver(), "Take over takes the computer from the agent")
    check(c.driver == .user, "the person has it after")
    check(!c.takeOver(), "a second press reports nothing")
}

do {
    var c = agentControl()
    c.show(.agent, now: 1)
    check(c.phase == .agent && c.lastPerson == nil, "showing the same driver changes nothing")
    c.show(.user, now: 2)
    check(c.phase == .person, "the host taking over disarms")
    check(!c.takeOver(), "a press once the host has taken over reports nothing")
}

do {
    var c = Control(lastPerson: nil)
    c.show(.user, now: 0)
    check(c.phase == .person, "a session can start with the person")
}

do {
    var c = agentControl()
    _ = c.takeOver()
    c.personInput(at: 10)
    c.show(.agent, now: 10.2)
    check(c.isHandingBack && c.driver == .user, "hand back waits while input is recent")
    check(c.deadline() == 11.0, "it next looks one second after the last input")
    c.personInput(at: 10.8)
    check(c.deadline() == 11.8, "input during the wait pushes the deadline back")
    c.elapse(now: 11.5)
    check(c.isHandingBack, "too early to decide")
    c.elapse(now: 11.8)
    check(c.phase == .agent, "still for a second: the agent has it")
}

do {
    var c = Control(lastPerson: 99.5)
    c.show(.agent, now: 100)
    check(c.isHandingBack && c.deadline() == 100.5, "a first show right after the person's click waits for stillness")
    c.elapse(now: 100.5)
    check(c.phase == .agent, "and the agent has it once they have been still for a second")
}

do {
    var c = Control(lastPerson: 90)
    c.show(.agent, now: 100)
    check(c.phase == .agent, "a first show on a computer untouched for a second answers at once")
}

do {
    var c = Control(lastPerson: 99.9)
    c.show(.user, now: 100)
    check(c.phase == .person && !c.isHandingBack, "a first show for the person starts with them, with no wait")
}

do {
    var c = agentControl()
    _ = c.takeOver()
    c.personInput(at: 10)
    c.show(.agent, now: 12)
    check(c.phase == .agent, "a person already still for a second hands back at once")
}

do {
    var c = agentControl()
    _ = c.takeOver()
    c.personInput(at: 10)
    c.show(.agent, now: 10.1)
    for t in stride(from: 10.5, through: 14.5, by: 0.5) { c.personInput(at: t) }
    check(c.isHandingBack, "input keeps arriving: still waiting")
    check(c.deadline() == 15.1, "the wait ends five seconds after the request")
    c.elapse(now: 15.1)
    check(c.phase == .agent && c.deadline() == nil, "five seconds on, the agent has it all the same")
}

do {
    var c = agentControl()
    _ = c.takeOver()
    c.personInput(at: 10)
    c.show(.agent, now: 10.1)
    c.show(.user, now: 10.2)
    check(c.phase == .person && !c.isHandingBack, "taking over again ends the wait")
}

do {
    var c = agentControl()
    _ = c.takeOver()
    c.personInput(at: 10)
    c.show(.agent, now: 10.1)
    c.show(.agent, now: 10.9)
    check(c.deadline() == 11.0, "asking again does not restart the wait")
}

check(personLastSeen(person: nil, system: 100, ownPostFinished: nil) == 100, "with no posts of ours the system time is a person's")
check(personLastSeen(person: nil, system: 100, ownPostFinished: 100.01) == nil, "input at the time of our last post is ours")
check(personLastSeen(person: nil, system: 101, ownPostFinished: 100) == 101, "input after our last post is a person's")
check(personLastSeen(person: 90, system: 100, ownPostFinished: 100) == 90, "the tap's own record stands when the system time is ours")
check(personLastSeen(person: 90, system: 101, ownPostFinished: 100) == 101, "the later of the two wins")

do {
    let l = BannerLayout(display: CGRect(x: 0, y: 0, width: 1440, height: 900), size: CGSize(width: 560, height: 52), topInset: 40, bottomInset: 80)
    check(l.frame(.top) == CGRect(x: 440, y: 40, width: 560, height: 52), "top banner is centred under the menu bar")
    check(l.frame(.bottom) == CGRect(x: 440, y: 768, width: 560, height: 52), "bottom banner sits above the dock")
    check(l.edge(avoiding: nil) == .top, "no action: the top")
    check(l.edge(avoiding: CGPoint(x: 700, y: 60)) == .bottom, "acting beneath the banner moves it to the bottom")
    check(l.edge(avoiding: CGPoint(x: 100, y: 60)) == .top, "acting elsewhere leaves it at the top")
    check(l.edge(avoiding: CGPoint(x: 700, y: 400)) == .top, "acting mid-screen leaves it at the top")
    check(BannerLayout.width(on: l.display) == 560, "the banner is the same width in both states")
    check(BannerLayout.width(on: CGRect(x: 0, y: 0, width: 400, height: 300)) == 376, "and fits a narrow display")
}

check(isApp("a.b.app", among: ["x", "a.b.app"]), "an app is known by its bundle id")
check(isApp("a.b.app.helper.Renderer", among: ["a.b.app"]), "and so are its helpers")
check(!isApp("a.b.apple", among: ["a.b.app"]), "an id that only starts the same is another app")
check(!isApp(nil, among: ["a.b.app"]), "a program with no bundle is no app")

exit(failures == 0 ? 0 : 1)
