import AVKit
import CryptoKit
import SwiftUI
import WebKit

struct DetailView: View {
  let model: Model
  var body: some View {
    if let d = model.detail, let job = model.job, let c = model.connection, d.material != nil, WebTask.draws(job, d.task, reopened: d.reopened != nil) {
      WebTask(model: model, connection: c, route: [job.id, d.id] + (model.scope?.audit.map { [$0] } ?? []))
    } else if let d = model.detail, let job = model.job {
      TaskView(model: model, job: job, detail: d).id("\(d.job) \(d.id) \(d.material ?? "")")
    } else if model.opening != nil {
      ProgressView("Loading…")
    } else {
      ContentUnavailableView("No task open", systemImage: "checkmark.rectangle.stack", description: Text("Choose one in the list."))
    }
  }
}

/// Shows any task of any job. A click that completes the annotation saves it and moves on, as on the phone.
private struct TaskView: View {
  let model: Model, job: JobInfo, detail: Detail
  @State private var values: [String: Value] = [:]
  @State private var written: [String: String] = [:]
  @State private var plays = 0.0
  @State private var hint: String?
  @State private var since = Date.now
  @FocusState private var writing: String?
  @AppStorage("textSize") private var textSize = 15.0

  private var task: JobTask? { detail.task }
  /// Without a written question, one click is a whole annotation.
  private var tap: Bool { job.fields.contains { $0.type == .choice } && !job.fields.contains { $0.type == .text } }

  var body: some View {
    ScrollViewReader { scroll in
      page.onChange(of: writing) { if let writing { withAnimation { scroll.scrollTo("write \(writing)", anchor: .center) } } }
    }
  }
  private var page: some View {
    ScrollView {
      if let task, detail.material != nil {
        content(task).frame(maxWidth: 680, alignment: .leading).padding(28).frame(maxWidth: .infinity)
      } else if let problem = detail.problem {
        ContentUnavailableView("This task has a mistake", systemImage: "exclamationmark.triangle", description: Text(problem)).padding(.top, 80)
      } else {
        ContentUnavailableView {
          Label("Not downloaded", systemImage: "icloud.and.arrow.down")
        } description: { Text("Its files are \(detail.state == .lfs ? "in Git LFS" : "in your storage").") } actions: {
          Button("Download") { model.download([detail.id]) }.disabled(model.downloading.contains(detail.id))
        }.padding(.top, 80)
      }
    }
    .onAppear {
      if detail.annotation?.printed == false, detail.task?.media?.isEmpty == false, let c = model.connection { Prints.make(c, detail.job, detail.id) }
      let old = model.pending.last { $0.job == detail.job && $0.task == detail.id && $0.material == detail.material }?.annotation
      values = old?.values ?? detail.annotation?.values ?? [:]
      written = old?.written ?? detail.annotation?.written ?? [:]
      plays = old?.plays ?? detail.annotation?.plays ?? 0
    }
  }

