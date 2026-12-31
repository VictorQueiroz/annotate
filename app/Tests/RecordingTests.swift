// Does everything in test/recording/scenarios.json in the app's own web view, with the events that macOS sends for a
// mouse, a trackpad and a keyboard. test/recording.test.ts does the same in a browser.
import AppKit
import SwiftUI
import Testing
import WebKit
@testable import Annotate

private struct Scenarios: Decodable { let scenarios: [Scenario] }
private struct Scenario: Decodable { let name: String, steps: [Step] }
private struct Place: Decodable {
  enum Part: String, Decodable { case wave, ruler, map }
  let x: Double, part: Part
  init(from d: Decoder) throws {
    var all = try d.unkeyedContainer()
    x = try all.decode(Double.self)
    part = try all.decode(Part.self)
  }
}
private struct Step: Decodable, CustomStringConvertible {
  let tap: String?, key: String?
  let press: Place?, move: Place?, release: Bool?, drag: [Place]?
  let scroll: [Double]?, pinch: Double?, at: Double?
  let expect: Expected?, still: Double?, reload: Bool?, resize: Double?
  var description: String { Mirror(reflecting: self).children.compactMap { c in "\(c.value)" == "nil" ? nil : "\(c.label!): \(c.value)" }.joined(separator: ", ") }
}
private struct Expected: Decodable {
  let view: [[Double]]?, span: [Double]?, sections: [[[Double]]]?, playing: Bool?
  let marker: [Double]?, lost: Int?, pictures: [Double]?
  func fits(_ s: State) -> Bool {
    func within(_ n: Double, _ r: [Double]) -> Bool { n >= r[0] - 1e-3 && n <= r[1] + 1e-3 }
    func pair(_ a: [Double], _ r: [[Double]]) -> Bool { zip(a, r).allSatisfy(within) }
    return (view.map { pair(s.view, $0) } ?? true) && (span.map { within(s.view[1] - s.view[0], $0) } ?? true)
      && (sections.map { $0.count == s.sections.count && zip(s.sections, $0).allSatisfy(pair) } ?? true)
      && (playing.map { $0 == s.playing } ?? true) && !s.moving && (marker.map { within(s.marker, $0) } ?? true)
      && (lost.map { $0 == s.lost } ?? true) && (pictures.map { within(Double(s.pictures), $0) } ?? true)
  }
}
private struct State: Decodable { let view: [Double], sections: [[Double]], playing: Bool, moving: Bool, marker: Double, lost: Int, pictures: Int }
private struct Box: Decodable { let x: Double, y: Double, width: Double, height: Double }
private struct Wrong: Error, CustomStringConvertible { let description: String }

/// There is no public way to make the event of a pinch.
private final class Pinch: NSEvent {
  var place = NSPoint.zero, by = 0.0, step = NSEvent.Phase.changed, number = 0
  weak var over: NSWindow?
  override var type: NSEvent.EventType { .magnify }
  override var locationInWindow: NSPoint { place }
  override var magnification: CGFloat { by }
  override var phase: NSEvent.Phase { step }
  override var windowNumber: Int { number }
  override var window: NSWindow? { over }
  override var modifierFlags: NSEvent.ModifierFlags { [] }
  override var timestamp: TimeInterval { ProcessInfo.processInfo.systemUptime }
}

@MainActor private final class Hand {
  let web: WKWebView, window: NSWindow, probe: String
  private var last = NSPoint.zero
  init(_ web: WKWebView, _ window: NSWindow, probe: String) { (self.web, self.window, self.probe) = (web, window, probe) }

