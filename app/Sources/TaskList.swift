// The list of tasks. NSTableView draws only the rows on the screen, so a million of them scroll like ten.
import AppKit
import SwiftUI

struct TaskList: NSViewRepresentable {
  let model: Model

  func makeCoordinator() -> Coordinator { .init(model) }
  func makeNSView(context: Context) -> NSScrollView {
    let table = NSTableView(), scroll = NSScrollView()
    table.addTableColumn(.init(identifier: .init("task")))
    table.headerView = nil
    table.rowHeight = 42
    table.usesAutomaticRowHeights = false
    table.style = .inset
    table.allowsMultipleSelection = true
    table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
    table.dataSource = context.coordinator
    table.delegate = context.coordinator
    table.setAccessibilityLabel("Tasks")
    let menu = NSMenu()
    menu.addItem(withTitle: "Download", action: #selector(Coordinator.download), keyEquivalent: "").target = context.coordinator
    menu.addItem(withTitle: "Copy ID", action: #selector(Coordinator.copyId), keyEquivalent: "").target = context.coordinator
    table.menu = menu
    scroll.documentView = table
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    table.backgroundColor = .clear
    context.coordinator.table = table
    return scroll
  }
  func updateNSView(_ view: NSScrollView, context: Context) {
    // Reading these here makes SwiftUI call this again when they change.
    context.coordinator.update(total: model.total, drawn: model.drawn, selected: model.selected, scope: model.scope)
  }

  @MainActor final class Coordinator: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    let model: Model
    weak var table: NSTableView?
    private var total = 0, drawn = -1, scope: Scope?, updating = false, last: Int?
    init(_ model: Model) { self.model = model }

    func update(total: Int, drawn: Int, selected: Int?, scope: Scope?) {
      guard let table else { return }
      updating = true
      defer { updating = false }
      let moved = scope != self.scope
      if total != self.total || moved {
        (self.total, self.scope) = (total, scope)
        table.reloadData()
        if moved { table.scrollRowToVisible(0); last = nil }
      } else if drawn != self.drawn {
        table.reloadData(forRowIndexes: IndexSet(integersIn: Range(table.rows(in: table.visibleRect)) ?? 0..<0), columnIndexes: [0])
      }
      self.drawn = drawn
      guard let selected, selected < total else { return }
      if table.selectedRowIndexes.count < 2, table.selectedRow != selected { table.selectRowIndexes([selected], byExtendingSelection: false) }
      if last != selected { last = selected; show(selected) }
    }
    /// A row that is far away comes to the middle, with its neighbours around it.
    private func show(_ row: Int) {
      guard let table, let clip = table.enclosingScrollView?.contentView else { return }
      let r = table.rect(ofRow: row), seen = table.visibleRect
      if r.maxY < seen.minY - r.height || r.minY > seen.maxY + r.height {
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: r.midY - seen.height / 2))
        clip.enclosingScrollView?.reflectScrolledClipView(clip)
      } else { table.scrollRowToVisible(row) }
    }
    func numberOfRows(in: NSTableView) -> Int { total }
    func tableView(_ table: NSTableView, viewFor: NSTableColumn?, row: Int) -> NSView? {
      let id = NSUserInterfaceItemIdentifier("cell")
      let cell = table.makeView(withIdentifier: id, owner: nil) as? Cell ?? Cell(id)
      let task = model.row(row)
      cell.show(task, number: row + 1, busy: task.map { $0.state != .here && model.downloading.contains($0.id) } ?? false)
      model.seen(Range(table.rows(in: table.visibleRect)) ?? row..<row + 1)
      return cell
    }
    func tableViewSelectionDidChange(_: Notification) {
      guard !updating, let table, table.selectedRowIndexes.count == 1, let row = model.row(table.selectedRow) else { return }
      last = table.selectedRow
      model.open(row.id)
    }
    private var chosen: [String] {
      guard let table else { return [] }
      let rows = table.clickedRow >= 0 && !table.selectedRowIndexes.contains(table.clickedRow) ? [table.clickedRow] : table.selectedRowIndexes
      return rows.prefix(1000).compactMap { model.row($0)?.id }
    }
    @objc func download() { model.download(chosen) }
    @objc func copyId() {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(chosen.joined(separator: "\n"), forType: .string)
    }
  }

  final class Cell: NSTableCellView {
    private let dot = NSImageView(), name = NSTextField(labelWithString: ""), id = NSTextField(labelWithString: ""), state = NSImageView(), busy = NSProgressIndicator()
    init(_ identifier: NSUserInterfaceItemIdentifier) {
      super.init(frame: .zero)
      self.identifier = identifier
      textField = name
      name.lineBreakMode = .byTruncatingTail
      id.lineBreakMode = .byTruncatingMiddle
      id.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
      id.textColor = .secondaryLabelColor
      state.contentTintColor = .secondaryLabelColor
      busy.style = .spinning
      busy.controlSize = .small
      busy.isDisplayedWhenStopped = false
      let words = NSStackView(views: [name, id])
      words.orientation = .vertical
      words.alignment = .leading
      words.spacing = 1
      for v in [name, id, words] { v.setContentCompressionResistancePriority(.defaultLow, for: .horizontal); v.setContentHuggingPriority(.defaultLow, for: .horizontal) }
      let line = NSStackView(views: [dot, words, busy, state])
      line.spacing = 7
      line.distribution = .fill
      line.setHuggingPriority(.defaultLow, for: .horizontal)
      words.setHuggingPriority(.init(1), for: .horizontal)
      for v in [dot, state] { v.setContentHuggingPriority(.required, for: .horizontal) }
      line.translatesAutoresizingMaskIntoConstraints = false
      addSubview(line)
      NSLayoutConstraint.activate([
        line.leadingAnchor.constraint(equalTo: leadingAnchor), line.trailingAnchor.constraint(equalTo: trailingAnchor),
        line.centerYAnchor.constraint(equalTo: centerYAnchor), dot.widthAnchor.constraint(equalToConstant: 14), state.widthAnchor.constraint(equalToConstant: 18),
      ])
    }
    required init?(coder: NSCoder) { fatalError() }
    func show(_ row: Row?, number: Int, busy isBusy: Bool) {
      func symbol(_ n: String, _ text: String) -> NSImage? { NSImage(systemSymbolName: n, accessibilityDescription: text) }
      name.stringValue = row.map { $0.title ?? $0.id } ?? " "
      id.stringValue = row.map { $0.title == nil ? number.formatted() : "\(number.formatted()) · \($0.id)" } ?? number.formatted()
      isBusy ? busy.startAnimation(nil) : busy.stopAnimation(nil)
      if row?.problem != nil {
        dot.image = symbol("exclamationmark.triangle.fill", "Has a mistake")
        dot.contentTintColor = .systemOrange
      } else if row?.disabled != nil {
        dot.image = symbol("nosign", "Disabled")
        dot.contentTintColor = .secondaryLabelColor
      } else if row?.annotated == true {
        dot.image = symbol("checkmark", "Annotated")
        dot.contentTintColor = .controlAccentColor
      } else {
        dot.image = row == nil ? nil : symbol("circle", "Open")
        dot.contentTintColor = .tertiaryLabelColor
      }
      state.image = isBusy || row == nil || row?.state == .here ? nil : symbol("icloud.and.arrow.down", "Not downloaded")
      toolTip = row?.problem ?? row?.disabled.map { "Disabled: \($0)" }
    }
  }
}