  @ViewBuilder private func content(_ task: JobTask) -> some View {
    VStack(alignment: .leading, spacing: 20) {
      if let c = job.categories.first(where: { $0.path == task.category }) {
        Text(place(c)).font(.subheadline.weight(.medium)).foregroundStyle(Color.accentColor).help(c.intro ?? "")
      }
      if let title = task.title { Text(title).font(.title2.bold()) }
      if let r = detail.reopened {
        VStack(alignment: .leading, spacing: 4) {
          Text("This has changed since you annotated it on \(day(of: r.at)).").bold()
          ForEach(r.changes, id: \.self) { Text("\($0).") }
        }.padding(10).overlay { RoundedRectangle(cornerRadius: 8).stroke(Color.accentColor) }
      }
      if let why = detail.disabled {
        VStack(alignment: .leading, spacing: 4) {
          Text("This task is disabled, so there is nothing to do here.").bold()
          Text(why)
          if detail.annotation != nil { Text("What you said is kept. It counts again when the task is enabled.") }
        }.padding(10).overlay { RoundedRectangle(cornerRadius: 8).stroke(.separator) }
      } else if let first = detail.waiting.first {
        HStack {
          Text("Another task comes first. What you say there may matter here.")
          Spacer()
          Button("Open It") { model.open(first) }
        }.padding(10).overlay { RoundedRectangle(cornerRadius: 8).stroke(Color.accentColor) }
      }
      if let v = task.video, v.clip.count == 2 { Clip(video: v) { plays += 1; hint = nil }.aspectRatio(16 / 9, contentMode: .fit).clipShape(.rect(cornerRadius: 10)) }
      ForEach(Array((task.media ?? []).enumerated()), id: \.offset) { n, m in
        if let c = model.connection { MediaView(connection: c, path: "\(Connection.path("jobs", job.id, "tasks", detail.id))/media/\(n)", material: detail.material ?? "", sum: n < detail.files.count ? detail.files[n] : "", media: m) }
      }
      if let words = task.text {
        Text(marked(words)).font(.system(size: textSize)).lineSpacing(textSize / 3).textSelection(.enabled)
      }
      if let note = task.note { Text(note).padding(10).background(.quaternary, in: .rect(cornerRadius: 8)) }
      ForEach(job.fields, id: \.key) { field(for: $0, task) }
      if !tap { done(task) }
      if !detail.relations.isEmpty {
        Divider()
        ForEach(detail.relations, id: \.self) { r in
          Button { model.open(r.task) } label: {
            HStack { Text(r.words).foregroundStyle(.secondary); Text(r.title ?? r.task).lineLimit(1); if r.annotated { Image(systemName: "checkmark").accessibilityLabel("Annotated") } }.contentShape(.rect)
          }.buttonStyle(.plain)
        }
      }
      if let hint, missing(task) != nil { Text("\(hint).").foregroundStyle(.red).accessibilityAddTraits(.isStaticText) }
    }
  }
  private func place(_ c: CategoryInfo) -> String {
    job.categories.filter { c.path == $0.path || c.path.hasPrefix("\($0.path)/") }.map(\.title).joined(separator: " › ")
  }
  private func marked(_ words: [JobTask.Words]) -> AttributedString {
    var out = AttributedString(), who: String?
    let several = Set(words.map(\.who)).count > 1, some = words.contains { $0.marked == true }
    for w in words {
      if several, let name = w.who, name != who {
        var s = AttributedString("\(out.characters.isEmpty ? "" : "\n")\(name): ")
        s.inlinePresentationIntent = .stronglyEmphasized
        out += s
      }
      who = w.who
      var s = AttributedString(w.words)
      if w.marked == true { s.backgroundColor = Color("Marker") } else if some { s.foregroundColor = .secondary }
      out += s + " "
    }
    return out
  }

