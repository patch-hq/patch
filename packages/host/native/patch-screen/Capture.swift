// Screenshots, with the helper's own windows left out by the capture filter.

import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers


func screenshot(maxSide: Int) throws -> [String: Any] {
    let sem = DispatchSemaphore(value: 0)
    var image: CGImage?
    var failure: Error?
    Task {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                throw Failure(code: "screen_unavailable", message: "no display to capture")
            }
            let filter = SCContentFilter(
                display: display,
                excludingApplications: content.applications.filter { $0.processID == getpid() },
                exceptingWindows: []
            )
            let config = SCStreamConfiguration()
            let scale = min(1.0, Double(maxSide) / Double(max(display.width, display.height)))
            config.width = Int(Double(display.width) * scale)
            config.height = Int(Double(display.height) * scale)
            config.showsCursor = true
            image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        } catch { failure = error }
        sem.signal()
    }
    sem.wait()
    if let f = failure as? Failure { throw f }
    if let failure { throw Failure(code: "screen_error", message: "screen capture failed: \(failure.localizedDescription)") }
    guard let image else { throw Failure(code: "screen_error", message: "screen capture returned nothing") }
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
        throw Failure(code: "screen_error", message: "could not encode PNG")
    }
    CGImageDestinationAddImage(dest, image, nil)
    CGImageDestinationFinalize(dest)
    let bounds = CGDisplayBounds(CGMainDisplayID())
    return ["png": (data as Data).base64EncodedString(), "width": image.width, "height": image.height,
            "screenWidth": Int(bounds.width), "screenHeight": Int(bounds.height)]
}

