import Foundation
import Testing
@testable import Annotate

@Test func secretsStayInTheKeychain() {
  Secret.service = "annotate-test-\(UUID())"
  #expect(Secret.lfs.value == "")
  Secret.lfs.value = "one"
  Secret.lfs.value = "two"
  #expect(Secret.lfs.value == "two")
  #expect(Secret.s3Key.value == "")
  Secret.lfs.value = ""
  #expect(Secret.lfs.value == "")
}

@Test func taskIdsAreOnePartOfTheAddress() {
  let c = Connection(url: "", port: 1, key: "k", folder: "")
  #expect(c.address(Connection.path("jobs", "a", "tasks", "b/c d?#é")).absoluteString == "http://localhost:1/api/v2/jobs/a/tasks/b%2Fc%20d%3F%23%C3%A9")
  #expect(c.request("GET", "x", ["search": "a+b&c"]).url!.query(percentEncoded: true) == "search=a%2Bb%26c")
}

/// The app starts its own backend, saves an annotation in the sample and reads it back.
@MainActor @Test func annotationsReachTheBackend() async throws {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.copyItem(at: Bundle.main.resourceURL!.appending(path: "fixture"), to: folder)
  defer { try? FileManager.default.removeItem(at: folder) }
  let off = folder.appending(path: "off")
  try FileManager.default.createDirectory(at: off, withIntermediateDirectories: true)
  try Data(#"{"id":"off","title":"Off","fields":[{"key":"t","ask":"?","type":"text"}],"tasks":[{"id":"a","disabled":"Silent"},{"id":"b"}]}"#.utf8).write(to: off.appending(path: "job.json"))
  let backend = try await Backend(folder: folder, settings: .init())
  let c = backend.connection
  let overview: Overview = try await c.ask("GET", "overview")
  let job = try #require(overview.jobs.first)
  let page: Page = try await c.ask("GET", "jobs/\(job.id)/tasks", ["limit": "5"])
  #expect(page.total == job.tasks)
  let d: Detail = try await c.ask("GET", Connection.path("jobs", job.id, "tasks", page.rows[0].id))
  let task = try #require(d.task)
  var a = Annotation(plays: 1, seconds: 2)
  for f in job.fields { a.values[f.key] = f.type == .flags ? .many([]) : .one(task.options(of: f).first { $0.write != true }?.value ?? "Words") }
  #expect(d.waiting.isEmpty && d.reopened == nil)
  let given: Given = try await c.ask("POST", "annotations", body: SaveRequest(save: "0123456789abcdef", job: job.id, task: d.id, material: d.material!, annotation: a))
  #expect(given.values == a.values)
  await #expect(throws: Failure.self) {
    let _: Given = try await c.ask("POST", "annotations", body: SaveRequest(save: "0123456789abcdee", job: job.id, task: d.id, material: "0000000000000000", annotation: a))
  }

  // A disabled task is listed with its reason and does not count.
  let part = try #require(overview.jobs.first { $0.id == "off" })
  #expect(part.tasks == 1 && part.disabled == 1)
  let idle: Page = try await c.ask("GET", "jobs/off/tasks", ["show": Scope.Show.disabled.rawValue])
  #expect(idle.rows.map(\.disabled) == ["Silent"])
  let still: Detail = try await c.ask("GET", Connection.path("jobs", "off", "tasks", "a"))
  #expect(still.disabled == "Silent")

  // The page draws tasks with recordings. The list follows it, whatever is in an id.
  let sounds = try #require(overview.jobs.first { $0.id == "sounds" })
  #expect(sounds.categories.map(\.path) == ["listen", "listen/mark", "listen/check"])
  let after: Detail = try await c.ask("GET", Connection.path("jobs", "sounds", "tasks", "s2"))
  #expect(after.waiting == ["s1"] && after.relations.first?.words == "Comes after")
  #expect(WebTask.draws(sounds, after.task) && !WebTask.draws(job, task))
  // It also draws files that have changed, because it can say what is different.
  let picture = try JSONDecoder().decode(JobTask.self, from: Data(#"{"id":"p","media":[{"type":"image","file":"p.png"}]}"#.utf8))
  #expect(WebTask.draws(job, picture, reopened: true) && !WebTask.draws(job, picture))
  #expect(WebTask.Coordinator.route(URL(string: "http://localhost:1/?app#/a/b%2Fc%20%C3%A9")) == ["a", "b/c é"])
  #expect(WebTask.Coordinator.route(URL(string: "http://localhost:1/?app#/")) == nil)
  let section = #"{"tones":[{"from":1,"to":2.5,"values":{"pitch":"low"},"written":{}}],"files":[]}"#
  let values = try JSONDecoder().decode([String: Value].self, from: Data(section.utf8))
  #expect(try JSONDecoder().decode([String: Value].self, from: JSONEncoder().encode(values)) == values)
  backend.stop()
  try await Task.sleep(for: .milliseconds(500))
  #expect(!backend.running)
}
