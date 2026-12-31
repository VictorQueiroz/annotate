import SwiftUI
import WebKit

/// Recordings with their waveform and sections, and files that a person adds, are drawn by the page that a phone shows.
/// This app's own backend serves it, so nothing comes from elsewhere and there is one engine for both.
struct WebTask: NSViewRepresentable {
  let model: Model, connection: Connection
  /// Job, task, and the audit if there is one.
  let route: [String]
  /// Keeps where the person was in each recording.
  var places = UserDefaults.standard

  /// Whether a task needs it.
  static func draws(_ job: JobInfo, _ task: JobTask?, reopened: Bool = false) -> Bool {
    // The page also compares a file with what the person saw before.
    reopened && task?.media?.isEmpty == false || job.fields.contains { $0.type == .sections || $0.type == .files } || task?.media?.contains { $0.type == .audio || $0.type == .patch || $0.type == .scene } ?? false
  }
  /// One for all, so what a person has begun is still there when they come back to a task.
  @MainActor fileprivate static let store = WKWebsiteDataStore.nonPersistent()

  fileprivate static let key = "places"

  func makeCoordinator() -> Coordinator { .init(model, places) }
  func makeNSView(context: Context) -> WKWebView {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = Self.store
    c.mediaTypesRequiringUserActionForPlayback = []
    // The page has a new address each time the app starts, and its storage is gone with the old one. So the app keeps
    // what page/places.ts writes, and puts it back before the page looks.
    if let kept = places.string(forKey: Self.key), let text = try? String(data: JSONEncoder().encode(kept), encoding: .utf8) {
      c.userContentController.addUserScript(
        WKUserScript(
          source: "try { localStorage.getItem('places') ?? localStorage.setItem('places', \(text)) } catch {}", injectionTime: .atDocumentStart,
          forMainFrameOnly: true))
    }
    c.userContentController.addScriptMessageHandler(SceneDevice(), contentWorld: .page, name: "vulkan")
    c.userContentController.add(context.coordinator, name: Self.key)
    let view = WKWebView(frame: .zero, configuration: c)
    view.navigationDelegate = context.coordinator
    view.uiDelegate = context.coordinator
    view.underPageBackgroundColor = .textBackgroundColor
    view.setAccessibilityLabel("Task")
    context.coordinator.follow(view)
    let route = route, to = URL(string: "?app#/\(route.map { Connection.path($0) }.joined(separator: "/"))", relativeTo: connection.home)!
    context.coordinator.route = route
    let cookie = HTTPCookie(properties: [.name: "annotate", .value: connection.key, .domain: "localhost", .path: "/"])!
    Task {
      await Self.store.httpCookieStore.setCookie(cookie)
      view.load(URLRequest(url: to))
    }
    return view
  }
  static func dismantleNSView(_ view: WKWebView, coordinator _: Coordinator) {
    // It holds on to its handlers, and they to it.
    view.configuration.userContentController.removeAllScriptMessageHandlers()
  }
  func updateNSView(_ view: WKWebView, context: Context) {
    guard context.coordinator.route != route else { return }
    context.coordinator.route = route
    let hash = "#/" + route.map { Connection.path($0) }.joined(separator: "/")
    view.callAsyncJavaScript("location.hash = to", arguments: ["to": hash], in: nil, in: .page)
  }

  @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let model: Model, places: UserDefaults
    var route: [String] = []
    private var watch: NSKeyValueObservation?
    init(_ model: Model, _ places: UserDefaults) { (self.model, self.places) = (model, places) }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
      if let text = message.body as? String, text.utf8.count < 100_000 { places.set(text, forKey: WebTask.key) }
    }

    /// The page goes to the next task by itself. The list follows it.
    func follow(_ view: WKWebView) {
      watch = view.observe(\.url) { [weak self] view, _ in
        MainActor.assumeIsolated {
          guard let self, let now = Self.route(view.url), now != self.route, now.first == self.route.first else { return }
          self.route = now
          self.model.open(now[1])
        }
      }
    }
    static func route(_ url: URL?) -> [String]? {
      guard let hash = url?.fragment(percentEncoded: true) else { return nil }
      let parts = hash.split(separator: "/").map { $0.removingPercentEncoding ?? String($0) }
      return parts.count < 2 ? nil : parts
    }
    func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
      let url = action.request.url
      return url?.host() == "localhost" || url?.scheme == "blob" ? .allow : .cancel
    }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }
    func webView(_: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame _: WKFrameInfo) async -> [URL]? {
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = p.allowsMultipleSelection
      panel.allowedContentTypes = [.image, .audio]
      return await panel.begin() == .OK ? panel.urls : nil
    }
  }
}

/// Keeps how the files looked and sounded that a person annotated without the page, so a later change can be found in them.
/// page/prints.ts does it, on a page that nobody sees and that goes away afterwards.
@MainActor final class Prints: NSObject, WKNavigationDelegate {
  private static var last: Task<Void, any Error>?
  private var opened: CheckedContinuation<Void, any Error>?

  @discardableResult static func make(_ connection: Connection, _ job: String, _ task: String) -> Task<Void, any Error> {
    let before = last
    let now = Task {
      _ = await before?.result
      // Without them, only the comments on a later change are missing. The next visit to the task tries again.
      try await Prints().make(connection, job, task)
    }
    last = now
    return now
  }
  private func make(_ connection: Connection, _ job: String, _ task: String) async throws {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = WebTask.store
    c.mediaTypesRequiringUserActionForPlayback = []
    c.preferences.inactiveSchedulingPolicy = .none
    let view = WKWebView(frame: .init(x: 0, y: 0, width: 400, height: 400), configuration: c)
    view.navigationDelegate = self
    // WebKit lets a page stand still that is in no window. This one is beside every screen.
    let window = NSWindow(contentRect: .init(x: -30_000, y: -30_000, width: 400, height: 400), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.isExcludedFromWindowsMenu = true
    window.collectionBehavior = [.transient, .ignoresCycle]
    window.setAccessibilityElement(false)
    window.contentView = view
    window.orderBack(nil)
    defer { window.close() }
    await WebTask.store.httpCookieStore.setCookie(HTTPCookie(properties: [.name: "annotate", .value: connection.key, .domain: "localhost", .path: "/"])!)
    try await withCheckedThrowingContinuation {
      opened = $0
      view.load(URLRequest(url: URL(string: "?app", relativeTo: connection.home)!))
    }
    // The page's code waits for its engine, which can end after the page has loaded.
    let work = "for (let n = 0; n < 200 && !globalThis.makePrints; n++) await new Promise((done) => setTimeout(done, 50)); await makePrints(job, task)"
    _ = try await view.callAsyncJavaScript(work, arguments: ["job": job, "task": task], in: nil, contentWorld: .page)
  }
  private func done(_ error: (any Error)?) {
    if let error { opened?.resume(throwing: error) } else { opened?.resume() }
    opened = nil
  }
  func webView(_: WKWebView, didFinish _: WKNavigation!) { done(nil) }
  func webView(_: WKWebView, didFail _: WKNavigation!, withError error: any Error) { done(error) }
  func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError error: any Error) { done(error) }
  func webViewWebContentProcessDidTerminate(_: WKWebView) { done(CancellationError()) }
}
