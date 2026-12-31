import CoreImage.CIFilterBuiltins
import SwiftUI

struct MainView: View {
  @Bindable var model: Model
  @State private var sheet: Sheet?
  @State private var search = ""
  @State private var phone = false
  @State private var task = false
  enum Sheet: String, Identifiable { case label, audit, jump; var id: Self { self } }

  var body: some View {
    Group {
      switch model.phase {
      case .welcome: Welcome(model: model)
      case .starting: ProgressView("Opening…").frame(maxWidth: .infinity, maxHeight: .infinity)
      case .failed(let why):
        ContentUnavailableView {
          Label("This folder could not be opened", systemImage: "exclamationmark.triangle")
        } description: { Text(why).textSelection(.enabled) } actions: {
          Button("Try Again") { model.start() }.buttonStyle(.borderedProminent)
          Button("Choose Another Folder…") { model.choose() }
        }
      case .ready: ready
      }
    }
    .frame(minWidth: 900, minHeight: 560)
    .dropDestination(for: URL.self) { urls, _ in
      guard let url = urls.first(where: \.hasDirectoryPath) else { return false }
      model.open(url)
      return true
    }
    .focusedSceneValue(\.sheet, $sheet)
  }

  private var ready: some View {
    NavigationSplitView {
      Sidebar(model: model).navigationSplitViewColumnWidth(min: 200, ideal: 240)
    } content: {
      Group {
        if model.place == .problems { Problems(model: model) }
        else if model.job != nil { list }
        else if model.overview?.syncing == true { ProgressView("Looking through your storage…").frame(maxHeight: .infinity) }
        else { ContentUnavailableView("No jobs yet", systemImage: "tray", description: Text("Write a job.json, or let your AI agent do it. It appears here by itself.")) }
      }.navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 520)
    } detail: {
      Group {
        if model.place == .problems { ContentUnavailableView("Fix these in the files", systemImage: "wrench.and.screwdriver", description: Text("The list gets shorter by itself.")) }
        else if let a = model.audit, a.annotated == a.tasks, model.pending.isEmpty, !task { ReportView(model: model) }
        else { DetailView(model: model) }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .safeAreaInset(edge: .top, spacing: 0) { if let e = model.error { banner(e) } }
      .toolbar { tools }
    }
    .navigationTitle(model.job?.title ?? model.folder?.lastPathComponent ?? "Annotate")
    .navigationSubtitle(model.detail.map { "\(($0.at + 1).formatted()) of \($0.total.formatted())" } ?? "")
    .onChange(of: model.place) { task = false; search = "" }
    .onChange(of: model.detail?.id) { _, new in if new != nil, model.audit.map({ $0.annotated == $0.tasks }) ?? false { task = true } }
    .sheet(item: $sheet) { s in
      switch s {
      case .label: LabelSheet(model: model)
      case .audit: AuditSheet(model: model)
      case .jump: JumpSheet(model: model)
      }
    }
  }
  private var list: some View {
    TaskList(model: model)
      .overlay { if model.listed, model.total == 0 { Text(model.scope?.show == .open && search.isEmpty ? "Everything is annotated." : "Nothing found.").foregroundStyle(.secondary) } }
      .searchable(text: $search, placement: .toolbar, prompt: "Search tasks")
      .task(id: search) {
        try? await Task.sleep(for: .milliseconds(250))
        if !Task.isCancelled { model.search(search) }
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        Picker("Show", selection: Binding { model.scope?.show ?? .all } set: { model.show($0) }) {
          Text("All").tag(Scope.Show.all); Text("Open").tag(Scope.Show.open); Text("Annotated").tag(Scope.Show.annotated)
          if model.job?.disabled ?? 0 > 0 || model.scope?.show == .disabled { Text("Disabled").tag(Scope.Show.disabled) }
        }.pickerStyle(.segmented).labelsHidden().padding(.horizontal, 12).padding(.vertical, 8)
      }
      .safeAreaInset(edge: .bottom, spacing: 0) { StatusBar(model: model) }
  }
  @ToolbarContentBuilder private var tools: some ToolbarContent {
    ToolbarItemGroup {
      Button("Previous", systemImage: "chevron.up") { model.step(-1) }.disabled(model.detail?.before == nil)
      Button("Next", systemImage: "chevron.down") { model.step(1) }.disabled(model.detail?.after == nil)
    }
    ToolbarSpacer(.fixed)
    ToolbarItemGroup {
      if let a = model.audit, a.annotated == a.tasks { Button("Report", systemImage: "chart.bar.xaxis") { task = false }.disabled(!task) }
      Button("Label with a Model…", systemImage: "wand.and.stars") { sheet = .label }.disabled(model.job == nil || model.labelling?.running == true)
      Button("Check a Model…", systemImage: "checklist") { sheet = .audit }.disabled(model.job?.runs.isEmpty ?? true)
      Button("Open on Phone", systemImage: "iphone") { phone = true }.popover(isPresented: $phone) { Phone(model: model) }
    }
  }
  private func banner(_ text: String) -> some View {
    HStack {
      Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      Text(text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
      Button("Close", systemImage: "xmark") { model.error = nil }.labelStyle(.iconOnly).buttonStyle(.plain)
    }.padding(12).background(.regularMaterial)
  }
}

private struct Sidebar: View {
  @Bindable var model: Model
  @AppStorage("showFinished") private var finished = true
  var body: some View {
    let jobs = model.overview?.jobs ?? [], open = jobs.filter { $0.annotated < $0.tasks }, done = jobs.filter { $0.annotated >= $0.tasks }
    List(selection: $model.place) {
      Section("Jobs") { ForEach(open, content: row) }
      if !done.isEmpty { Section("Finished", isExpanded: $finished) { ForEach(done, content: row) } }
      if let n = model.overview?.problems.count, n > 0 {
        Section { Label("Mistakes in Files", systemImage: "exclamationmark.triangle").badge(n).tag(Place.problems) }
      }
    }
    .safeAreaInset(edge: .bottom) { if let l = model.labelling, l.running { working(l) } }
  }
  @ViewBuilder private func row(_ j: JobInfo) -> some View {
    Label(j.title, systemImage: j.annotated >= j.tasks ? "checkmark.circle" : "list.bullet.rectangle").badge(j.tasks - j.annotated).tag(Place.job(j.id)).help(j.intro ?? j.title)
    ForEach(j.categories.filter { $0.tasks > 0 }, id: \.path) { c in
      Label(c.title, systemImage: c.annotated >= c.tasks ? "checkmark" : "folder").badge(c.tasks - c.annotated).tag(Place.category(j.id, c.path))
        .padding(.leading, 14 * CGFloat(c.path.split(separator: "/").count)).help(c.intro ?? c.title)
    }
    ForEach(j.audits) { a in
      Label("Check, \(a.day)", systemImage: a.annotated < a.tasks ? "checklist" : "chart.bar.xaxis").badge(a.tasks - a.annotated).tag(Place.audit(j.id, a.id)).padding(.leading, 14).help("\(a.model), question \(a.question)")
    }
  }
  private func working(_ l: Labelling) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack { Text("Labelling").font(.callout.bold()); Spacer(); Button("Stop") { model.stopLabelling() }.controlSize(.small) }
      ProgressView(value: Double(l.done), total: Double(max(1, l.total)))
      Text("\(l.done.formatted()) of \(l.total.formatted()), on this Mac").font(.caption).foregroundStyle(.secondary).monospacedDigit()
    }.padding(12).background(.regularMaterial, in: .rect(cornerRadius: 12)).padding(8)
  }
}

