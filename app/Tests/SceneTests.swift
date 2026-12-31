import AppKit
import SwiftUI
import Testing
import WebKit
@testable import Annotate

@MainActor @Test(.timeLimit(.minutes(1)), arguments: [false, true]) func offscreenScene(textured: Bool) async throws {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  let job = folder.appending(path: "models")
  try FileManager.default.createDirectory(at: job, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let file = textured ? "panel.gltf" : "box.json"
  let body = #"{"id":"models","title":"Review","fields":[{"key":"part","ask":"Mark","type":"sections"}],"tasks":[{"id":"box","media":[{"type":"scene","file":"\#(file)"}]}]}"#
  let box = ##"{"schema":"asset-assembly/0.3","units":"meters","materials":{"paint":{"color":"#4288cc"}},"parts":{"panel":{"material":"paint","shape":{"type":"box","size":{"width":1,"height":1,"depth":1}},"placement":{"type":"absolute","selfAnchor":"center","position":{"x":0,"y":0,"z":0}}}}}"##
  // Half-transparent blue texel over the linear studio background.
  let panel = """
    {"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
     "buffers":[{"uri":"data:application/octet-stream;base64,AACAvwAAgL8AAAAAAACAPwAAgL8AAAAAAAAAAAAAgD8AAAAA","byteLength":36}],
     "bufferViews":[{"buffer":0,"byteLength":36}],
     "accessors":[{"bufferView":0,"componentType":5126,"type":"VEC3","count":3,"min":[-1,-1,0],"max":[1,1,0]}],
     "images":[{"uri":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPjfAAACgwGAQ7v4AwAAAABJRU5ErkJggg=="}],"textures":[{"source":0}],
     "materials":[{"alphaMode":"BLEND","extensions":{"KHR_materials_unlit":{}},
     "pbrMetallicRoughness":{"baseColorTexture":{"index":0}}}],
     "meshes":[{"primitives":[{"attributes":{"POSITION":0},"material":0}]}]}
    """
  try body.write(to: job.appending(path: "job.json"), atomically: true, encoding: .utf8)
  try (textured ? panel : box).write(to: job.appending(path: file), atomically: true, encoding: .utf8)
  let backend = try await Backend(folder: folder, settings: .init())
  defer { backend.stop() }
  let window = NSWindow(contentRect: NSRect(x: 20, y: 20, width: 640, height: 800), styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = NSHostingView(rootView: WebTask(model: Model(), connection: backend.connection, route: ["models", "box"]))
  window.orderFront(nil)
  defer { window.close() }
  func find(_ v: NSView) -> WKWebView? { v as? WKWebView ?? v.subviews.lazy.compactMap(find).first }
  var last = ""
  var resized = false
  for _ in 0..<200 {
    try await Task.sleep(for: .milliseconds(80))
    guard let web = find(window.contentView!), !web.isLoading else { continue }
    let probe = """
      const c = document.querySelector('canvas');
      if (!c) return document.body.innerText;
      if (\(resized) && c.width!==Math.round(271*devicePixelRatio)) return "waiting for resize";
      const [r,g,b,a] = c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data;
      return c.dataset.renderer === 'vulkan' && c.width===Math.round(c.getBoundingClientRect().width*devicePixelRatio)
        && (\(textured) ? Math.abs(b-189)<3 && r<20 : b>65) && a === 255 ? 'ok' : [c.dataset.renderer,r,g,b,a].join(':');
      """
    last = (try? await web.callAsyncJavaScript(probe, contentWorld: .page)) as? String ?? ""
    if last == "ok" {
      if resized { return }
      _ = try await web.callAsyncJavaScript("document.querySelector('canvas').style.width='271px'", contentWorld: .page)
      resized = true
    }
  }
  Issue.record("No MoltenVK frame: \(last)")
}