  @ViewBuilder private func field(for f: Field, _ task: JobTask) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(f.ask + (f.optional == true ? " (optional)" : "")).font(.headline)
      switch f.type {
      case .files, .sections: EmptyView() // the page draws tasks with these
      case .text: editor(f.key, f.ask, text($values, f.key))
      case .flags:
        Flow(spacing: 8) {
          ForEach(task.options(of: f), id: \.value) { o in
            let on = values[f.key]?.all.contains(o.value) ?? false
            Button { flag(f, o, task) } label: { Label(o.label, systemImage: on ? "checkmark" : "plus") }
              .buttonStyle(.bordered).tint(on ? .accentColor : nil).accessibilityAddTraits(on ? .isSelected : [])
          }
        }
      case .choice:
        let options = task.options(of: f), first = f.key == job.fields.first { $0.type == .choice }?.key
        ForEach(Array(options.enumerated()), id: \.element.value) { n, o in
          let on = values[f.key] == .one(o.value)
          Button { pick(f, o, task) } label: {
            HStack(alignment: .firstTextBaseline) {
              if first, n < 9 { Text("\(n + 1)").monospacedDigit().foregroundStyle(on ? AnyShapeStyle(.white.opacity(0.8)) : AnyShapeStyle(.tertiary)) }
              Text(o.label).multilineTextAlignment(.leading)
              Spacer()
              if let badge = o.badge { Text(badge).font(.caption).padding(.horizontal, 7).padding(.vertical, 2).background(.quaternary, in: .capsule) }
            }
            .padding(.horizontal, 14).padding(.vertical, 11).contentShape(.rect)
            .foregroundStyle(on ? .white : .primary)
            .background(on ? AnyShapeStyle(Color("Pen")) : AnyShapeStyle(.quaternary.opacity(0.6)), in: .rect(cornerRadius: 10))
          }
          .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
          // While a person writes, digits are text.
          .keyboardShortcut(first && n < 9 && writing == nil ? KeyboardShortcut(KeyEquivalent(Character("\(n + 1)")), modifiers: []) : nil)
        }
        if let own = options.first(where: { $0.write == true && values[f.key] == .one($0.value) }) {
          editor(f.key, own.label, Binding { written[f.key] ?? "" } set: { written[f.key] = $0 })
          if tap { done(task) }
        }
      }
    }
  }
  private func text(_ v: Binding<[String: Value]>, _ key: String) -> Binding<String> {
    Binding { v.wrappedValue[key]?.all.first ?? "" } set: { v.wrappedValue[key] = .one(String($0.prefix(10_000))) }
  }
  private func editor(_ key: String, _ label: String, _ text: Binding<String>) -> some View {
    TextField(label, text: text, prompt: Text("Write here"), axis: .vertical).lineLimit(3...12).textFieldStyle(.roundedBorder)
      .font(.system(size: textSize)).focused($writing, equals: key).labelsHidden().id("write \(key)")
  }
  private func done(_ task: JobTask) -> some View {
    let why = missing(task)
    return Button(why ?? "Save and Continue") { save(task, next: true) }
      .buttonStyle(.borderedProminent).controlSize(.large).disabled(why != nil).keyboardShortcut(.return, modifiers: .command)
  }

  private func pick(_ f: Field, _ o: Option, _ task: JobTask) {
    values[f.key] = .one(o.value)
    if o.write == true { writing = f.key; return }
    let left = missing(task)
    hint = tap && left != "Choose an answer" ? left : nil
    if tap, left == nil { save(task, next: true) }
  }
  private func flag(_ f: Field, _ o: Option, _ task: JobTask) {
    var now = values[f.key]?.all ?? []
    if let n = now.firstIndex(of: o.value) { now.remove(at: n) } else { now.append(o.value) }
    values[f.key] = .many(now)
    hint = nil
    if tap, detail.annotation != nil, missing(task) == nil { save(task, next: false) }
  }
  private func save(_ task: JobTask, next: Bool) {
    var a = Annotation(written: written, plays: plays, seconds: Date.now.timeIntervalSince(since))
    for f in job.fields { a.values[f.key] = values[f.key] ?? (f.type == .flags ? .many([]) : .one("")) }
    model.save(a, for: detail, next: next)
  }
  /// What is still missing. The backend checks the same.
  private func missing(_ task: JobTask) -> String? {
    if detail.disabled != nil { return "This task is disabled" }
    if !detail.waiting.isEmpty { return "Another task comes first" }
    func empty(_ s: String?) -> Bool { s?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true }
    let taken = job.fields.flatMap { f in task.options(of: f).filter { values[f.key]?.all.contains($0.value) ?? false } }
    if task.video != nil, plays == 0, !taken.contains(where: { $0.noClip == true }) { return "Play the clip first" }
    for f in job.fields {
      if f.type == .text, f.optional != true, empty(values[f.key]?.all.first) { return "Write your text" }
      guard f.type == .choice else { continue }
      guard let o = task.options(of: f).first(where: { values[f.key] == .one($0.value) }) else { return "Choose an answer" }
      if o.write == true, empty(written[f.key]) { return "Write your text" }
    }
    return nil
  }
}

