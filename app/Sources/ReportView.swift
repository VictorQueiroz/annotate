import SwiftUI

/// What the person's checks say about all labels. Each answer is a range on one shared scale, like a week in Weather.
struct ReportView: View {
  let model: Model
  @State private var report: Report?
  @State private var error: String?
  var body: some View {
    ScrollView {
      if let r = report, r.complete { shown(r) }
      else if let r = report, r.changed > 0 {
        ContentUnavailableView("Tasks have changed", systemImage: "arrow.triangle.2.circlepath", description: Text("\(r.changed) of the picked tasks are not the same any more. Make a new check.")).padding(.top, 80)
      } else if let r = report, r.disabled > 0 {
        ContentUnavailableView("Tasks are disabled", systemImage: "nosign", description: Text("\(r.disabled) of the picked tasks were disabled before you annotated them. Enable them, or make a new check.")).padding(.top, 80)
      } else if let error { ContentUnavailableView("No report", systemImage: "chart.bar.xaxis", description: Text(error)).padding(.top, 80) }
    }
    .task(id: model.overview) { do { report = try await model.report(); error = nil } catch { self.error = error.localizedDescription } }
  }
  private func percent(_ v: Double) -> String { v.formatted(.percent.precision(.fractionLength(1))) }
  private func shown(_ r: Report) -> some View {
    VStack(alignment: .leading, spacing: 22) {
      VStack(alignment: .leading, spacing: 4) {
        Text(r.ask).font(.title2.bold())
        Text("\(r.tasks.formatted()) tasks labelled by \(r.model), \(r.picked) checked by \(r.annotator)").foregroundStyle(.secondary)
      }
      if let a = r.agreement {
        VStack(alignment: .leading, spacing: 2) {
          Text(percent(a.share)).font(.system(size: 44, weight: .semibold, design: .rounded)).foregroundStyle(.tint)
          Text("of the labels match your judgment (\(percent(a.low)) to \(percent(a.high)))").foregroundStyle(.secondary)
        }
      }
      Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 14) {
        GridRow { Text("Answer"); Text("Model").gridColumnAlignment(.trailing); Text("Corrected").gridColumnAlignment(.trailing); Text("95% margin") }.font(.caption).foregroundStyle(.secondary)
        ForEach(r.values, id: \.value) { v in
          GridRow {
            Text(v.label).lineLimit(2)
            Text(percent(v.model)).monospacedDigit().foregroundStyle(.secondary)
            Text(percent(v.estimate.share)).monospacedDigit().bold()
            Range(line: v)
          }
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("\(v.label): model \(percent(v.model)), corrected \(percent(v.estimate.share)), between \(percent(v.estimate.low)) and \(percent(v.estimate.high))")
        }
      }
      HStack(spacing: 16) {
        Label("What the model said", systemImage: "diamond.fill").labelStyle(Key(color: .orange))
        Label("Corrected, with its margin", systemImage: "circle.fill").labelStyle(Key(color: Color("Pen")))
      }.font(.caption).foregroundStyle(.secondary)
      if !r.mistakes.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          Text("Where you disagree").font(.headline)
          ForEach(r.mistakes, id: \.self) { m in
            DisclosureGroup("\(m.count) × the model said \(m.model ?? "nothing"), you said \(m.person)") {
              ForEach(m.tasks, id: \.self) { id in Button(id) { model.open(id) }.buttonStyle(.link).frame(maxWidth: .infinity, alignment: .leading) }
            }
          }
        }
      }
      Text("The corrected numbers follow your judgment, not the truth itself.").font(.footnote).foregroundStyle(.secondary)
    }
    .padding(28).frame(maxWidth: 760, alignment: .leading).frame(maxWidth: .infinity)
  }
  private struct Key: LabelStyle {
    var color: Color
    func makeBody(configuration c: Configuration) -> some View { HStack(spacing: 5) { c.icon.foregroundStyle(color).font(.system(size: 8)); c.title } }
  }
  private struct Range: View {
    let line: Report.Line
    var body: some View {
      GeometryReader { g in
        let w = g.size.width, e = line.estimate
        ZStack(alignment: .leading) {
          Capsule().fill(.quaternary).frame(height: 8)
          Capsule().fill(Color("Pen").opacity(0.45)).frame(width: max(8, (e.high - e.low) * w), height: 8).offset(x: min(w - 8, e.low * w))
          Circle().fill(Color("Pen")).frame(width: 12).offset(x: e.share * w - 6)
          Image(systemName: "diamond.fill").font(.system(size: 9)).foregroundStyle(.orange).offset(x: line.model * w - 5)
        }.frame(maxHeight: .infinity)
      }.frame(minWidth: 200, minHeight: 18)
    }
  }
}
