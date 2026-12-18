/// Depth-first walk that visits each node once, identified by `key`, so a tree whose links loop
/// back to a node already seen (Chromium reports the application as its own descendant) ends.
/// `visit` returns false to stop the whole walk.
func walkTree<Node, Key: Hashable>(
    from root: Node,
    key: (Node) -> Key,
    children: (Node) -> [Node],
    maxDepth: Int,
    maxNodes: Int,
    visit: (Node, Int) -> Bool
) {
    var seen = Set<Key>()
    func step(_ node: Node, _ depth: Int) -> Bool {
        if depth > maxDepth || seen.count >= maxNodes { return true }
        if !seen.insert(key(node)).inserted { return true }
        if !visit(node, depth) { return false }
        for child in children(node) where !step(child, depth + 1) { return false }
        return true
    }
    _ = step(root, 0)
}
