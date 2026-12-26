import DecoraitCore
import SwiftUI

/// The saved woodworking projects, or the one being built.
struct WoodworkingView: View {
    let wood: WoodStore
    let onSignIn: () -> Void
    private var state: WoodState { wood.state }

    var body: some View {
        Group {
            if state.editing { Bench(wood: wood) } else { SavedBuilds(wood: wood, onSignIn: onSignIn) }
        }
        // Building takes the whole screen.
        .toolbar(state.editing ? .hidden : .automatic, for: .tabBar)
        .modifier(Asking(ask: state.ask, file: state.file, said: state.said, onAnswer: { wood.model.answer(words: $0) }, onDismiss: { wood.model.dismiss() }, onShared: { wood.model.shared() }, onHeard: { wood.model.heard() }))
    }
}

private struct SavedBuilds: View {
    let wood: WoodStore
    let onSignIn: () -> Void
    private var state: WoodState { wood.state }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                Text("Woodworking").font(.system(.largeTitle, design: .serif)).accessibilityAddTraits(.isHeader)
                if state.signedIn {
                    if let name = state.working {
                        Button("Continue “\(name)”\(state.unsaved ? " (not saved)" : "")") { wood.model.carryOn() }.buttonStyle(WideButton())
                    }
                    Button("New project") { wood.model.doNew() }.buttonStyle(WideButton(primary: state.working == nil))
                }
                if let saved = state.saved, !saved.isEmpty {
                    ForEach(saved, id: \.id, content: row)
                } else if state.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(T.shared.space6.pt)
                } else {
                    VStack(spacing: T.shared.space3.pt) {
                        Text(state.listTitle).font(.headline)
                        Text(state.listText).secondary()
                        if !state.signedIn { Button("Sign in", action: onSignIn).buttonStyle(WideButton()) }
                        else if state.failed { Button("Try again") { wood.model.refresh() }.buttonStyle(WideButton()) }
                    }
                    .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, T.shared.space6.pt)
                }
            }
            .padding(T.shared.space4.pt)
        }
        .background(Color(token: T.shared.bgPrimary))
        .task(id: state.signedIn) { wood.model.refresh() }
    }

    private func row(_ build: SavedBuild) -> some View {
        HStack(spacing: 0) {
            Button { wood.model.open(buildId: build.id) } label: {
                VStack(alignment: .leading) {
                    Text(build.name).font(.headline).lineLimit(1)
                    if let line = build.line { Text(line).font(.subheadline).secondary() }
                }
                .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain).disabled(state.openingId != nil).accessibilityHint("Opens it")
            if state.openingId == build.id { ProgressView() }
            Menu {
                Button("Delete", systemImage: "trash", role: .destructive) { wood.model.delete(buildId: build.id) }
            } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(.rect) }
                .accessibilityLabel("More for \(build.name)")
        }
        .padding(.leading, T.shared.space4.pt)
        .background(Color(token: T.shared.bgSecondary), in: .rect(cornerRadius: T.shared.radiusMd.pt))
        .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
    }
}

// MARK: - The editor

private struct Bench: View {
    let wood: WoodStore
    @State private var sheet: Extra?
    @State private var panelHeight: CGFloat = 0
    private var state: WoodState { wood.state }
    private enum Extra: Identifiable { case lumber, cuts, boards; var id: Self { self } }

