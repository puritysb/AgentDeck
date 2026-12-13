// Moves the real cursor to an element of the running AgentDeck island and clicks it,
// so the film shows a genuine interaction. Elements are found through Accessibility.
//
//   swiftc -O scripts/intro-film/island-click.swift -o dist/intro-film/island-click
//   island-click <pid> dump                    # list buttons and their frames
//   island-click <pid> click "<label>" [ms]    # glide for ms (default 700), then click
//   island-click <pid> hover "<label>" [ms]    # glide only
//   island-click <pid> point <x> <y> [ms]      # glide to a global point (top-left origin)
import AppKit
import ApplicationServices

let args = CommandLine.arguments
guard args.count >= 3, let pid = pid_t(args[1]) else {
    FileHandle.standardError.write("usage: island-click <pid> dump|click|hover|point …\n".data(using: .utf8)!)
    exit(2)
}

func attr<T>(_ e: AXUIElement, _ name: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success else { return nil }
    return value as? T
}

func frame(_ e: AXUIElement) -> CGRect? {
    guard let p: AXValue = attr(e, kAXPositionAttribute), let s: AXValue = attr(e, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero, size = CGSize.zero
    AXValueGetValue(p, .cgPoint, &point)
    AXValueGetValue(s, .cgSize, &size)
    return CGRect(origin: point, size: size)
}

func labels(_ e: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute, "AXIdentifier"]
        .compactMap { (attr(e, $0) as String?)?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
}

func walk(_ e: AXUIElement, depth: Int = 0, _ visit: (AXUIElement, String, Int) -> Void) {
    guard depth < 40 else { return }
    let role: String = attr(e, kAXRoleAttribute) ?? "?"
    visit(e, role, depth)
    let children: [AXUIElement] = attr(e, kAXChildrenAttribute) ?? []
    for child in children { walk(child, depth: depth + 1, visit) }
}

let app = AXUIElementCreateApplication(pid)
let windows: [AXUIElement] = attr(app, kAXWindowsAttribute) ?? []

func find(_ label: String) -> CGRect? {
    var best: CGRect?
    for window in windows {
        walk(window) { e, role, _ in
            guard best == nil, ["AXButton", "AXRadioButton", "AXCheckBox", "AXStaticText", "AXGroup"].contains(role),
                  labels(e).contains(where: { $0 == label }), let f = frame(e), f.width > 0 else { return }
            best = f
        }
    }
    return best
}

func glide(to target: CGPoint, ms: Int) {
    let start = CGEvent(source: nil)?.location ?? target
    let steps = max(1, ms / 8)
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let k = t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
        let p = CGPoint(x: start.x + (target.x - start.x) * k, y: start.y + (target.y - start.y) * k)
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(8000)
    }
}

func click(at p: CGPoint) {
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(70_000)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
}

switch args[2] {
case "dump":
    for window in windows {
        print("window", frame(window).map { "\($0)" } ?? "?", labels(window))
        walk(window) { e, role, depth in
            let l = labels(e)
            guard !l.isEmpty || role == "AXButton" else { return }
            print(String(repeating: "  ", count: depth), role, l, frame(e).map { "\(Int($0.midX)),\(Int($0.midY)) \(Int($0.width))x\(Int($0.height))" } ?? "")
        }
    }
case "click", "hover":
    guard args.count >= 4 else { exit(2) }
    guard let f = find(args[3]) else { print("not found: \(args[3])"); exit(1) }
    let p = CGPoint(x: f.midX, y: f.midY)
    glide(to: p, ms: args.count > 4 ? Int(args[4]) ?? 700 : 700)
    if args[2] == "click" { usleep(180_000); click(at: p) }
    print("\(args[2]) \(args[3]) at \(Int(p.x)),\(Int(p.y))")
case "point":
    guard args.count >= 5, let x = Double(args[3]), let y = Double(args[4]) else { exit(2) }
    glide(to: CGPoint(x: x, y: y), ms: args.count > 5 ? Int(args[5]) ?? 700 : 700)
default:
    exit(2)
}
