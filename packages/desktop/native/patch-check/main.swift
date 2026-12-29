// patch-check — the desktop shell's device check on a Mac (spec/10 § Device check).
//
//   patch-check status   {"status":"ready"|"locked"|"unsupported"}; never asks the person
//   patch-check enroll   makes a Secure Enclave key: {"blob","publicKey"}; never asks the person
//   patch-check sign     signs with a key made by `enroll`; macOS shows Touch ID or the password
//
// A request is one JSON object on stdin, never on the command line:
//   {"blob": base64, "message": text, "what": text, "interactive": false}
// `what` is the reason macOS shows. `interactive: false` is for tests: a sign that would ask
// the person is refused instead. The answer is one JSON line on stdout and exit 0: a result,
// {"cancelled":true}, {"locked":true}, {"unsupported":true} or {"error": words}. Nothing here
// reads, keeps or logs a password; the system's window takes it.
//
// NO FALLBACK: a key that will not load is an error, never a new key.

import CryptoKit
import Foundation
import LocalAuthentication

struct Request: Decodable {
    var blob: String?
    var message: String?
    var what: String?
    var interactive: Bool?
}

func base64url(_ data: Data) -> String {
    data.base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}

func answer(_ object: [String: Any]) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    FileHandle.standardOutput.write(data + Data("\n".utf8))
    exit(0)
}

func die(_ message: String) -> Never {
    FileHandle.standardError.write(Data("patch-check: \(message)\n".utf8))
    exit(1)
}

/// The security framework's "interaction not allowed": the Mac is locked.
let errSecInteractionNotAllowedStatus: Int32 = -25308

func isLocked(_ error: Error) -> Bool {
    if case CryptoKitError.underlyingCoreCryptoError(let status) = error {
        return status == errSecInteractionNotAllowedStatus
    }
    return (error as NSError).code == Int(errSecInteractionNotAllowedStatus)
}

/// The person closed the window, or the system did: LAError's three cancels, and the security
/// framework's own "user canceled".
func isCancelled(_ error: Error) -> Bool {
    if let la = error as? LAError {
        return [.userCancel, .appCancel, .systemCancel].contains(la.code)
    }
    if case CryptoKitError.underlyingCoreCryptoError(let status) = error {
        return status == errSecUserCanceled
    }
    return false
}

func fail(_ error: Error, _ doing: String) -> Never {
    if isLocked(error) { answer(["locked": true]) }
    if isCancelled(error) { answer(["cancelled": true]) }
    answer(["error": "\(doing): \(error)"])
}

func accessControl() -> SecAccessControl {
    var failure: Unmanaged<CFError>?
    guard
        let control = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage, .userPresence], &failure)
    else { die("could not make the access control: \(failure!.takeRetainedValue())") }
    return control
}

func makeKey() -> SecureEnclave.P256.Signing.PrivateKey {
    guard SecureEnclave.isAvailable else { answer(["unsupported": true]) }
    do { return try SecureEnclave.P256.Signing.PrivateKey(accessControl: accessControl()) }
    catch { fail(error, "could not make the check key") }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
var request = Request()
if !input.isEmpty {
    guard let parsed = try? JSONDecoder().decode(Request.self, from: input) else { die("stdin is not a request") }
    request = parsed
}

switch CommandLine.arguments.dropFirst().first {
case "status":
    _ = makeKey()
    answer(["status": "ready"])

case "enroll":
    let key = makeKey()
    answer([
        "blob": key.dataRepresentation.base64EncodedString(),
        "publicKey": base64url(key.publicKey.x963Representation),
    ])

case "sign":
    guard SecureEnclave.isAvailable else { answer(["unsupported": true]) }
    guard let blob = request.blob.flatMap({ Data(base64Encoded: $0) }), !blob.isEmpty else {
        answer(["error": "the saved check key is not a key"])
    }
    guard let message = request.message, let what = request.what, !what.isEmpty else {
        die("sign needs a message and what")
    }
    let context = LAContext()
    context.localizedReason = what
    if request.interactive == false { context.interactionNotAllowed = true }
    let key: SecureEnclave.P256.Signing.PrivateKey
    do { key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context) }
    catch { answer(["error": "the saved check key could not be opened: \(error)"]) }
    do {
        let signature = try key.signature(for: Data(message.utf8))
        answer([
            "signature": base64url(signature.derRepresentation),
            "publicKey": base64url(key.publicKey.x963Representation),
        ])
    } catch { fail(error, "could not sign") }

default:
    die("usage: patch-check status|enroll|sign")
}