    var body: some View {
        GeometryReader { space in
            let wide = space.size.width >= wideEnough
            VStack(spacing: 0) {
                bar
                tools
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        Workshop(wood: wood)
                        if !wide {
                            Group {
                                if let part = state.picked { panel(part, tallest: max(150, space.size.height * 0.36)) } else { start }
                            }
                            .background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
                        }
                    }
                    if wide {
                        VStack(spacing: 0) {
                            if let part = state.picked { panel(part, tallest: space.size.height * 0.5); Divider() }
                            ScrollView {
                                VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                                    Shelf(wood: wood) {}
                                    Divider()
                                    CutList(wood: wood) {}
                                }
                                .padding(T.shared.space4.pt)
                            }
                        }
                        .frame(width: 340).background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
                    }
                }
            }
        }
        .background(Color(token: T.shared.bgPrimary))
        .overlay {
            if let busy = state.busy {
                HStack(spacing: T.shared.space3.pt) { ProgressView(); Text(busy) }
                    .padding(T.shared.space4.pt)
                    .background(Color(token: T.shared.bgPrimary), in: .rect(cornerRadius: T.shared.radiusMd.pt)).shadow(radius: 4)
                    .onAppear { AccessibilityNotification.Announcement(busy).post() }
            }
        }
        .sheet(item: $sheet) { extra in
            ScrollView {
                VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                    switch extra {
                    case .lumber: Shelf(wood: wood) { sheet = nil }
                    // One sheet at a time: what comes next waits for this one to go.
                    case .cuts: CutList(wood: wood) { sheet = nil }
                    case .boards: BoardList(wood: wood)
                    }
                }
                .padding(T.shared.space4.pt).padding(.top, T.shared.space3.pt)
            }
            .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        }
        .sheet(isPresented: Binding { sheet == nil && state.cutPlan != nil } set: { if !$0 { wood.model.closeCuts() } }) {
            if let plan = state.cutPlan { CutPlanView(wood: wood, plan: plan).presentationDragIndicator(.visible) }
        }
    }

    private func panel(_ part: PickedBoards, tallest: CGFloat) -> some View {
        ScrollView { PickedPanel(wood: wood, part: part).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 } }
            .scrollBounceBehavior(.basedOnSize).frame(height: min(max(panelHeight, 120), tallest))
    }

    private var start: some View {
        HStack(spacing: T.shared.space2.pt) {
            Button("Add a board") { sheet = .lumber }.buttonStyle(WideButton(primary: state.empty))
            if !state.empty { Button("Cut list") { sheet = .cuts }.buttonStyle(WideButton(primary: false)) }
        }
        .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space2.pt)
    }

    private var bar: some View {
        HStack(spacing: 0) {
            icon("chevron.left", "Back to your projects") { wood.model.close() }
            Button { wood.model.rename() } label: {
                Text(state.title + (state.unsaved ? " •" : "")).font(.headline).lineLimit(1).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel(state.title + (state.unsaved ? ", not saved" : "")).accessibilityHint("Renames it").accessibilityAddTraits(.isHeader)
            icon("arrow.uturn.backward", "Undo") { wood.model.undo() }.disabled(!state.canUndo).opacity(state.canUndo ? 1 : 0.35)
            icon("arrow.uturn.forward", "Redo") { wood.model.redo() }.disabled(!state.canRedo).opacity(state.canRedo ? 1 : 0.35)
            Button("Save") { wood.model.save() }.buttonStyle(Pill(look: .plain)).disabled(state.empty || state.busy != nil)
            Menu {
                Section {
                    Button("Optimize cuts", systemImage: "scissors") { wood.model.openCuts() }.disabled(state.empty)
                    Button("Export cut list (CSV)", systemImage: "tablecells") { wood.model.exportCsv() }.disabled(state.empty)
                    Button("Export picture (PNG)", systemImage: "square.and.arrow.up") { wood.model.exportPng() }.disabled(state.empty)
                }
                Section {
                    Button("Pick from a list", systemImage: "list.bullet") { sheet = .boards }.disabled(state.empty)
                    Button("Select all") { wood.model.pickAll() }.disabled(state.empty)
                    Button("Paste") { wood.model.paste() }.disabled(!state.canPaste)
                    Button("Rename", systemImage: "pencil") { wood.model.rename() }
                    Button("Clear", systemImage: "trash", role: .destructive) { wood.model.clearAll() }.disabled(state.empty)
                }
            } label: { Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44).contentShape(.rect) }
                .menuOrder(.fixed)
                .accessibilityLabel("More")
        }
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .padding(.horizontal, T.shared.space1.pt)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1) // five in a row have to fit
    }

    private func icon(_ name: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: name).font(.title3).frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel(label)
    }

    private var tools: some View {
        ScrollView(.horizontal) {
            HStack(spacing: T.shared.space2.pt) {
                tool("Move arrows", state.handles == .move) { wood.model.handles(which: .move) }
                tool("Turn rings", state.handles == .turn) { wood.model.handles(which: .turn) }
                tool("Pick several", state.several) { wood.model.several(on: !state.several) }
                tool("Snap", state.snaps) { wood.model.snap(on: !state.snaps) }
            }
            .padding(.horizontal, T.shared.space3.pt).padding(.vertical, T.shared.space1.pt)
        }
        .scrollIndicators(.hidden)
    }

    private func tool(_ name: String, _ on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(name, action: action).buttonStyle(Pill(look: on ? .chosen : .outlined)).accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct Workshop: View {
    let wood: WoodStore
    private var state: WoodState { wood.state }

    var body: some View {
        ZStack {
            WorkshopView(view: state.view)
            PlanSheet(layers: [state.over], scale: 1, origin: .zero)
            Fingers(
                onTouch: { wood.model.press(x: $0.x, y: $0.y) }, onMove: { wood.model.moveTo(x: $0.x, y: $0.y) },
                onLift: { wood.model.lift(x: $0.x, y: $0.y) }, onTakeBack: { wood.model.takeBack() },
                onPinch: { by, _, moved in wood.model.pinch(by: by, dx: moved.width, dy: moved.height) }, onPinched: {}
            )
            .accessibilityElement().accessibilityLabel(state.described).accessibilityAddTraits(.isImage)
        }
        .clipped()
        .onGeometryChange(for: CGSize.self) { $0.size } action: { wood.model.size(width: $0.width, height: $0.height) }
        .overlay(alignment: .topLeading) {
            Text(state.hint).font(.footnote).secondary().padding(6).background(.white.opacity(0.85), in: .rect(cornerRadius: 6)).padding(6)
                .allowsHitTesting(false).dynamicTypeSize(...DynamicTypeSize.xxxLarge) // or it hides the boards
        }
        .overlay(alignment: .bottomTrailing) {
            HStack(spacing: 0) {
                Button { wood.model.zoomOut() } label: { Image(systemName: "minus").frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel("Zoom out")
                Button { wood.model.zoomIn() } label: { Image(systemName: "plus").frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel("Zoom in")
                Button("Reset view") { wood.model.resetView() }.buttonStyle(Pill(look: .plain))
            }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(.white.opacity(0.92), in: .rect(cornerRadius: T.shared.radiusMd.pt))
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
            .padding(T.shared.space2.pt)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }
}

/// What's picked, its numbers, and what can be done with it.
private struct PickedPanel: View {
    let wood: WoodStore
    let part: PickedBoards
    @State private var typed: [Field: String] = [:]
    @State private var count = "3"
    @State private var spacing = "6"
    @State private var axis = WoodAxis.x
    @FocusState private var typing: Field?
    private enum Field { case length, width, thickness, x, y, z, turnX, turnY, turnZ, count, spacing }

    var body: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            HStack {
                Text(part.title).font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                    .onChange(of: part.title, initial: true) { AccessibilityNotification.Announcement("\(part.title) selected").post() }
                Spacer()
                Button("Done") { typing = nil; wood.model.letGo() }.buttonStyle(Pill(look: .plain))
            }
            if part.one {
                HStack(spacing: T.shared.space2.pt) { number("Length (in)", .length); number("Width (in)", .width); number("Thick (in)", .thickness) }
                Flow {
                    ForEach(Standing.entries, id: \.self) { way in
                        Button(way.label) { wood.model.stand(standing: way) }.buttonStyle(Pill(look: part.standing == way ? .chosen : .outlined)).accessibilityAddTraits(part.standing == way ? .isSelected : [])
                    }
                }
            }
            Flow {
                act("↺ 90°", "Turn 90 degrees left") { wood.model.turn(degrees: 90, axis: .y) }
                act("↻ 90°", "Turn 90 degrees right") { wood.model.turn(degrees: -90, axis: .y) }
                act("Duplicate") { wood.model.duplicate() }
                act("Copy") { wood.model.doCopy() }
                act("Put on floor") { wood.model.ground() }
                Button("Delete", role: .destructive) { wood.model.deletePicked() }.frame(minHeight: 44).padding(.horizontal, T.shared.space2.pt).foregroundStyle(Color(token: T.shared.statusError))
            }
            if part.one {
                title("Position (in)")
                HStack(spacing: T.shared.space2.pt) { number("X", .x); number("Y (up)", .y); number("Z", .z) }
                title("Rotation (°)")
                HStack(spacing: T.shared.space2.pt) { number("X", .turnX); number("Y", .turnY); number("Z", .turnZ) }
            } else {
                title("Line up")
                line(.x, ["Left", "Center", "Right"])
                line(.z, ["Back", "Center", "Front"])
                line(.y, ["Bottom", "Middle", "Top"])
            }
            title("Copies in a row")
            HStack(alignment: .bottom, spacing: T.shared.space2.pt) {
                number("In all", .count)
                number("Spacing (in)", .spacing)
                ForEach([WoodAxis.x, .z], id: \.self) { one in
                    Button(one.name) { axis = one }.buttonStyle(Pill(look: axis == one ? .chosen : .outlined)).accessibilityLabel("Along \(one.name)").accessibilityAddTraits(axis == one ? .isSelected : [])
                }
            }
            Button("Make copies") { typing = nil; wood.model.repeat(count: count, spacing: spacing, axis: axis) }.buttonStyle(WideButton(primary: false))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space2.pt)
        .onChange(of: part, initial: true) { typed = [.length: part.length, .width: part.width, .thickness: part.thickness, .x: part.x, .y: part.y, .z: part.z, .turnX: part.turnX, .turnY: part.turnY, .turnZ: part.turnZ].compactMapValues { $0 } }
        .onChange(of: typing) { old, _ in if let old { send(old) } }
        .toolbar { ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { typing = nil } } }
    }

    private func send(_ field: Field) {
        let text = typed[field]
        switch field {
        case .length: wood.model.resize(length: text, width: nil, thickness: nil)
        case .width: wood.model.resize(length: nil, width: text, thickness: nil)
        case .thickness: wood.model.resize(length: nil, width: nil, thickness: text)
        case .x: wood.model.place(x: text, y: nil, z: nil)
        case .y: wood.model.place(x: nil, y: text, z: nil)
        case .z: wood.model.place(x: nil, y: nil, z: text)
        case .turnX: wood.model.angle(x: text, y: nil, z: nil)
        case .turnY: wood.model.angle(x: nil, y: text, z: nil)
        case .turnZ: wood.model.angle(x: nil, y: nil, z: text)
        case .count, .spacing: break
        }
    }

    private func title(_ text: String) -> some View { Text(text).font(.subheadline.weight(.semibold)).accessibilityAddTraits(.isHeader).padding(.top, 4) }

    private func act(_ title: String, _ label: String? = nil, _ action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(Pill(look: .plain)).accessibilityLabel(label ?? title)
    }

    private func line(_ axis: WoodAxis, _ names: [String]) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(zip(AlignTo.entries, names)), id: \.1) { to, name in
                Button(name) { wood.model.align(axis: axis, to: to) }.frame(maxWidth: .infinity, minHeight: 44).accessibilityLabel("Line up: \(name), \(axis.name)")
            }
            Button("Even") { wood.model.spread(axis: axis) }.frame(maxWidth: .infinity, minHeight: 44).disabled(part.count < 3).accessibilityLabel("Even gaps along \(axis.name)")
        }
        .font(.subheadline).lineLimit(1).minimumScaleFactor(0.7).dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func number(_ label: String, _ field: Field) -> some View {
        let value: Binding<String> = switch field {
        case .count: $count
        case .spacing: $spacing
        default: Binding { typed[field] ?? "" } set: { typed[field] = $0 }
        }
        return NumberField(label: label, value: value, typing: typing == field).focused($typing, equals: field)
    }
}

