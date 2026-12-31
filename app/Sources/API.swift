// The backend's interface, as API.md describes it.
import Foundation

struct Option: Codable, Hashable { var value, label: String; var badge: String?; var write, noClip: Bool? }
struct Field: Codable, Hashable {
  enum Kind: String, Codable { case choice, flags, text, files, sections }
  var key, ask: String
  var type: Kind
  var options: [Option]?
  var optional: Bool?
}
struct JobTask: Codable, Hashable {
  var category: String?
  struct Words: Codable, Hashable { var words: String; var marked: Bool?; var who: String? }
  struct Media: Codable, Hashable { enum Kind: String, Codable { case image, audio, video, scene, patch, resource }; var type: Kind; var file: String; var alt: String? }
  struct Video: Codable, Hashable { var youtube: String; var clip: [Double] }
  var title, note: String?
  var text: [Words]?
  var media: [Media]?
  var video: Video?
  var options: [String: [Option]]?
  func options(of field: Field) -> [Option] { (options?[field.key] ?? []) + (field.options ?? []) }
}
enum Value: Codable, Hashable, Sendable {
  case one(String), many([String])
  /// Added files or sections. The page draws those, so here they are only counted.
  case other([JSON])
  init(from d: Decoder) throws {
    let c = try d.singleValueContainer()
    if let s = try? c.decode(String.self) { self = .one(s) }
    else if let l = try? c.decode([String].self) { self = .many(l) }
    else { self = .other(try c.decode([JSON].self)) }
  }
  func encode(to e: Encoder) throws {
    var c = e.singleValueContainer()
    switch self { case .one(let s): try c.encode(s); case .many(let l): try c.encode(l); case .other(let l): try c.encode(l) }
  }
  var all: [String] { switch self { case .one(let s): [s]; case .many(let l): l; case .other: [] } }
}
/// Any value, for what this app hands on without a look at it.
enum JSON: Codable, Hashable, Sendable {
  case none, bool(Bool), number(Double), text(String), list([JSON]), object([String: JSON])
  init(from d: Decoder) throws {
    let c = try d.singleValueContainer()
    if c.decodeNil() { self = .none }
    else if let v = try? c.decode(Bool.self) { self = .bool(v) }
    else if let v = try? c.decode(Double.self) { self = .number(v) }
    else if let v = try? c.decode(String.self) { self = .text(v) }
    else if let v = try? c.decode([JSON].self) { self = .list(v) }
    else { self = .object(try c.decode([String: JSON].self)) }
  }
  func encode(to e: Encoder) throws {
    var c = e.singleValueContainer()
    switch self {
    case .none: try c.encodeNil()
    case .bool(let v): try c.encode(v)
    case .number(let v): try c.encode(v)
    case .text(let v): try c.encode(v)
    case .list(let v): try c.encode(v)
    case .object(let v): try c.encode(v)
    }
  }
}
struct Annotation: Codable, Hashable {
  var values: [String: Value] = [:]
  var written: [String: String] = [:]
  var plays: Double = 0
  var seconds: Double = 0
}
func day(of at: String) -> String {
  (try? Date(at, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))?.formatted(.dateTime.day().month().hour().minute()) ?? at
}
struct AuditInfo: Codable, Hashable, Identifiable {
  var id, question, model, at: String
  var tasks, annotated: Int
  var day: String { Annotate.day(of: at) }
}
struct RunInfo: Codable, Hashable { var id, model, at: String; var labelled: Int }
struct CategoryInfo: Codable, Hashable { var path, title: String; var intro: String?; var tasks, annotated: Int }
struct JobInfo: Codable, Hashable, Identifiable {
  var id, title: String
  var intro: String?
  var fields: [Field]
  var categories: [CategoryInfo]
  /// `tasks` does not count the disabled ones.
  var tasks, annotated, disabled: Int
  var audits: [AuditInfo]
  var runs: [RunInfo]
}
struct Labelling: Codable, Hashable { var job, model: String; var done, total, unable: Int; var running: Bool; var error: String? }
struct Problem: Codable, Hashable { var file: String; var all: [String] }
struct Overview: Codable, Hashable {
  var title, annotator: String
  var revision, unread: Int
  var remote, syncing: Bool
  var jobs: [JobInfo]
  var problems: [Problem]
  var labelling: Labelling?
}
enum FileState: String, Codable { case here, lfs, remote }
struct Row: Codable, Hashable { var id: String; var title: String?; var state: FileState; var problem, disabled: String?; var annotated: Bool }
struct First: Codable { var id: String?; var open: Bool }
struct Page: Codable { var total, offset: Int; var rows: [Row] }
struct Given: Codable, Hashable { var values: [String: Value]; var written: [String: String]; var plays, seconds: Double; var at: String; var save: String?; var printed: Bool? }
/// How a task stands to another one. `back` means that the other task says so.
struct Linked: Codable, Hashable {
  enum Kind: String, Codable { case after, part, related }
  var kind: Kind
  var task: String
  var `as`, title: String?
  var annotated, back: Bool
  var words: String {
    switch kind {
    case .after: back ? "Comes before" : "Comes after"
    case .part: back ? "Has the part" : "Is a part of"
    case .related: `as`.map { "Related, \($0)" } ?? "Related"
    }
  }
}
struct Reopened: Codable, Hashable { var at: String; var changes: [String] }
struct Detail: Codable, Hashable {
  var job, id: String
  var task: JobTask?
  var material: String?
  /// The SHA-256 of each file.
  var files: [String]
  var state: FileState
  var problem: String?
  /// Why nobody has to annotate it any more.
  var disabled: String?
  var relations: [Linked]
  /// Tasks that have to be annotated first.
  var waiting: [String]
  /// The person annotated it, but for something that has changed since.
  var reopened: Reopened?
  var at, total: Int
  var before, after: String?
  var annotation: Given?
  var next: [Detail]
}
struct SaveRequest: Codable, Hashable { var save, job, task, material: String; var annotation: Annotation }
struct Estimate: Codable, Hashable { var share, low, high: Double }
struct Report: Codable, Hashable {
  struct Line: Codable, Hashable { var value, label: String; var model: Double; var estimate: Estimate }
  struct Mistake: Codable, Hashable { var model: String?; var person: String; var count: Int; var tasks: [String] }
  var ask, model, annotator: String
  var tasks, picked, annotated, changed, disabled: Int
  var complete: Bool
  var agreement: Estimate?
  var values: [Line]
  var mistakes: [Mistake]
}
struct Event: Codable { var type: String; var labelling: Labelling? }
struct Nothing: Codable {}

