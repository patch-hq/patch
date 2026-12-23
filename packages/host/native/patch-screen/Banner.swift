// What the computer shows while a chat has it (design/screen-takeover): a border round every
// display and a banner on the main one. Main thread only. Nothing here takes focus.

import AppKit

private enum Palette {
    static func pair(_ light: UInt32, _ dark: UInt32) -> NSColor {
        func rgb(_ v: UInt32) -> NSColor {
            NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
        }
        return NSColor(name: nil) { $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? rgb(dark) : rgb(light) }
    }
    static let accent = pair(0x46802f, 0x77a966)
    static let onAccent = pair(0xffffff, 0x0f1a08)
    static let surface = pair(0xffffff, 0x2d2b28)
    static let ink = pair(0x1b1813, 0xefede9)
    static let muted = pair(0x645c50, 0x928d84)
    static let line = pair(0xddd6c6, 0x4a463f)
    static let neutral = NSColor(srgbRed: 0.6, green: 0.6, blue: 0.6, alpha: 1)
}

/// Clicks the helper posted itself must not press the banner's buttons.
private func isOwn(_ event: NSEvent) -> Bool {
    event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) == Int64(getpid())
}

private final class OverlayPanel: NSPanel {
    init(frame: NSRect, level: Int) {
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        self.level = NSWindow.Level(rawValue: level)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class BorderView: NSView {
    var driver = Driver.agent { didSet { needsDisplay = true } }
    override func draw(_ dirty: NSRect) {
        let width: CGFloat = driver == .agent ? 4 : 2
        if driver == .agent {
            // An inner glow: a ring just outside the display, whose shadow falls inwards.
            NSGraphicsContext.saveGraphicsState()
            NSBezierPath(rect: bounds).setClip()
            let glow = NSShadow()
            glow.shadowColor = Palette.accent.withAlphaComponent(0.45)
            glow.shadowBlurRadius = 28
            glow.set()
            Palette.accent.setStroke()
            let ring = NSBezierPath(rect: bounds.insetBy(dx: -20, dy: -20))
            ring.lineWidth = 40
            ring.stroke()
            NSGraphicsContext.restoreGraphicsState()
        }
        (driver == .agent ? Palette.accent : Palette.neutral).setStroke()
        let path = NSBezierPath(rect: bounds.insetBy(dx: width / 2, dy: width / 2))
        path.lineWidth = width
        path.stroke()
    }
}

private final class Chip: NSView {
    let title: String
    let filled: Bool
    let onPress: () -> Void
    private var pressed = false { didSet { needsDisplay = true } }

    init(title: String, filled: Bool, onPress: @escaping () -> Void) {
        self.title = title
        self.filled = filled
        self.onPress = onPress
        super.init(frame: .zero)
        let size = Chip.label(title, color: .black).size()
        frame.size = NSSize(width: ceil(size.width) + 24, height: 30)
    }
    required init?(coder: NSCoder) { fatalError() }

    private static func label(_ text: String, color: NSColor) -> NSAttributedString {
        NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 14, weight: .medium), .foregroundColor: color])
    }

    override func draw(_ dirty: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 15, yRadius: 15)
        (filled ? Palette.accent : Palette.surface).setFill()
        shape.fill()
        if !filled { Palette.line.setStroke(); shape.stroke() }
        if pressed { NSColor(white: 0, alpha: 0.12).setFill(); shape.fill() }
        let text = Chip.label(title, color: filled ? Palette.onAccent : Palette.ink)
        let size = text.size()
        text.draw(at: NSPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2))
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { if !isOwn(event) { pressed = true } }
    override func mouseUp(with event: NSEvent) {
        guard pressed else { return }
        pressed = false
        if bounds.contains(convert(event.locationInWindow, from: nil)) && !isOwn(event) { onPress() }
    }
}

private final class PillView: NSView {
    private let icon = NSImageView(image: NSImage(systemSymbolName: "display", accessibilityDescription: nil) ?? NSImage())
    private let headline = PillView.text(bold: true)
    private let detail = PillView.text(bold: false)
    private let hint = PillView.text(bold: false)
    private var chips: [Chip] = []

    override init(frame: NSRect) {
        super.init(frame: frame)
        detail.lineBreakMode = .byTruncatingTail
        for v in [icon, headline, detail, hint] as [NSView] { addSubview(v) }
        icon.contentTintColor = Palette.muted
        setAccessibilityRole(.group)
        setAccessibilityLabel("Patch screen control")
    }
    required init?(coder: NSCoder) { fatalError() }

    private static func text(bold: Bool) -> NSTextField {
        let f = NSTextField(labelWithString: "")
        f.font = NSFont.systemFont(ofSize: 14, weight: bold ? .semibold : .regular)
        f.textColor = bold ? Palette.ink : Palette.muted
        return f
    }