private struct NumberField: View {
    let label: String
    let value: Binding<String>
    let typing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).secondary().lineLimit(1).accessibilityHidden(true)
            TextField(label, text: value).keyboardType(.numbersAndPunctuation).submitLabel(.done)
                .padding(.horizontal, T.shared.space3.pt).frame(minHeight: 44)
                .background(Color(token: T.shared.bgPrimary), in: .rect(cornerRadius: T.shared.radiusMd.pt))
                .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: typing ? T.shared.accentPrimary : T.shared.borderStrong)) }
                .accessibilityLabel(label)
        }
    }
}

/// What a store sells.
private struct Shelf: View {
    let wood: WoodStore
    let onAdded: () -> Void
    @State private var kind = WoodCatalog.shared.kinds[0].id

    var body: some View {
        Text("Board library").font(.headline).accessibilityAddTraits(.isHeader)
        Button("Plain board, 24 × 6 × 0.75″") { wood.model.add(type: nil); onAdded() }.buttonStyle(WideButton(primary: false))
        Flow {
            ForEach(WoodCatalog.shared.kinds, id: \.id) { one in
                Button(one.name) { kind = one.id }.buttonStyle(Pill(look: kind == one.id ? .chosen : .outlined)).accessibilityAddTraits(kind == one.id ? .isSelected : [])
            }
        }
        VStack(spacing: 0) {
            ForEach(wood.model.lumber(kind: kind), id: \.id) { type in
                Button { wood.model.add(type: type); onAdded() } label: {
                    HStack {
                        Text(type.name).fontWeight(.semibold)
                        Spacer()
                        Text(type.size).font(.subheadline).secondary()
                    }
                    .frame(minHeight: 48).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityHint("Adds it")
                Divider()
            }
        }
    }
}

private struct CutList: View {
    let wood: WoodStore
    let onLeave: () -> Void
    private var state: WoodState { wood.state }