struct Failure: LocalizedError {
  var message: String
  /// The request stays wrong, so sending it again does not help.
  var final = false
  var errorDescription: String? { message }
}

/// Where the backend answers, and its key.
struct Connection: Codable, Hashable, Sendable {
  var url: String
  var port: Int
  var key: String
  /// Where the jobs are.
  var folder: String

  /// Task ids may hold slashes. Each one is a single part of the address.
  static func path(_ parts: String...) -> String {
    let plain = CharacterSet.alphanumerics.union(.init(charactersIn: "-_.~"))
    return parts.map { $0.addingPercentEncoding(withAllowedCharacters: plain)! }.joined(separator: "/")
  }
  var home: URL { URL(string: "http://localhost:\(port)/")! }
  func address(_ path: String) -> URL { URL(string: "http://localhost:\(port)/api/v2/\(path)")! }
  func request(_ method: String, _ path: String, _ query: [String: String] = [:]) -> URLRequest {
    var parts = URLComponents(url: address(path), resolvingAgainstBaseURL: false)!
    if !query.isEmpty { parts.queryItems = query.map { .init(name: $0.key, value: $0.value) } }
    // A plus sign would arrive as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacing("+", with: "%2B")
    var r = URLRequest(url: parts.url!, timeoutInterval: 600)
    r.httpMethod = method
    r.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
    return r
  }
  func ask<T: Decodable>(_ method: String = "GET", _ path: String, _ query: [String: String] = [:], body: (some Encodable)? = Nothing?.none) async throws -> T {
    var r = request(method, path, query)
    if let body { r.httpBody = try JSONEncoder().encode(body) }
    let (data, reply) = try await URLSession.shared.data(for: r)
    let status = (reply as! HTTPURLResponse).statusCode
    guard status == 200 else {
      let said = try? JSONDecoder().decode([String: String].self, from: data)
      throw Failure(message: said?["error"] ?? "The backend answered \(status).", final: status < 500)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
}
