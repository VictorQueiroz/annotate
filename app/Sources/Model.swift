import AppKit
import Observation

/// What the middle column shows.
struct Scope: Hashable {
  enum Show: String, CaseIterable { case all, open, annotated, disabled }
  var job: String
  var audit: String?
  /// With its sub-categories.
  var category: String?
  var show = Show.all
  var search = ""
  var query: [String: String] {
    var q = ["show": show.rawValue]
    if let audit { q["audit"] = audit }
    if let category { q["category"] = category }
    if !search.isEmpty { q["search"] = search }
    return q
  }
}
enum Place: Hashable { case job(String), audit(String, String), category(String, String), problems }

@MainActor @Observable final class Model {
  static let shared = Model()
  enum Phase: Equatable { case welcome, starting, ready, failed(String) }
  private(set) var phase = Phase.welcome
  private(set) var folder: URL?
  private(set) var overview: Overview?
  private(set) var labelling: Labelling?
  private(set) var pending: [SaveRequest] = []
  private(set) var downloading: Set<String> = [] { didSet { drawn += 1 } }
  var error: String?
  var place: Place? { didSet { if place != oldValue { moved() } } }

  // The list. Only the parts near the screen are in memory, so its length does not matter.
  private(set) var scope: Scope?
  private(set) var total = 0
  private(set) var listed = false
  /// Goes up when rows have to be drawn again.
  private(set) var drawn = 0
  @ObservationIgnored private var pages: [Int: [Row]] = [:]
  @ObservationIgnored private var asked: [Int: Int] = [:]
  @ObservationIgnored private var generation = 0
  static let pageSize = 200

  private(set) var detail: Detail?
  private(set) var opening: String?
  /// Tasks annotated here, newest last, so a wrong tap can be taken back.
  private(set) var trail: [String] = []
  private(set) var connection: Connection?

  @ObservationIgnored private var backend: Backend?
  @ObservationIgnored private var listening: Task<Void, Never>?
  @ObservationIgnored private var secured: URL?
  @ObservationIgnored private var sending = false
  @ObservationIgnored private var looking = false
  @ObservationIgnored private var lookAgain = false

  var job: JobInfo? { overview?.jobs.first { $0.id == scope?.job } }
  var audit: AuditInfo? { job?.audits.first { $0.id == scope?.audit } }

  // MARK: The folder

