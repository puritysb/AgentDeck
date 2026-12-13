// Covers the main display, menu bar included, with a neutral laptop wallpaper while
// the island is filmed, so no window, status item or clock from this Mac is recorded.
// The island panel sits at .statusBar and stays above it. Closes itself after the
// given seconds even if the capture script dies.
//
//   swiftc -O scripts/intro-film/backdrop.swift -o dist/intro-film/backdrop
//   backdrop <image.png> <seconds>
import AppKit

let args = CommandLine.arguments
guard args.count == 3, let image = NSImage(contentsOfFile: args[1]), let seconds = Double(args[2]) else {
    FileHandle.standardError.write("usage: backdrop <image.png> <seconds>\n".data(using: .utf8)!)
    exit(2)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let screen = NSScreen.screens[0]
let window = NSWindow(contentRect: screen.frame, styleMask: [.borderless], backing: .buffered, defer: false, screen: screen)
window.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 1)
window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
window.ignoresMouseEvents = true
window.hasShadow = false
let view = NSImageView(frame: NSRect(origin: .zero, size: screen.frame.size))
view.image = image
view.imageScaling = .scaleAxesIndependently
window.contentView = view
window.setFrame(screen.frame, display: true)
window.orderFrontRegardless()
print("backdrop \(Int(screen.frame.width))x\(Int(screen.frame.height)) scale \(screen.backingScaleFactor)")
fflush(stdout)
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { exit(0) }
signal(SIGTERM) { _ in exit(0) }
app.run()
