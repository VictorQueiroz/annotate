// Starts the backend that comes with the app. It is the same program that `npx annotate serve` runs.
import Foundation
import Security

struct Settings: Equatable {
  var annotator = "a1"
  var phone = false
  var onDemand = true
  var remote = ""
  var lfs = ""

  static func load() -> Settings {
    let d = UserDefaults.standard
    return .init(
      annotator: d.string(forKey: "annotator") ?? "a1", phone: d.bool(forKey: "phone"),
      onDemand: d.object(forKey: "onDemand") as? Bool ?? true,
      remote: d.string(forKey: "remote") ?? "", lfs: d.string(forKey: "lfs") ?? "")
  }
}

/// Keys and tokens are in the Keychain, never in the settings.
enum Secret: String, CaseIterable {
  case s3Id = "AWS_ACCESS_KEY_ID", s3Key = "AWS_SECRET_ACCESS_KEY", lfs = "ANNOTATE_LFS_TOKEN"
  /// Tests use another one, to leave your own keys alone.
  nonisolated(unsafe) static var service = "annotate"
  private var query: [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecAttrService: Self.service, kSecAttrAccount: rawValue, kSecUseDataProtectionKeychain: false]
  }
  var value: String {
    get {
      var found: CFTypeRef?
      SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found)
      return (found as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
    nonmutating set {
      SecItemDelete(query as CFDictionary)
      if !newValue.isEmpty { SecItemAdd(query.merging([kSecValueData: Data(newValue.utf8)]) { $1 } as CFDictionary, nil) }
    }
  }
}

final class Backend: @unchecked Sendable {
  private let process = Process()
  private let input = Pipe()
  let connection: Connection
  var running: Bool { process.isRunning }

  /// The last lines it wrote about its work, to explain a failure.
  final class Log: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []
    func add(_ text: String) { lock.withLock { lines = (lines + text.split(separator: "\n").map(String.init)).suffix(50) } }
    var text: String { lock.withLock { lines.joined(separator: "\n") } }
  }
  let log = Log()

  static let home = URL.applicationSupportDirectory.appending(path: "annotate")

  init(folder: URL, settings s: Settings) async throws {
    let bundle = Bundle.main, bin = bundle.executableURL!.deletingLastPathComponent()
    let files = FileManager.default
    try files.createDirectory(at: Self.home, withIntermediateDirectories: true)
    process.executableURL = bin.appending(path: "node")
    var arguments = [bundle.resourceURL!.appending(path: "backend/dist/cli.js").path, "serve", "--port", "0", "--json", "--annotator", s.annotator]
    // The folder can be a project with annotate in it, or the folder that holds the jobs.
    process.currentDirectoryURL = folder
    if !files.fileExists(atPath: folder.appending(path: "annotate.json").path) {
      let inside = folder.appending(path: "annotations")
      arguments += ["--folder", (files.fileExists(atPath: inside.path) ? inside : folder).path]
    }
    if !s.phone { arguments.append("--local") }
    if s.onDemand { arguments.append("--on-demand") }
    if !s.remote.isEmpty { arguments += ["--remote", s.remote] }
    if !s.lfs.isEmpty { arguments += ["--lfs", s.lfs] }
    process.arguments = arguments
    var environment = ["ANNOTATE_APP": "1", "ANNOTATE_HOME": Self.home.path, "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(), "ANNOTATE_MODEL": bin.appending(path: "annotate-model").path]
    for secret in Secret.allCases where !secret.value.isEmpty { environment[secret.rawValue] = secret.value }
    #if DEBUG // made-up keys for trying out a storage
      for secret in Secret.allCases { if let test = ProcessInfo.processInfo.environment["TEST_\(secret.rawValue)"] { environment[secret.rawValue] = test } }
    #endif
    process.environment = environment
    let output = Pipe(), errors = Pipe()
    process.standardInput = input // it ends when this closes, so it never outlives the app
    process.standardOutput = output
    process.standardError = errors
    errors.fileHandleForReading.readabilityHandler = { [log] h in
      let data = h.availableData
      if data.isEmpty { h.readabilityHandler = nil } else { log.add(String(decoding: data, as: UTF8.self)) }
    }
    try process.run()
    var first: String?
    do { for try await line in output.fileHandleForReading.bytes.lines { first = line; break } } catch {
      process.terminate() // the folder was closed again while it started
      throw error
    }
    guard let first, let made = try? JSONDecoder().decode(Connection.self, from: Data(first.utf8)) else {
      try? await Task.sleep(for: .milliseconds(100))
      let said = try? JSONDecoder().decode([String: String].self, from: Data(log.text.utf8))
      throw Failure(message: said?["error"] ?? (log.text.isEmpty ? "The backend did not start." : log.text))
    }
    connection = made
  }
  func stop() {
    try? input.fileHandleForWriting.close()
    if process.isRunning { process.terminate() }
  }
  deinit { stop() }
}