  func ask<T: Decodable>(_ what: String, as: T.Type = T.self) async throws -> T? {
    let text = try await web.callAsyncJavaScript("\(probe)\nreturn JSON.stringify(probe.\(what) ?? null)", contentWorld: .page) as? String
    return try JSONDecoder().decode(T?.self, from: Data((text ?? "null").utf8))
  }
  func state() async throws -> State {
    for _ in 0..<200 {
      if !web.isLoading, let s = try? await ask("state()", as: State.self) { return s }
      try await Task.sleep(for: .milliseconds(50))
    }
    throw Wrong(description: "the recording did not come")
  }
  private func box(_ name: String = "") async throws -> Box {
    guard let b = try await ask("place(\"\(name)\")", as: Box.self) else { throw Wrong(description: "there is no “\(name)”") }
    return b
  }
  private func inWindow(_ x: Double, _ y: Double) -> NSPoint {
    web.convert(NSPoint(x: x, y: web.isFlipped ? y : web.bounds.height - y), to: nil)
  }
  private func point(_ p: Place) async throws -> NSPoint {
    let b = try await box(), y = switch p.part { case .ruler: 8.0; case .wave: 80.0; case .map: b.height - 10 }
    return inWindow(b.x + p.x * b.width, b.y + y)
  }
  private func mouse(_ type: NSEvent.EventType, _ at: NSPoint) {
    let e = NSEvent.mouseEvent(
      with: type, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)!
    switch type {
    case .leftMouseDown: web.mouseDown(with: e)
    case .leftMouseDragged: web.mouseDragged(with: e)
    default: web.mouseUp(with: e)
    }
    last = at
  }
  private func press(_ p: Place) async throws { mouse(.leftMouseDown, try await point(p)) }
  private func move(_ p: Place) async throws {
    let from = last, to = try await point(p)
    for i in 1...8 {
      let part = Double(i) / 8
      mouse(.leftMouseDragged, NSPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part))
      try await Task.sleep(for: .milliseconds(8))
    }
  }
  func release() { mouse(.leftMouseUp, last) }

  func reset() async throws {
    _ = try await state()
    _ = try? await ask("reset()", as: Bool.self)
    try await Task.sleep(for: .milliseconds(150))
    let s = try await state()
    guard s.sections.isEmpty, s.view == [0, 6] else { throw Wrong(description: "it does not begin again: \(s)") }
  }
  private func settled() async throws -> State {
    for _ in 0..<100 {
      let s = try await state()
      if !s.moving { return s }
      try await Task.sleep(for: .milliseconds(30))
    }
    throw Wrong(description: "the view does not come to rest")
  }
  private lazy var full = window.contentView!.frame.size
  func run(_ s: Step) async throws {
    // A hand aims at what it sees, so it waits until that stands still.
    if s.press != nil || s.drag != nil || s.scroll != nil || s.pinch != nil || s.reload == true { _ = try await settled() }
    if s.expect == nil, s.still == nil { _ = try await ask("count()", as: Bool.self) }
    if let part = s.resize {
      window.setContentSize(NSSize(width: (full.width * part).rounded(), height: full.height))
      try await Task.sleep(for: .milliseconds(200))
    }
    if s.reload == true {
      let before = try await state()
      web.reload()
      try await Task.sleep(for: .milliseconds(150))
      let after = try await settled()
      guard before.playing || (after.view == before.view && after.marker == before.marker) else {
        throw Wrong(description: "it was \(before) and is \(after)")
      }
    }
    if let name = s.tap {
      let b = try await box(name), at = inWindow(b.x + b.width / 2, b.y + b.height / 2)
      mouse(.leftMouseDown, at)
      mouse(.leftMouseUp, at)
    }
    if let key = s.key {
      _ = try await ask("focus()", as: Bool.self)
      let (text, code): (String, UInt16) = switch key {
      case "Home": ("\u{F729}", 115)
      case "End": ("\u{F72B}", 119)
      case "Backspace": ("\u{7F}", 51)
      case "+": ("+", 24)
      case "-": ("-", 27)
      case "0": ("0", 29)
      case "m": ("m", 46)
      default: throw Wrong(description: "no key \(key)")
      }
      for type in [NSEvent.EventType.keyDown, .keyUp] {
        let e = NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: key == "+" ? .shift : [], timestamp: ProcessInfo.processInfo.systemUptime,
          windowNumber: window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code)!
        type == .keyDown ? web.keyDown(with: e) : web.keyUp(with: e)
      }
    }
    if let p = s.press { try await press(p) }
    if let p = s.move { try await move(p) }
    if s.release == true { release() }
    if let d = s.drag {
      try await press(d[0])
      try await move(d[1])
      release()
    }
    if let by = s.scroll {
      let at = try await point(Place(0.5, .wave))
      // macOS counts the other way round than the web. Without a window, the place on the screen is taken as the one in it.
      let e = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(-by[1]), wheel2: Int32(-by[0]), wheel3: 0)!
      e.location = CGPoint(x: at.x, y: NSScreen.screens[0].frame.height - at.y)
      web.scrollWheel(with: NSEvent(cgEvent: e)!)
    }
    if let scale = s.pinch {
      let at = try await point(Place(s.at!, .wave))
      let part = scale.squareRoot() - 1 // each step is of what there is by then
      for (phase, by) in [(NSEvent.Phase.began, 0), (.changed, part), (.changed, part), (.ended, 0)] {
        let e = Pinch()
        (e.place, e.by, e.step, e.number, e.over) = (at, by, phase, window.windowNumber, window)
        web.magnify(with: e)
        try await Task.sleep(for: .milliseconds(30))
      }
    }
    if let want = s.expect {
      let end = ContinuousClock.now + .seconds(5)
      while true {
        let now = try await state()
        if want.fits(now) { break }
        guard ContinuousClock.now < end else { throw Wrong(description: "it is \(now)") }
        try await Task.sleep(for: .milliseconds(30))
      }
    }
    if let seconds = s.still {
      try await Task.sleep(for: .milliseconds(100))
      let before = try await state().view, end = ContinuousClock.now + .seconds(seconds)
      while ContinuousClock.now < end {
        let now = try await state().view
        guard now == before else { throw Wrong(description: "the view went from \(before) to \(now)") }
        try await Task.sleep(for: .milliseconds(50))
      }
    }
  }
}
extension Place {
  fileprivate init(_ x: Double, _ part: Part) { (self.x, self.part) = (x, part) }
}

