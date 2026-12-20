// ============================================================
// violet-input — Violet's mouse & keyboard helper for macOS.
// Same line protocol as the Windows helper in input.js:
//   stdin:  {"op":"click","x":100,"y":200,"button":"left","count":1,"id":7}
//   stdout: READY  then  OK <id>  or  ERR <id> <message>
// Coordinates are macOS points from the top-left of the main display
// (the same numbers Electron's screen module uses).
// Keys arrive as Windows virtual-key codes and are mapped to Mac keys.
// Needs: System Settings → Privacy & Security → Accessibility → Violet.
// Build: swiftc -O violet-input.swift -o violet-input
// ============================================================
import Foundation
import CoreGraphics
import ApplicationServices
import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
func say(_ s: String) { print(s); fflush(stdout) }

struct Fail: Error { let message: String }

/// Play/pause, next, previous: the same "system" key events the Mac keyboard's media keys send.
func media(_ name: String) throws {
    let codes = ["playPause": 16, "next": 17, "previous": 18]   // NX_KEYTYPE_PLAY / NEXT / PREVIOUS
    guard let k = codes[name] else { throw Fail(message: "Unknown media key \(name)") }
    for down in [true, false] {
        let flags = NSEvent.ModifierFlags(rawValue: down ? 0xa00 : 0xb00)
        let data1 = (k << 16) | ((down ? 0xa : 0xb) << 8)
        guard let e = NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: flags,
                                         timestamp: 0, windowNumber: 0, context: nil,
                                         subtype: 8, data1: data1, data2: -1) else { throw Fail(message: "Couldn't make the media key") }
        e.cgEvent?.post(tap: .cghidEventTap)
        usleep(20000)
    }
}

// Windows VK → Mac virtual keycode
let keyMap: [Int: CGKeyCode] = {
    var m: [Int: CGKeyCode] = [:]
    let letters: [Character: CGKeyCode] = ["A": 0x00, "S": 0x01, "D": 0x02, "F": 0x03, "H": 0x04, "G": 0x05, "Z": 0x06, "X": 0x07,
        "C": 0x08, "V": 0x09, "B": 0x0B, "Q": 0x0C, "W": 0x0D, "E": 0x0E, "R": 0x0F, "Y": 0x10, "T": 0x11, "O": 0x1F,
        "U": 0x20, "I": 0x22, "P": 0x23, "L": 0x25, "J": 0x26, "K": 0x28, "N": 0x2D, "M": 0x2E]
    for (ch, code) in letters { m[Int(ch.asciiValue!)] = code }
    let digits: [Character: CGKeyCode] = ["1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "6": 0x16, "5": 0x17, "9": 0x19, "7": 0x1A, "8": 0x1C, "0": 0x1D]
    for (ch, code) in digits { m[Int(ch.asciiValue!)] = code }
    let named: [Int: CGKeyCode] = [
        0x0D: 0x24 /* enter */, 0x09: 0x30 /* tab */, 0x20: 0x31 /* space */, 0x08: 0x33 /* backspace */,
        0x1B: 0x35 /* esc */, 0x2E: 0x75 /* forward delete */, 0x24: 0x73 /* home */, 0x23: 0x77 /* end */,
        0x21: 0x74 /* page up */, 0x22: 0x79 /* page down */, 0x25: 0x7B, 0x27: 0x7C, 0x28: 0x7D, 0x26: 0x7E,
        0x14: 0x39 /* caps */, 0x70: 0x7A, 0x71: 0x78, 0x72: 0x63, 0x73: 0x76, 0x74: 0x60, 0x75: 0x61,
        0x76: 0x62, 0x77: 0x64, 0x78: 0x65, 0x79: 0x6D, 0x7A: 0x67, 0x7B: 0x6F]
    for (k, v) in named { m[k] = v }
    return m
}()
// Modifiers: ctrl, alt(option), shift, win(command)
let modMap: [Int: (CGKeyCode, CGEventFlags)] = [
    0x11: (0x3B, .maskControl), 0x12: (0x3A, .maskAlternate), 0x10: (0x38, .maskShift), 0x5B: (0x37, .maskCommand)]

func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }
func pause(_ ms: UInt32) { usleep(ms * 1000) }
func pt(_ c: [String: Any], _ kx: String = "x", _ ky: String = "y") -> CGPoint {
    CGPoint(x: (c[kx] as? NSNumber)?.doubleValue ?? 0, y: (c[ky] as? NSNumber)?.doubleValue ?? 0)
}

func move(_ p: CGPoint) {
    post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
}