    var body: some View {
        Text("Cut list").font(.headline).accessibilityAddTraits(.isHeader)
        if state.empty {
            Text("No boards yet. Each one’s cut size and board feet show up here.").secondary()
        } else {
            VStack(spacing: 0) {
                line("Qty", "L × W × T (in)", "Bd ft").fontWeight(.semibold)
                ForEach(Array(state.cuts.enumerated()), id: \.offset) { _, row in Divider(); line("\(row.count)", row.size, row.feet) }
                Divider()
                line("", "Total board feet", state.feet).fontWeight(.semibold)
            }
            Button("Optimize cuts") { onLeave(); wood.model.openCuts() }.buttonStyle(WideButton())
            Button("Export as CSV") { onLeave(); wood.model.exportCsv() }.buttonStyle(Pill(look: .plain))
        }
    }

    private func line(_ count: String, _ size: String, _ feet: String) -> some View {
        HStack {
            Text(count).frame(width: 44, alignment: .leading)
            Text(size).frame(maxWidth: .infinity, alignment: .leading)
            Text(feet)
        }
        .padding(.vertical, T.shared.space2.pt).accessibilityElement(children: .combine)
    }
}

private struct CutPlanView: View {
    let wood: WoodStore
    let plan: CutPlan
    @State private var kerf = ""
    @State private var stock = ""
    @FocusState private var typing: Field?
    private enum Field { case kerf, stock }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                Text("Cut optimization").font(.system(.title2, design: .serif)).accessibilityAddTraits(.isHeader)
                HStack(spacing: T.shared.space2.pt) {
                    NumberField(label: "Saw kerf (in)", value: $kerf, typing: typing == .kerf).focused($typing, equals: .kerf)
                    NumberField(label: "Other stock (in)", value: $stock, typing: typing == .stock).focused($typing, equals: .stock)
                }
                HStack(alignment: .top) {
                    stat("\(plan.pieces)", "stock pieces")
                    stat("\(plan.groups.count)", plan.groups.count == 1 ? "profile" : "profiles")
                    stat(plan.waste, "offcut waste")
                }
                ForEach(plan.warnings, id: \.self) { Text($0).foregroundStyle(Color(token: T.shared.statusError)) }
                ForEach(Array(plan.groups.enumerated()), id: \.offset) { _, group in
                    VStack(alignment: .leading, spacing: T.shared.space1.pt) {
                        HStack { Text(group.name).font(.headline).accessibilityAddTraits(.isHeader); Spacer(); Text(group.line).secondary() }
                        ForEach(Array(zip(group.lengths, group.said).enumerated()), id: \.offset) { _, one in length(one.0).accessibilityElement(children: .ignore).accessibilityLabel(one.1) }
                    }
                }
            }
            .padding(T.shared.space4.pt).padding(.top, T.shared.space3.pt)
        }
        .onAppear { kerf = wood.state.kerf; stock = wood.state.stock }
        .onChange(of: typing) { old, _ in if old != nil { wood.model.cut(kerf: kerf, stock: stock) } }
        // It would be said behind this sheet.
        .overlay(alignment: .bottom) { if let said = wood.state.said { Said(text: said) { wood.model.heard() } } }
    }

    private func stat(_ number: String, _ what: String) -> some View {
        VStack { Text(number).font(.title2.bold()); Text(what).font(.footnote).secondary() }.frame(maxWidth: .infinity).accessibilityElement(children: .combine)
    }

    private func length(_ parts: [CutPart]) -> some View {
        GeometryReader { space in
            HStack(spacing: 0) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    Rectangle().fill(part.piece ? Color(token: 0xFFD4_A574) : Color(token: T.shared.bgTertiary))
                        .overlay { if part.share > 0.1 { Text(part.inches).font(.footnote).lineLimit(1).minimumScaleFactor(0.6).dynamicTypeSize(...DynamicTypeSize.xxLarge) } }
                        .frame(width: space.size.width * part.share).padding(.leading, space.size.width * part.gap)
                }
            }
        }
        .frame(height: 32).background(Color(token: T.shared.textSecondary)).clipShape(.rect(cornerRadius: 4))
    }
}

/// For picking a board that's hard to tap, or without seeing it.
private struct BoardList: View {
    let wood: WoodStore

    var body: some View {
        Text("Boards").font(.headline).accessibilityAddTraits(.isHeader)
        VStack(spacing: 0) {
            ForEach(wood.state.boards, id: \.id) { board in
                Button { wood.model.pick(boardId: board.id) } label: {
                    HStack { Text(board.name); Spacer(); if board.picked { Image(systemName: "checkmark").foregroundStyle(Color(token: T.shared.accentPrimary)) } }
                        .frame(minHeight: 48).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityAddTraits(board.picked ? .isSelected : [])
                Divider()
            }
        }
    }
}