private struct StatusBar: View {
  let model: Model
  var body: some View {
    let annotated = model.audit?.annotated ?? model.job?.annotated ?? 0, tasks = model.audit?.tasks ?? model.job?.tasks ?? 0
    HStack {
      Text("\(annotated.formatted()) of \(tasks.formatted()) annotated").monospacedDigit()
      Spacer()
      if !model.pending.isEmpty { Label("\(model.pending.count) waiting", systemImage: "arrow.up.circle") }
      else if let n = model.overview?.unread, n > 0 { ProgressView().controlSize(.mini); Text("Reading \(n.formatted())").monospacedDigit() }
      else if model.overview?.syncing == true { ProgressView().controlSize(.mini); Text("Comparing with the storage") }
      else if model.trail.count > 0 { Label("Saved", systemImage: "checkmark") }
    }.font(.caption).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.vertical, 6).background(.bar)
  }
}

private struct Problems: View {
  let model: Model
  var body: some View {
    List(model.overview?.problems ?? [], id: \.self) { p in
      VStack(alignment: .leading, spacing: 3) {
        Text(p.file).font(.callout.bold())
        ForEach(p.all, id: \.self) { Text($0).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
        if let folder = model.connection?.folder {
          Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: folder).appending(path: p.file)]) }.buttonStyle(.link)
        }
      }.padding(.vertical, 3)
    }
  }
}