/// A video plays in the app with the waveform of its sound, also in the format of most cameras and phones. Parts of it can
/// have a region. What hands do on the picture is tested in test/video.test.ts.
@MainActor @Test(.timeLimit(.minutes(1)), arguments: ["webm", "mp4"]) func aVideoInTheApp(_ format: String) async throws {
  final class Here {}
  let from = Bundle(for: Here.self).resourceURL!.appending(path: "recording")
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.copyItem(at: Bundle.main.resourceURL!.appending(path: "fixture"), to: folder)
  defer { try? FileManager.default.removeItem(at: folder) }
  if format == "mp4" {
    try FileManager.default.copyItem(at: from.appending(path: "shapes.mp4"), to: folder.appending(path: "film/media/shapes.mp4"))
    let job = folder.appending(path: "film/job.json")
    try String(contentsOf: job, encoding: .utf8).replacing("shapes.webm", with: "shapes.mp4").replacing(/,\s*"sha256": "[0-9a-f]+"/, with: "")
      .write(to: job, atomically: true, encoding: .utf8)
  }
  let backend = try await Backend(folder: folder, settings: .init())
  defer { backend.stop() }
  let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 900, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.level = .floating
  window.contentView = NSHostingView(rootView: WebTask(model: Model(), connection: backend.connection, route: ["film", "f1"], places: UserDefaults(suiteName: UUID().uuidString)!))
  window.makeKeyAndOrderFront(nil)
  defer { window.close() }
  func find(_ v: NSView) -> WKWebView? { v as? WKWebView ?? v.subviews.lazy.compactMap(find).first }
  var web: WKWebView?
  for _ in 0..<100 where web == nil {
    web = find(window.contentView!)
    try await Task.sleep(for: .milliseconds(50))
  }
  let view = try #require(web)
  func until(_ what: String) async throws {
    for _ in 0..<200 {
      if !view.isLoading, (try? await view.callAsyncJavaScript("return !!(\(what))", contentWorld: .page)) as? Bool == true { return }
      try await Task.sleep(for: .milliseconds(50))
    }
    throw Wrong(description: "never: \(what), but: \(String(describing: try? await view.callAsyncJavaScript("return document.body.innerText", contentWorld: .page)))")
  }
  func click(_ name: String) async throws {
    let at = "[...document.querySelectorAll('button')].find((b) => !b.disabled && (b.ariaLabel ?? b.innerText).startsWith('\(name)'))"
    try await until(at)
    _ = try await view.callAsyncJavaScript("\(at).click()", contentWorld: .page)
  }
  try await until("""
    (() => {
      const c = document.querySelector('canvas');
      if (c?.dataset.renderer !== 'vulkan' || !c.width || !c.height) return false;
      return c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i) => i%4===3 && v>0);
    })()
    """)
  try await until("document.querySelector('canvas')?.dataset.heard && document.querySelector('video').videoWidth === 640")
  try await until("document.querySelector('[aria-label^=\"Look of the waveform\"]')")
  try await click("Mark from here")
  try await click("Play")
  try await until("document.querySelector('video').currentTime > 0.5")
  try await click("Pause")
  try await click("Mark from 0:00.00 to here")
  try await click("Add a region")
  try await until("document.querySelector('[aria-label=\"Region of section 1\"]')")
  try await click("Play section 1")
  try await until("document.querySelector('[aria-label=Pause]')")
  try await until("document.querySelector('[aria-label=Play]') && document.querySelector('[aria-label=\"Region of section 1\"]')")

  // What a program or this app saves gets its prints on a page that nobody sees.
  let c = backend.connection
  let d: Detail = try await c.ask("GET", Connection.path("jobs", "film", "tasks", "f1"))
  let said = #"{"shapes":[{"from":0.5,"to":1.5,"region":{"x":0.1,"y":0.1,"width":0.5,"height":0.5},"values":{"colour":"red"},"written":{}}]}"#
  let a = Annotation(values: try JSONDecoder().decode([String: Value].self, from: Data(said.utf8)), written: [:], plays: 0, seconds: 1)
  let _: Given = try await c.ask("POST", "annotations", body: SaveRequest(save: "00000000000000ab", job: "film", task: "f1", material: d.material!, annotation: a))
  try await Prints.make(c, "film", "f1").value
  struct Prints_: Decodable { struct Part: Decodable { struct Look: Decodable { var at: Double, look: String }; var looks: [Look]?; var sound: String? }; var parts: [Part]? }
  let made: Prints_ = try await c.ask("GET", Connection.path("jobs", "film", "prints", "00000000000000ab"))
  let part = try #require(made.parts?.first)
  #expect(made.parts?.count == 1 && part.looks?.count == 3)
  #expect(Set(part.looks?.map(\.look) ?? []).count == 3, "the shapes move, so each picture is another one")
  #expect(part.sound?.isEmpty == false)
}

