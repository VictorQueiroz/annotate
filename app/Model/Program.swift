// Lets annotate use Apple's on-device model. It reads one task per line as JSON and prints one reply per line.
import Foundation
import FoundationModels

struct Question: Decodable {
  let key: String
  let type: String
  let options: [String]
}
struct Task_: Decodable {
  let instructions: String
  let prompt: String
  let sure: String
  let images: [String]
  let questions: [Question]
}

func say(_ reply: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: reply, options: [.sortedKeys, .withoutEscapingSlashes])
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}
func schema(_ properties: [DynamicGenerationSchema.Property]) throws -> GenerationSchema {
  try GenerationSchema(root: DynamicGenerationSchema(name: "Answer", properties: properties), dependencies: [])
}

func label(_ task: Task_, with model: SystemLanguageModel) async throws -> [String: Any] {
  let session = LanguageModelSession(model: model, instructions: task.instructions)
  var options = GenerationOptions()
  options.temperature = 0
  let shape = try schema(task.questions.enumerated().map { n, q in
    let one = DynamicGenerationSchema(name: "Option\(n)", anyOf: q.options)
    switch q.type {
    case "text": return .init(name: q.key, schema: DynamicGenerationSchema(type: String.self))
    case "flags": return .init(name: q.key, schema: DynamicGenerationSchema(arrayOf: one, maximumElements: q.options.count))
    default: return .init(name: q.key, schema: one)
    }
  })
  let images = task.images.map { Attachment(imageURL: URL(fileURLWithPath: $0)) }
  let prompt = Prompt {
    task.prompt
    for image in images { image }
  }
  let answer = try await session.respond(to: prompt, schema: shape, options: options).content
  var values: [String: Any] = [:]
  for q in task.questions {
    values[q.key] = q.type == "flags" ? try answer.value([String].self, forProperty: q.key) : try answer.value(String.self, forProperty: q.key)
  }
  let chosen = task.questions.filter { $0.type != "text" }
  var confidence: [String: Double] = [:]
  if !chosen.isEmpty {
    let numbers = try schema(chosen.map {
      .init(name: $0.key, schema: DynamicGenerationSchema(type: Int.self, guides: [.range(0...100)]))
    })
    let sure = try await session.respond(to: task.sure, schema: numbers, options: options).content
    for q in chosen { confidence[q.key] = Double(try sure.value(Int.self, forProperty: q.key)) / 100 }
  }
  return ["values": values, "confidence": confidence]
}

@main struct Program {
  static func main() async {
    // The task is to judge text as it is, so text about harm or crime must not stop it.
    let model = SystemLanguageModel(guardrails: .permissiveContentTransformations)
    guard case .available = model.availability else {
      var why = "it is not ready"
      if case .unavailable(let reason) = model.availability {
        switch reason {
        case .deviceNotEligible: why = "this Mac does not support Apple Intelligence"
        case .appleIntelligenceNotEnabled: why = "Apple Intelligence is turned off in System Settings"
        case .modelNotReady: why = "the model is still being downloaded"
        @unknown default: break
        }
      }
      return say(["ready": false, "why": why])
    }
    let v = ProcessInfo.processInfo.operatingSystemVersion
    // Apple changes the model with the system, so the version belongs to its name.
    say(["ready": true, "model": "apple-on-device-macos-\(v.majorVersion).\(v.minorVersion)"])
    while let line = readLine() {
      do {
        let task = try JSONDecoder().decode(Task_.self, from: Data(line.utf8))
        say(try await label(task, with: model))
      } catch {
        say(["error": String(describing: error).prefix(300).description])
      }
    }
  }
}