private struct MediaView: View {
  let connection: Connection, path: String, material: String, sum: String, media: JobTask.Media
  @State private var image: NSImage?
  @State private var failed: String?
  @State private var player: AVPlayer?
  @State private var zoom = 1.0
  var body: some View {
    Group {
      switch media.type {
      case .image:
        if let image {
          let fit = min(1, 624 / image.size.width, 460 / image.size.height)
          let size = CGSize(width: image.size.width * fit, height: image.size.height * fit)
          ScrollView([.horizontal, .vertical]) {
            Image(nsImage: image).resizable().frame(width: size.width * zoom, height: size.height * zoom)
          }
          .scrollDisabled(zoom == 1).scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
          .frame(width: size.width, height: size.height).clipShape(.rect(cornerRadius: 10)).accessibilityLabel(media.alt ?? "Image")
          .gesture(MagnifyGesture().onChanged { zoom = min(6, max(1, $0.magnification)) })
          .onTapGesture(count: 2) { withAnimation { zoom = zoom > 1 ? 1 : 2.5 } }
        } else if let failed { Label(failed, systemImage: "photo.badge.exclamationmark").foregroundStyle(.secondary) } else { ProgressView().frame(height: 200) }
      case .patch, .scene, .resource: EmptyView() // WebTask handles scenes.
      case .audio, .video:
        if let player { VideoPlayer(player: player).frame(height: media.type == .audio ? 54 : 360).clipShape(.rect(cornerRadius: 10)).accessibilityLabel(media.alt ?? "Recording") }
      }
    }
    .task {
      if media.type == .image {
        guard let got = try? await URLSession.shared.data(for: connection.request("GET", path, ["material": material])).0 else { return failed = "The picture did not arrive." }
        // Nobody should judge another picture than the one this task is about.
        guard SHA256.hash(data: got).map({ String(format: "%02x", $0) }).joined() == sum else { return failed = "The picture is not the one this task was made for." }
        image = NSImage(data: got)
        if image == nil { failed = "The picture cannot be shown." }
      } else {
        let cookie = HTTPCookie(properties: [.name: "annotate", .value: connection.key, .domain: "localhost", .path: "/"])!
        player = AVPlayer(playerItem: .init(asset: AVURLAsset(url: connection.request("GET", path, ["material": material]).url!, options: [AVURLAssetHTTPCookiesKey: [cookie]])))
      }
    }
    .onDisappear { player?.pause() }
  }
}

/// A part of a YouTube video. It counts as played when the whole part was heard.
private struct Clip: NSViewRepresentable {
  let video: JobTask.Video
  let played: () -> Void
  final class Listener: NSObject, WKScriptMessageHandler {
    var played: () -> Void = {}
    func userContentController(_: WKUserContentController, didReceive _: WKScriptMessage) { played() }
  }
  func makeCoordinator() -> Listener { .init() }
  func makeNSView(context: Context) -> WKWebView {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = .nonPersistent()
    c.mediaTypesRequiringUserActionForPlayback = []
    c.userContentController.add(context.coordinator, name: "played")
    let view = WKWebView(frame: .zero, configuration: c)
    let id = video.youtube.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
    view.loadHTMLString("""
      <body style="margin:0;background:#000"><div id="p"></div><script src="https://www.youtube.com/iframe_api"></script><script>
      const from=\(video.clip[0]),to=\(video.clip[1]);let begun=false,last=from,then=Date.now();
      function onYouTubeIframeAPIReady(){const p=new YT.Player("p",{host:"https://www.youtube-nocookie.com",width:"100%",height:innerHeight,videoId:"\(id)",
      playerVars:{playsinline:1,rel:0,start:Math.floor(from)},events:{onReady(){setInterval(()=>{
        const s=p.getPlayerState(),now=p.getCurrentTime(),end=()=>{begun=false;webkit.messageHandlers.played.postMessage(1)};
        if(s===0&&begun&&last>=to-1)return end();if(s!==1){then=Date.now();return}
        if(now>=from-1&&now<Math.min(from+1.5,to))begun=true;else if(now-last>2*(Date.now()-then)/1000+1)begun=false;
        last=now;then=Date.now();if(begun&&now>=to){p.pauseVideo();p.seekTo(from,true);end()}},50)}}})}
      </script>
      """, baseURL: URL(string: "http://localhost"))
    return view
  }
  func updateNSView(_: WKWebView, context: Context) { context.coordinator.played = played }
  static func dismantleNSView(_ view: WKWebView, coordinator: Listener) {
    view.configuration.userContentController.removeScriptMessageHandler(forName: "played")
    view.loadHTMLString("", baseURL: nil)
  }
}

/// Puts views in a line and goes on in the next when it is full.
private struct Flow: Layout {
  var spacing: CGFloat
  private func places(_ width: CGFloat, _ views: Subviews) -> (points: [CGPoint], size: CGSize) {
    var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
    for v in views {
      let s = v.sizeThatFits(.unspecified)
      if x > 0, x + s.width > width { x = 0; y += line + spacing; line = 0 }
      points.append(.init(x: x, y: y))
      x += s.width + spacing
      line = max(line, s.height)
      widest = max(widest, x - spacing)
    }
    return (points, .init(width: widest, height: y + line))
  }
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { places(proposal.width ?? .infinity, subviews).size }
  func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (v, p) in zip(subviews, places(b.width, subviews).points) { v.place(at: .init(x: b.minX + p.x, y: b.minY + p.y), proposal: .unspecified) }
  }
}
