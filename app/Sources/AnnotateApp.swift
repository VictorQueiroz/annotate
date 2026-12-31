import SwiftUI

final class Delegate: NSObject, NSApplicationDelegate {
  func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }
  func applicationWillTerminate(_: Notification) { Model.shared.close() }
  func application(_: NSApplication, open urls: [URL]) { if let url = urls.first(where: \.hasDirectoryPath) { Model.shared.open(url) } }
}

@main struct AnnotateApp: App {
  @NSApplicationDelegateAdaptor private var delegate: Delegate
  private let model = Model.shared
  @AppStorage("textSize") private var textSize = 15.0
  @FocusedValue(\.sheet) private var sheet

  var body: some Scene {
    Window("Annotate", id: "main") {
      MainView(model: model).onAppear { model.resume() }
    }
    .defaultSize(width: 1280, height: 800)
    .commands {
      CommandGroup(replacing: .newItem) {
        Button("Open Folder…") { model.choose() }.keyboardShortcut("o")
        Button("Open the Sample") { model.openSample() }
        Button("Close Folder") { model.close() }.disabled(model.folder == nil)
      }
      CommandGroup(before: .undoRedo) {
        Button("Take Back Last Annotation") { model.takeBack() }.keyboardShortcut("z", modifiers: [.command, .option]).disabled(model.trail.isEmpty)
      }
      CommandGroup(after: .pasteboard) {
        Button("Copy as Command") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(model.command ?? "", forType: .string)
        }.keyboardShortcut("c", modifiers: [.command, .option]).disabled(model.command == nil)
      }
      CommandGroup(before: .toolbar) {
        Button("Larger Text") { textSize = min(30, textSize + 1) }.keyboardShortcut("+")
        Button("Smaller Text") { textSize = max(11, textSize - 1) }.keyboardShortcut("-")
        Divider()
      }
      CommandMenu("Task") {
        Button("Previous") { model.step(-1) }.keyboardShortcut(.upArrow, modifiers: [.command]).disabled(model.detail?.before == nil)
        Button("Next") { model.step(1) }.keyboardShortcut(.downArrow, modifiers: [.command]).disabled(model.detail?.after == nil)
        Button("Next Without an Annotation") { model.goToNextOpen() }.keyboardShortcut("t").disabled(model.detail?.next.isEmpty ?? true)
        Button("Go to Task…") { sheet?.wrappedValue = .jump }.keyboardShortcut("l").disabled(model.total == 0)
        Divider()
        Button("Label with a Model…") { sheet?.wrappedValue = .label }.disabled(model.job == nil)
        Button("Check a Model…") { sheet?.wrappedValue = .audit }.disabled(model.job?.runs.isEmpty ?? true)
        Divider()
        Button("Look for Changes") { Task { await model.refresh() } }.keyboardShortcut("r").disabled(model.phase != .ready)
      }
      CommandGroup(replacing: .help) { PrivacyButton() }
    }
    Window("Privacy", id: "privacy") { Privacy() }.windowResizability(.contentSize).restorationBehavior(.disabled)
    SwiftUI.Settings { SettingsView(model: model) }
  }
}

private struct PrivacyButton: View {
  @Environment(\.openWindow) private var open
  var body: some View { Button("Privacy Policy") { open(id: "privacy") } }
}
/// PRIVACY.md, which comes with the app, so it can be read without a connection.
private struct Privacy: View {
  private let lines = (Bundle.main.url(forResource: "PRIVACY", withExtension: "md").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "").split(separator: "\n").map(String.init)
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        ForEach(lines, id: \.self) { line in
          if line.hasPrefix("# ") { Text(line.dropFirst(2)).font(.title.bold()) }
          else { Text((try? AttributedString(markdown: line.hasPrefix("- ") ? "• " + line.dropFirst(2) : line)) ?? AttributedString(line)) }
        }
      }.textSelection(.enabled).padding(24).frame(maxWidth: .infinity, alignment: .leading)
    }.frame(width: 560, height: 520)
  }
}

private struct SettingsView: View {
  let model: Model
  @AppStorage("annotator") private var annotator = "a1"
  @AppStorage("onDemand") private var onDemand = true
  @AppStorage("remote") private var remote = ""
  @AppStorage("lfs") private var lfs = ""
  @State private var secrets: [Secret: String] = [:]
  @State private var before: Settings?

  var body: some View {
    Form {
      Section {
        TextField("Your name in annotations", text: $annotator)
      } footer: { Text("Several people can annotate the same job. Their annotations stay apart.") }
      Section("Storage") {
        TextField("Address", text: $remote, prompt: Text("s3://bucket/folder?region=eu-central-1"))
        secret("Access key", .s3Id)
        secret("Secret key", .s3Key)
        Toggle("Download tasks only when I open them", isOn: $onDemand)
      }
      Section {
        TextField("Address", text: $lfs, prompt: Text("Found by itself in a Git repository"))
        secret("Access token", .lfs)
      } header: { Text("Git LFS") } footer: { Text("Keys and tokens are kept in your Keychain.") }
      HStack { PrivacyButton(); Spacer(); Button("Use These Settings") { apply() } }
    }
    .formStyle(.grouped).frame(width: 520, height: 640)
    .onAppear { for s in Secret.allCases { secrets[s] = s.value } }
  }
  private func secret(_ label: String, _ s: Secret) -> some View {
    SecureField(label, text: Binding { secrets[s] ?? "" } set: { secrets[s] = $0 })
  }
  private func apply() {
    for (s, value) in secrets where s.value != value { s.value = value }
    model.start()
  }
}