@MainActor @Test(.timeLimit(.minutes(3))) func aRecordingInTheApp() async throws {
  final class Here {}
  let from = Bundle(for: Here.self).resourceURL!.appending(path: "recording")
  let all = try JSONDecoder().decode(Scenarios.self, from: Data(contentsOf: from.appending(path: "scenarios.json"))).scenarios
  #expect(all.count > 10)
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.copyItem(at: Bundle.main.resourceURL!.appending(path: "fixture"), to: folder)
  defer { try? FileManager.default.removeItem(at: folder) }
  let backend = try await Backend(folder: folder, settings: .init())
  defer { backend.stop() }

  let suite = "annotate-\(UUID().uuidString)", places = UserDefaults(suiteName: suite)!
  defer { places.removePersistentDomain(forName: suite) }
  // The view that the app itself shows for such a task, in a window that is really on the screen, or it would not draw.
  let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 900, height: 760), styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.level = .floating
  window.contentView = NSHostingView(rootView: WebTask(model: Model(), connection: backend.connection, route: ["sounds", "s1"], places: places))
  window.makeKeyAndOrderFront(nil)
  defer { window.close() }
  func find(_ v: NSView) -> WKWebView? { v as? WKWebView ?? v.subviews.lazy.compactMap(find).first }
  var web: WKWebView?
  for _ in 0..<100 where web == nil {
    web = find(window.contentView!)
    try await Task.sleep(for: .milliseconds(50))
  }
  let view = try #require(web)
  window.makeFirstResponder(view)
  let hand = Hand(view, window, probe: try String(contentsOf: from.appending(path: "probe.js"), encoding: .utf8))
  for s in all {
    do {
      try await hand.reset()
    } catch { Issue.record("\(s.name): \(error)"); continue }
    for (n, step) in s.steps.enumerated() {
      do { try await hand.run(step) } catch {
        hand.release()
        Issue.record("\(s.name), step \(n + 1), \(step): \(error)")
        break
      }
    }
  }

  // The web view forgets everything when the app quits. The app does not.
  try await hand.reset()
  for text in [#"{"tap":"Zoom in"}"#, #"{"tap":"Zoom in"}"#, #"{"drag":[[0.7,"map"],[0.73,"map"]]}"#, #"{"press":[0.4,"wave"]}"#, #"{"release":true}"#, #"{"expect":{"marker":[4.1,4.4]}}"#] {
    try await hand.run(JSONDecoder().decode(Step.self, from: Data(text.utf8)))
  }
  try await Task.sleep(for: .milliseconds(600))
  let before = try await hand.state()
  window.contentView = NSView()
  let kept = view.configuration.websiteDataStore
  await kept.removeData(ofTypes: [WKWebsiteDataTypeLocalStorage], modifiedSince: .distantPast)
  window.contentView = NSHostingView(rootView: WebTask(model: Model(), connection: backend.connection, route: ["sounds", "s1"], places: places))
  var again: WKWebView?
  for _ in 0..<100 where again == nil {
    again = find(window.contentView!)
    try await Task.sleep(for: .milliseconds(50))
  }
  let after = try await Hand(#require(again), window, probe: hand.probe).state()
  #expect(after.view == before.view && after.marker == before.marker, "it was \(before) and is \(after)")
}
