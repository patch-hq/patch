// The helper's conversation with the host: one JSON request per stdin line, one JSON answer per
// stdout line, `{ "id", "ok": true, "result" }` or `{ "id", "ok": false, "code", "message" }`,
// plus unsolicited `{ "event": "input" | "hand-back" | "stop" }` lines. Requests run one at a
// time, in order, off the main thread: an accessibility call can block for seconds, and the
// main thread has to stay free for the banner.

import Foundation

struct Failure: Error {
    let code: String
    let message: String
}

private let outLock = NSLock()

/// Writes are serialised, so a line written first is read first.
private func write(_ obj: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: obj, options: [])
    outLock.lock()
    FileHandle.standardOutput.write(data + Data("\n".utf8))
    outLock.unlock()
}

func emit(_ event: String) { write(["event": event]) }
func answer(_ id: Any, _ result: Any) { write(["id": id, "ok": true, "result": result]) }

/// nil means the answer comes later (a hand back waiting for the mouse to go still).
private func handle(_ id: Any, _ req: [String: Any]) throws -> Any? {
    switch req["cmd"] as? String {
    case "probe": return probe()
    case "look": return try look(app: req["app"] as? String, maxChars: (req["maxChars"] as? Int) ?? 50000)
    case "act": return try act(req, ref: req["ref"] as? String ?? "", action: req["action"] as? String ?? "", value: req["value"] as? String)
    case "aims": return ["any": try aims(req)]
    case "screenshot": return try screenshot(maxSide: (req["maxSide"] as? Int) ?? 1600)
    case "mouse": try mouseEvent(req); return [:]
    case "key": try keyEvent(req); return [:]
    case "char": try charEvent(req); return [:]
    case "show":
        let banner = req["banner"]
        if !(banner is NSNull) && banner != nil && !(banner is [String: Any]) {
            throw Failure(code: "screen_error", message: "banner must be an object or null")
        }
        return try Session.shared.show(id: id, banner: banner as? [String: Any]) ? [:] : nil
    case "person-seen": 
        let at: Any = Session.shared.personSeen().map { $0 * 1000 } ?? NSNull()
        return ["at": at]
    case "request": try requestPermission(req["permission"] as? String ?? ""); return [:]
    default: throw Failure(code: "screen_error", message: "unknown command")
    }
}

private func run(_ line: String) {
    guard let data = line.data(using: .utf8),
          let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        write(["ok": false, "code": "screen_error", "message": "not a JSON object"])
        return
    }
    let id = req["id"] ?? NSNull()
    do {
        if let result = try handle(id, req) { answer(id, result) }
    } catch let f as Failure {
        write(["id": id, "ok": false, "code": f.code, "message": f.message])
    } catch {
        write(["id": id, "ok": false, "code": "screen_error", "message": "\(error)"])
    }
}

/// Reads stdin on its own thread and hands each request to the worker; the helper ends when
/// stdin does.
func serve() {
    let worker = DispatchQueue(label: "patch-screen.requests")
    let reader = Thread {
        while let line = readLine() { worker.async { run(line) } }
        exit(0)
    }
    reader.name = "patch-screen.stdin"
    reader.start()
}
