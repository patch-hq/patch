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

exit(failures == 0 ? 0 : 1)