struct Wordmark: View {
  var size = 34.0
  var body: some View {
    HStack(spacing: 0) { Text("an"); Text("nota").background(Color("Marker"), in: .rect(cornerRadius: 3)); Text("te") }
      .font(.system(size: size, weight: .semibold)).tracking(-size / 40).accessibilityElement().accessibilityLabel("annotate")
  }
}
private struct Welcome: View {
  let model: Model
  var body: some View {
    VStack(spacing: 26) {
      Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 112, height: 112).accessibilityHidden(true)
      VStack(spacing: 8) {
        Wordmark()
        Text("Judge your data by hand, or let a model on this Mac do it and measure how wrong it is.").foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 380)
      }
      VStack(spacing: 10) {
        Button("Open a Folder…") { model.choose() }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
        Button("Try the Sample") { model.openSample() }
      }.controlSize(.large)
      Text("Everything stays in your folder. Nothing is sent anywhere unless you connect a storage.").font(.footnote).foregroundStyle(.secondary)
    }.padding(40).frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

private struct Phone: View {
  let model: Model
  @AppStorage("phone") private var on = false
  var body: some View {
    VStack(spacing: 14) {
      Toggle("Let my phone open the jobs", isOn: $on).toggleStyle(.switch).onChange(of: on) { model.start() }
      if on, let url = model.connection?.url, let code = code(url) {
        Image(nsImage: code).interpolation(.none).resizable().frame(width: 200, height: 200).padding(10).background(.white, in: .rect(cornerRadius: 10)).accessibilityLabel("Code with the private link")
        ShareLink(item: url) { Label("Share the Link", systemImage: "square.and.arrow.up") }
        Text("Scan it with a phone in the same network. The link is private: anyone who has it can annotate.").font(.footnote).foregroundStyle(.secondary)
      } else { Text("Off. Only this Mac can reach the jobs.").font(.footnote).foregroundStyle(.secondary) }
    }.padding(18).frame(width: 270)
  }
  private func code(_ text: String) -> NSImage? {
    let f = CIFilter.qrCodeGenerator()
    f.message = Data(text.utf8)
    guard let out = f.outputImage, let image = CIContext().createCGImage(out, from: out.extent) else { return nil }
    return NSImage(cgImage: image, size: .zero)
  }
}

private struct LabelSheet: View {
  let model: Model
  @Environment(\.dismiss) private var dismiss
  @AppStorage("labelModel") private var address = ""
  @AppStorage("ownModel") private var own = false
  @State private var some = true
  @State private var limit = 100
  var body: some View {
    Form {
      Section {
        Picker("Model", selection: $own) { Text("Apple's model on this Mac").tag(false); Text("A server on this Mac").tag(true) }
        if own { TextField("Address", text: $address, prompt: Text("http://127.0.0.1:8080")) }
        Toggle("Only a part", isOn: $some)
        if some { TextField("Tasks", value: $limit, format: .number) }
      } header: { Text("Label “\(model.job?.title ?? "")” with a model").font(.headline) } footer: {
        Text("The model runs on this Mac and nothing leaves it. It makes mistakes, so its labels are kept apart from annotations. Check a sample afterwards to see how far they can be trusted.").foregroundStyle(.secondary)
      }
    }.formStyle(.grouped).frame(width: 460)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Start") {
            if let job = model.job?.id { model.label(job, .init(model: own ? address : "apple", limit: some ? limit : nil, download: true)) }
            dismiss()
          }.disabled(own && address.isEmpty || some && limit < 1)
        }
      }
  }
}
private struct AuditSheet: View {
  let model: Model
  @Environment(\.dismiss) private var dismiss
  @State private var budget = 100
  @State private var question = ""
  var body: some View {
    let choices = model.job?.fields.filter { $0.type == .choice } ?? []
    Form {
      Section {
        Picker("Question", selection: $question) { ForEach(choices, id: \.key) { Text($0.ask).tag($0.key) } }
        Stepper("About \(budget) tasks", value: $budget, in: 20...2000, step: 20)
      } header: { Text("Check the model yourself").font(.headline) } footer: {
        Text("You annotate a sample without seeing what the model said. The report then shows how often it is right, and corrects its numbers with a margin. More tasks make the margin narrower.").foregroundStyle(.secondary)
      }
    }.formStyle(.grouped).frame(width: 460).onAppear { question = choices.first?.key ?? "" }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Pick Tasks") { if let job = model.job?.id { model.makeAudit(job, .init(budget: budget, question: question)) }; dismiss() }.disabled(question.isEmpty)
        }
      }
  }
}
private struct JumpSheet: View {
  let model: Model
  @Environment(\.dismiss) private var dismiss
  @State private var number: Int?
  var body: some View {
    Form { TextField("Go to task", value: $number, format: .number, prompt: Text("1 to \((model.detail?.total ?? model.total).formatted())")).onSubmit(go) }
      .formStyle(.grouped).frame(width: 320)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) { Button("Go", action: go).disabled(number == nil) }
      }
  }
  private func go() { if let number { model.jump(to: number) }; dismiss() }
}

extension FocusedValues { @Entry var sheet: Binding<MainView.Sheet?>? }