  func resume() {
    guard phase == .welcome, let data = UserDefaults.standard.data(forKey: "folder") else { return }
    var stale = false
    if let url = try? URL(resolvingBookmarkData: data, options: .withSecurityScope, bookmarkDataIsStale: &stale) { open(url) }
  }
  func choose() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = true
    panel.message = "Choose a project, or the folder that holds your annotation jobs."
    if panel.runModal() == .OK, let url = panel.url { open(url) }
  }
  /// A copy of the sample, which can be changed.
  func openSample() {
    let to = Backend.home.appending(path: "Sample")
    let files = FileManager.default
    do {
      try files.createDirectory(at: to, withIntermediateDirectories: true)
      // A newer version may bring jobs that an older sample does not have.
      for job in try files.contentsOfDirectory(at: Bundle.main.resourceURL!.appending(path: "fixture"), includingPropertiesForKeys: nil) {
        let mine = to.appending(path: job.lastPathComponent)
        if !files.fileExists(atPath: mine.path) { try files.copyItem(at: job, to: mine) }
      }
      open(to)
    } catch { self.error = error.localizedDescription }
  }
  func open(_ url: URL) {
    if phase == .starting, folder == url { return }
    close()
    if url.startAccessingSecurityScopedResource() { secured = url }
    if let data = try? url.bookmarkData(options: .withSecurityScope) { UserDefaults.standard.set(data, forKey: "folder") }
    NSDocumentController.shared.noteNewRecentDocumentURL(url)
    folder = url
    start()
  }
  func close() {
    stop()
    secured?.stopAccessingSecurityScopedResource()
    (secured, folder, place, phase) = (nil, nil, nil, .welcome)
  }
  private func stop() {
    listening?.cancel()
    backend?.stop()
    (backend, connection, overview, detail, labelling, trail) = (nil, nil, nil, nil, nil, [])
  }
  /// Starts the backend, again when the settings changed.
  func start() {
    guard let folder else { return }
    stop()
    phase = .starting
    listening = Task {
      do {
        let made = try await Backend(folder: folder, settings: .load())
        guard !Task.isCancelled else { return made.stop() }
        (backend, connection) = (made, made.connection)
        pending = Self.kept(folder)
        await look()
        phase = .ready
        if place == nil { place = overview?.jobs.first.map { .job($0.id) } } else { moved() }
        push()
        await listen(made)
      } catch {
        if !Task.isCancelled { phase = .failed(error.localizedDescription) }
      }
    }
  }
  private func listen(_ backend: Backend) async {
    while !Task.isCancelled {
      do {
        let (bytes, _) = try await URLSession.shared.bytes(for: backend.connection.request("GET", "events"))
        for try await line in bytes.lines where line.hasPrefix("data: ") {
          guard let e = try? JSONDecoder().decode(Event.self, from: Data(line.dropFirst(6).utf8)) else { continue }
          if e.type == "labelling" {
            labelling = e.labelling
            if let why = e.labelling?.error { error = why }
          } else if e.type != "alive" { await look() }
        }
      } catch {}
      if Task.isCancelled { return }
      guard backend.running else {
        phase = .failed("The backend stopped.\n\(backend.log.text)")
        return
      }
      try? await Task.sleep(for: .seconds(1))
    }
  }
  /// Something changed. Loads again what is on the screen.
  private func look() async {
    guard let connection else { return }
    if looking { lookAgain = true; return }
    looking = true
    repeat {
      lookAgain = false
      if let now: Overview = try? await connection.ask("GET", "overview") {
        overview = now
        labelling = now.labelling
        if place == nil, phase == .ready, let first = now.jobs.first { place = .job(first.id) }
      }
      reload()
      if let detail, opening == nil, !downloading.contains(detail.id) { await load(detail.id, quiet: true) }
      else if detail == nil, opening == nil, phase == .ready { openFirst() }
    } while lookAgain
    looking = false
  }
  func refresh() async {
    guard let connection else { return }
    let _: Overview? = try? await connection.ask("POST", "refresh", body: Nothing())
  }

  // MARK: The list

  private func moved() {
    (detail, trail) = (nil, [])
    // Few jobs have disabled tasks, so that choice does not follow to the next one.
    let show = scope.map { $0.show == .disabled ? .all : $0.show } ?? .all
    switch place {
    case .job(let id): scope = .init(job: id, show: show)
    case .audit(let job, let id): scope = .init(job: job, audit: id, show: show)
    case .category(let job, let path): scope = .init(job: job, category: path, show: show)
    default: scope = nil
    }
    restart()
    openFirst()
  }
  /// Goes on where the work stopped.
  private func openFirst() {
    guard let scope, let connection, audit.map({ $0.annotated < $0.tasks }) ?? true else { return }
    Task {
      let first: First? = try? await connection.ask("GET", "\(Connection.path("jobs", scope.job))/first", scope.query.filter { $0.key != "show" })
      if self.scope == scope, detail == nil, opening == nil, let id = first?.id { open(id) }
    }
  }
  func show(_ show: Scope.Show) { if scope?.show != show { scope?.show = show; restart() } }
  func search(_ text: String) { if scope?.search != text { scope?.search = text; restart() } }
  private func restart() {
    generation += 1
    (pages, asked, total, listed) = ([:], [:], 0, false)
    drawn += 1
    if scope != nil { fetch(0) }
  }
  /// Asks again for the parts in memory. The old rows stay until the new ones come.
  private func reload() {
    let near = pages.keys
    asked = [:]
    if near.isEmpty { if scope != nil { fetch(0) } } else { near.forEach(fetch) }
  }
  /// A row, or nothing while it is on its way.
  func row(_ n: Int) -> Row? {
    let page = n / Self.pageSize, rows = pages[page]
    if asked[page] == nil { fetch(page) }
    let at = n % Self.pageSize
    return rows.flatMap { at < $0.count ? $0[at] : nil }
  }
  /// Forgets rows that are far from the screen.
  func seen(_ rows: Range<Int>) {
    guard pages.count > 40 else { return }
    let near = (rows.lowerBound / Self.pageSize - 10)...(rows.upperBound / Self.pageSize + 10)
    for key in pages.keys where !near.contains(key) { pages[key] = nil; asked[key] = nil }
  }
  private func fetch(_ page: Int) {
    guard let connection, let scope, asked[page] != generation else { return }
    let generation = generation
    asked[page] = generation
    Task {
      var q = scope.query
      q["offset"] = "\(page * Self.pageSize)"
      q["limit"] = "\(Self.pageSize)"
      do {
        let got: Page = try await connection.ask("GET", "\(Connection.path("jobs", scope.job))/tasks", q)
        guard generation == self.generation else { return }
        if total != got.total || pages[page] != got.rows { drawn += 1 }
        total = got.total
        listed = true
        pages[page] = got.rows
      } catch { if generation == self.generation { asked[page] = nil } }
    }
  }
  /// The row of the open task, where the list allows to know it.
  var selected: Int? {
    guard let id = opening ?? detail?.id, let scope else { return nil }
    if scope.show == .all, scope.search.isEmpty, scope.category == nil, detail?.id == id { return detail?.at }
    for (page, rows) in pages { if let n = rows.firstIndex(where: { $0.id == id }) { return page * Self.pageSize + n } }
    return nil
  }

  // MARK: One task

  func open(_ id: String) {
    guard id != opening, id != detail?.id || opening != nil else { return }
    opening = id
    Task { await load(id) }
  }
  private func load(_ id: String, quiet: Bool = false) async {
    guard let connection, let scope else { return }
    if !quiet { downloading.insert(id) }
    defer { if !quiet { downloading.remove(id) } }
    do {
      var q = ["ahead": "5", "download": "1"]
      if let audit = scope.audit { q["audit"] = audit }
      let got: Detail = try await connection.ask("GET", Connection.path("jobs", scope.job, "tasks", id), q)
      guard self.scope?.job == scope.job, self.scope?.audit == scope.audit, quiet ? detail?.id == id && opening == nil : opening == id else { return }
      if detail != got { detail = got }
      if !quiet { opening = nil }
    } catch {
      guard !quiet, opening == id else { return }
      opening = nil
      self.error = error.localizedDescription
    }
  }
  func step(_ by: Int) { if let id = by < 0 ? detail?.before : detail?.after { open(id) } }
  func goToNextOpen() {
    let given = Set(pending.map(\.task) + trail) // `next` can be older than these annotations
    if let next = detail?.next.first(where: { $0.id != detail?.id && !given.contains($0.id) }) {
      // It came along with this one, so it is on the screen at once.
      if next.task != nil, next.problem == nil { detail = next }
      open(next.id, again: true)
    }
  }
  private func open(_ id: String, again: Bool) { opening = id; Task { await load(id) } }
  func jump(to number: Int) {
    guard let connection, var scope, total > 0 else { return }
    scope.show = .all
    Task {
      var q = scope.query
      q["offset"] = "\(max(0, number - 1))"
      q["limit"] = "1"
      let got: Page? = try? await connection.ask("GET", "\(Connection.path("jobs", scope.job))/tasks", q)
      if let id = got?.rows.first?.id { open(id) }
    }
  }
  /// Opens the task annotated last again. Its new annotation will count instead.
  func takeBack() { if let id = trail.popLast() { open(id) } }
  func download(_ ids: [String]) {
    guard let connection, let scope else { return }
    downloading.formUnion(ids)
    Task {
      do { let _: [String: Int] = try await connection.ask("POST", "\(Connection.path("jobs", scope.job))/download", body: ["tasks": ids]) }
      catch { self.error = error.localizedDescription }
      downloading.subtract(ids)
    }
  }

  // MARK: Annotations

  private static func file(_ folder: URL) -> URL {
    Backend.home.appending(path: "waiting-\(Connection.path(folder.path).suffix(150)).json")
  }
  private static func kept(_ folder: URL) -> [SaveRequest] {
    (try? JSONDecoder().decode([SaveRequest].self, from: Data(contentsOf: file(folder)))) ?? []
  }
  private func keep() { if let folder { try? JSONEncoder().encode(pending).write(to: Self.file(folder), options: .atomic) } }

  func save(_ annotation: Annotation, for d: Detail, next: Bool) {
    guard let material = d.material else { return }
    let save = (0..<8).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    pending.append(.init(save: save, job: d.job, task: d.id, material: material, annotation: annotation))
    if d.task?.media?.isEmpty == false { withFiles.insert(save) }
    keep()
    error = nil
    trail.append(d.id)
    if next { goToNextOpen() }
    push()
  }
  /// Annotations on their way that are about files, which get prints.
  private var withFiles: Set<String> = []
  /// One at a time and in order, so the last annotation given is also the last one stored.
  private func push() {
    guard !sending, let connection, let next = pending.first else { return }
    sending = true
    Task {
      var wait = false
      do {
        let _: Given = try await connection.ask("POST", "annotations", body: next)
        pending.removeFirst()
        if withFiles.remove(next.save) != nil { Prints.make(connection, next.job, next.task) }
      }
      catch let e as Failure where e.final { pending.removeFirst(); error = "Not saved: \(e.message)." }
      catch { self.error = "\(error.localizedDescription) Your annotation is kept and sent again."; wait = true }
      keep()
      if wait { try? await Task.sleep(for: .seconds(3)) }
      sending = false
      push()
    }
  }

  // MARK: Models

  struct LabelRequest: Codable { var model: String; var limit: Int?; var download: Bool }
  func label(_ job: String, _ r: LabelRequest) {
    act { let _: [String: Bool] = try await $0.ask("POST", "\(Connection.path("jobs", job))/label", body: r) }
  }
  func stopLabelling() {
    guard let job = labelling?.job else { return }
    act { let _: [String: Bool] = try await $0.ask("DELETE", "\(Connection.path("jobs", job))/label") }
  }
  struct AuditRequest: Codable { var budget: Int; var question: String }
  struct Made: Codable { var id: String; var tasks: Int }
  func makeAudit(_ job: String, _ r: AuditRequest) {
    act {
      let made: Made = try await $0.ask("POST", "\(Connection.path("jobs", job))/audits", body: r)
      await self.look()
      self.place = .audit(job, made.id)
    }
  }
  func report() async throws -> Report? {
    guard let connection, let scope, let audit = scope.audit else { return nil }
    return try await connection.ask("GET", Connection.path("jobs", scope.job, "audits", audit))
  }
  private func act(_ work: @escaping (Connection) async throws -> Void) {
    guard let connection else { return }
    Task { do { try await work(connection) } catch { self.error = error.localizedDescription } }
  }
  /// The same thing for the Terminal, so work that began here can go on in a script.
  var command: String? {
    guard let scope else { return nil }
    return scope.audit.map { "npx annotate report \(scope.job) --audit \($0)" } ?? "npx annotate annotations \(scope.job)"
  }
}
