import Foundation
import WebKit

/// One serialized stream per web view. No filenames, URLs or shader code cross this bridge.
private actor Frames {
  private var process: Process?
  private let input = Pipe(), output = Pipe()

  deinit {
    try? input.fileHandleForWriting.close()
  }

  func render(_ encoded: String) throws -> String {
    guard let data = Data(base64Encoded: encoded), data.count >= 32,
      data.count <= 128_000_000 else { throw CocoaError(.fileReadCorruptFile) }
    if process == nil {
      let child = Process()
      child.executableURL = Bundle.main.url(forAuxiliaryExecutable: "annotate-gpu")
      guard child.executableURL != nil else { throw CocoaError(.fileNoSuchFile) }
      child.standardInput = input
      child.standardOutput = output
      try child.run()
      process = child
    }
    let side = Int(data.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian })
    guard (1...4096).contains(side) else { throw CocoaError(.fileReadCorruptFile) }
    let version = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 28, as: UInt32.self).littleEndian }
    let height = version == 2 ? Int(data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 20, as: UInt32.self).littleEndian }) : side
    guard (1...4096).contains(height) else { throw CocoaError(.fileReadCorruptFile) }
    var count = UInt32(data.count).littleEndian
    let destination = input.fileHandleForWriting
    try destination.write(contentsOf: withUnsafeBytes(of: &count) { Data($0) })
    try destination.write(contentsOf: data)
    let size = side * height * 4
    var frame = Data()
    while frame.count < size {
      guard let part = try output.fileHandleForReading.read(upToCount: size - frame.count), !part.isEmpty else {
        throw CocoaError(.fileReadUnknown)
      }
      frame.append(part)
    }
    return frame.base64EncodedString()
  }
}

@MainActor final class SceneDevice: NSObject, WKScriptMessageHandlerWithReply {
  private let frames = Frames()
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
    guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "localhost",
      let text = message.body as? String, text.utf8.count <= 171_000_000 else {
      replyHandler(nil, "Invalid frame")
      return
    }
    Task {
      do { replyHandler(try await frames.render(text), nil) }
      catch { replyHandler(nil, "Vulkan unavailable") }
    }
  }
}