    func set(driver: Driver, title: String) {
        chips.forEach { $0.removeFromSuperview() }
        let stop = Chip(title: "Stop", filled: false) { emit("stop") }
        chips = driver == .agent ? [stop] : [Chip(title: "Hand back", filled: true) { emit("hand-back") }, stop]
        chips.forEach(addSubview)
        headline.stringValue = driver == .agent ? "Patch is using this Mac" : "You have control"
        detail.stringValue = driver == .agent ? title : "Agent paused"
        hint.stringValue = driver == .agent ? "· Move the mouse to take over" : ""
        needsLayout = true
    }

    override func layout() {
        super.layout()
        var right = bounds.width - 8
        for chip in chips.reversed() {
            right -= chip.frame.width
            chip.frame.origin = NSPoint(x: right, y: (bounds.height - chip.frame.height) / 2)
            right -= 8
        }
        icon.frame = NSRect(x: 16, y: (bounds.height - 16) / 2, width: 16, height: 16)
        let left: CGFloat = 42
        let row = headline.intrinsicContentSize.height
        headline.frame = NSRect(x: left, y: bounds.height / 2, width: right - left, height: row)
        let hintWidth = hint.stringValue.isEmpty ? 0 : ceil(hint.intrinsicContentSize.width) + 6
        detail.frame = NSRect(x: left, y: bounds.height / 2 - row, width: max(0, right - left - hintWidth), height: row)
        let used = min(detail.intrinsicContentSize.width, detail.frame.width)
        hint.frame = NSRect(x: left + used + 6, y: detail.frame.minY, width: hintWidth, height: row)
    }

    override func draw(_ dirty: NSRect) {
        Palette.surface.setFill()
        NSBezierPath(roundedRect: bounds, xRadius: bounds.height / 2, yRadius: bounds.height / 2).fill()
    }
}

final class Banner {
    static let shared = Banner()
    private var borders: [CGDirectDisplayID: (panel: OverlayPanel, view: BorderView)] = [:]
    private var pill: OverlayPanel?
    private let pillView = PillView(frame: .zero)
    private var driver = Driver.agent
    private var edge = Edge.top
    private var shown = false

    private init() {
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [self] _ in
            if shown { relayout() }
        }
    }

    /// Show or update. A title-only change redraws without moving anything.
    func show(driver: Driver, title: String) {
        self.driver = driver
        shown = true
        pillView.set(driver: driver, title: title)
        relayout()
    }

    func hide() {
        shown = false
        borders.values.forEach { $0.panel.orderOut(nil) }
        borders = [:]
        pill?.orderOut(nil)
        pill = nil
    }

    /// Called before the agent posts at `point` (CG coordinates, top-left origin) so the banner is
    /// never under it.
    static func avoid(_ point: CGPoint) {
        try? onMain { shared.move(avoiding: point) }
    }

    private func move(avoiding point: CGPoint) {
        guard shown, let layout = self.layout() else { return }
        let wanted = layout.edge(avoiding: point)
        if wanted != edge { edge = wanted; place(layout) }
    }

    private func layout() -> BannerLayout? {
        guard let main = NSScreen.screens.first else { return nil }
        let display = CGDisplayBounds(CGMainDisplayID())
        let size = NSSize(width: BannerLayout.width(on: display), height: 52)
        return BannerLayout(
            display: display, size: size,
            topInset: main.frame.maxY - main.visibleFrame.maxY + 12,
            bottomInset: main.visibleFrame.minY - main.frame.minY + 12
        )
    }

    private func place(_ layout: BannerLayout) {
        guard let main = NSScreen.screens.first, let pill else { return }
        let f = layout.frame(edge)
        pill.setFrame(NSRect(x: f.minX, y: main.frame.maxY - f.maxY, width: f.width, height: f.height), display: true)
        pillView.frame = NSRect(origin: .zero, size: f.size)
        pillView.needsLayout = true
        pillView.needsDisplay = true
    }

    private func relayout() {
        var live: Set<CGDirectDisplayID> = []
        for screen in NSScreen.screens {
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else { continue }
            live.insert(id)
            if borders[id] == nil {
                let panel = OverlayPanel(frame: screen.frame, level: Int(NSWindow.Level.screenSaver.rawValue))
                panel.ignoresMouseEvents = true
                let view = BorderView(frame: NSRect(origin: .zero, size: screen.frame.size))
                panel.contentView = view
                borders[id] = (panel, view)
            }
            let b = borders[id]!
            b.panel.setFrame(screen.frame, display: true)
            b.view.driver = driver
            b.panel.orderFrontRegardless()
        }
        for id in borders.keys where !live.contains(id) {
            borders[id]?.panel.orderOut(nil)
            borders[id] = nil
        }
        if pill == nil {
            let panel = OverlayPanel(frame: .zero, level: Int(NSWindow.Level.screenSaver.rawValue) + 1)
            panel.hasShadow = true
            panel.contentView = pillView
            pill = panel
        }
        if let layout = layout() { place(layout) }
        pill?.orderFrontRegardless()
    }
}