func click(_ p: CGPoint, button: String, count: Int) {
    let (down, up, btn): (CGEventType, CGEventType, CGMouseButton) =
        button == "right" ? (.rightMouseDown, .rightMouseUp, .right)
        : button == "middle" ? (.otherMouseDown, .otherMouseUp, .center)
        : (.leftMouseDown, .leftMouseUp, .left)
    move(p); pause(20)
    for i in 1...max(1, min(count, 3)) {
        let d = CGEvent(mouseEventSource: nil, mouseType: down, mouseCursorPosition: p, mouseButton: btn)
        let u = CGEvent(mouseEventSource: nil, mouseType: up, mouseCursorPosition: p, mouseButton: btn)
        d?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        u?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        post(d); pause(15); post(u); pause(40)
    }
}

func drag(_ a: CGPoint, _ b: CGPoint) {
    move(a); pause(30)
    post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left))
    let steps = 20
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
        post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left))
        pause(12)
    }
    post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left))
}

func scroll(_ p: CGPoint, notches: Int) {
    move(p); pause(15)
    // Windows: +1 notch = scroll up. Mac lines: positive = up too. ~3 lines per notch.
    post(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(notches * 3), wheel2: 0, wheel3: 0))
}

func type(_ text: String) {
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        let chunk = Array(units[i..<min(i + 16, units.count)])
        i += chunk.count
        if chunk == [10] || chunk == [13] { combo([0x0D]); continue }
        let d = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)
        let u = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
        chunk.withUnsafeBufferPointer { buf in
            d?.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
            u?.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
        }
        post(d); pause(5); post(u); pause(10)
    }
}

func combo(_ vks: [Int]) {
    var flags: CGEventFlags = []
    var mods: [CGKeyCode] = []
    var keys: [CGKeyCode] = []
    for vk in vks {
        if let (code, flag) = modMap[vk] { flags.insert(flag); mods.append(code) }
        else if let code = keyMap[vk] { keys.append(code) }
    }
    for code in mods {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true); e?.flags = flags; post(e); pause(10)
    }
    if keys.isEmpty, let last = mods.last {  // a lone modifier, e.g. just "cmd"
        let e = CGEvent(keyboardEventSource: nil, virtualKey: last, keyDown: false); e?.flags = []; post(e)
        return
    }
    for code in keys {
        let d = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true); d?.flags = flags; post(d); pause(15)
        let u = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false); u?.flags = flags; post(u); pause(10)
    }
    for code in mods.reversed() {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false); e?.flags = []; post(e); pause(10)
    }
}

func waitMods(_ ms: Int) {
    let deadline = Date().addingTimeInterval(Double(ms) / 1000)
    let mask: CGEventFlags = [.maskCommand, .maskAlternate, .maskShift, .maskControl]
    while Date() < deadline {
        if CGEventSource.flagsState(.combinedSessionState).intersection(mask).isEmpty { return }
        pause(30)
    }
}

// Ask for Accessibility once (shows the system prompt the first time).
let trusted = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
let needAccess = "Allow Violet to control your Mac: System Settings → Privacy & Security → Accessibility → turn on Violet, then try again."
say("READY")

while let line = readLine() {
    var id = 0
    do {
        guard let data = line.data(using: .utf8),
              let c = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Fail(message: "Bad command") }
        id = (c["id"] as? NSNumber)?.intValue ?? 0
        let op = c["op"] as? String ?? ""
        if op != "waitmods" && op != "open" && !AXIsProcessTrusted() { throw Fail(message: needAccess) }
        func decoded() -> String {
            guard let b = c["b64"] as? String, let d = Data(base64Encoded: b) else { return "" }
            return String(data: d, encoding: .utf8) ?? ""
        }
        switch op {
        case "move": move(pt(c))
        case "click": click(pt(c), button: c["button"] as? String ?? "left", count: (c["count"] as? NSNumber)?.intValue ?? 1)
        case "drag": drag(pt(c), pt(c, "toX", "toY"))
        case "scroll": scroll(pt(c), notches: (c["amount"] as? NSNumber)?.intValue ?? 0)
        case "type": type(decoded())
        case "keys": combo((c["vks"] as? [NSNumber] ?? []).map { $0.intValue })
        case "media": try media(c["key"] as? String ?? "")
        case "waitmods": waitMods((c["ms"] as? NSNumber)?.intValue ?? 1500)
        case "open":
            // Links and paths open as they are; a plain name ("Safari") opens that app
            let target = decoded()
            let isLinkOrPath = target.contains("://") || target.hasPrefix("/") || target.hasPrefix("~")
            let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = isLinkOrPath ? [target] : ["-a", target]
            try p.run()
            p.waitUntilExit()
            if p.terminationStatus != 0 { throw Fail(message: "Couldn't open \(target)") }
        default: throw Fail(message: "Unknown action \(op)")
        }
        say("OK \(id)")
    } catch let f as Fail {
        say("ERR \(id) \(f.message)")
    } catch {
        say("ERR \(id) \(error.localizedDescription)")
    }
}
_ = trusted
