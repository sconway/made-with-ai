import DecoraitCore
import PhotosUI
import SwiftUI

/// The saved floor plans, or the one being drawn.
struct PlanView: View {
    let plans: PlanStore
    let renders: RenderStore
    let onSignIn: () -> Void
    @State private var picking = false
    @State private var tracing = false
    @State private var traced: PhotosPickerItem?
    private var state: PlanState { plans.state }

    var body: some View {
        Group {
            if plans.importing.open { ImportView(state: plans.importing, importer: plans.model.importer) }
            else if state.editing, renders.state.open { RoomRenderView(renders: renders) }
            else if state.editing { PlanEditorView(plans: plans, renders: renders) { picking = true } onTrace: { tracing = true } }
            else { SavedPlans(plans: plans, onSignIn: onSignIn) { picking = true } }
        }
        .overlay {
            if let busy = state.busy {
                HStack(spacing: T.shared.space3.pt) { ProgressView(); Text(busy) }
                    .padding(T.shared.space4.pt)
                    .background(Color(token: T.shared.bgPrimary), in: .rect(cornerRadius: T.shared.radiusMd.pt)).shadow(radius: 4)
                    .onAppear { AccessibilityNotification.Announcement(busy).post() }
            }
        }
        // Drawing takes the whole screen.
        .toolbar(state.editing || plans.importing.open ? .hidden : .automatic, for: .tabBar)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.data]) { result in
            guard case let .success(url) = result else { return }
            let allowed = url.startAccessingSecurityScopedResource()
            defer { if allowed { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url) { plans.model.openFile(name: url.lastPathComponent, data: data) } else { plans.model.fileFailed() }
        }
        .photosPicker(isPresented: $tracing, selection: $traced, matching: .images)
        .task(id: traced) {
            guard let item = traced else { return }
            if let data = try? await item.loadTransferable(type: Data.self) { plans.model.addPicture(data: data) } else { plans.model.pictureFailed() }
            traced = nil
        }
        .modifier(Asking(ask: state.ask, file: state.file, said: state.said, onAnswer: { plans.model.answer(words: $0) }, onDismiss: { plans.model.dismiss() }, onShared: { plans.model.shared() }, onHeard: { plans.model.heard() }))
    }
}

/// What the shared code asks, hands over or says.
struct Asking: ViewModifier {
    let ask: PlanAsk?
    let file: String?
    let said: String?
    let onAnswer: (String) -> Void
    let onDismiss: () -> Void
    let onShared: () -> Void
    let onHeard: () -> Void
    @State private var words = ""

    func body(content: Content) -> some View {
        content
            .onChange(of: ask.map(ObjectIdentifier.init), initial: true) { words = ask?.field ?? "" }
            // The buttons answer it, so there's nothing to do as it goes away.
            .alert(ask?.title ?? "", isPresented: Binding { ask != nil } set: { _ in }, presenting: ask) { ask in
                if ask.field != nil { TextField(ask.hint, text: $words).submitLabel(.done) }
                if !ask.tells { Button("Cancel", role: .cancel, action: onDismiss) }
                Button(ask.yes, role: ask.destructive ? .destructive : nil) { onAnswer(String(words.prefix(Int(ask.limit)))) }
            } message: { ask in if let text = ask.text { Text(text) } }
            .sheet(isPresented: Binding { file != nil } set: { if !$0 { onShared() } }) {
                if let file { ReadyFile(url: URL(filePath: file)) }
            }
            .overlay(alignment: .bottom) { if let said { Said(text: said, onHeard: onHeard) } }
    }
}

/// Said for a moment, over whatever's there.
struct Said: View {
    let text: String
    /// Shown a second time, over a sheet, it isn't read out again.
    var reads = true
    let onHeard: () -> Void

    var body: some View {
        Text(text).font(.subheadline).foregroundStyle(.white)
            .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space3.pt)
            .background(.black.opacity(0.85), in: .rect(cornerRadius: T.shared.radiusMd.pt))
            .padding(.horizontal, T.shared.space4.pt).padding(.bottom, 80)
            .allowsHitTesting(false)
            .task(id: text) {
                if reads { AccessibilityNotification.Announcement(text).post() }
                try? await Task.sleep(for: .seconds(text.count > 40 ? 4 : 2.5))
                if !Task.isCancelled { onHeard() }
            }
    }
}

private struct ReadyFile: View {
    let url: URL
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: T.shared.space3.pt) {
            Text("Your file is ready").font(.headline).accessibilityAddTraits(.isHeader)
            Text(url.lastPathComponent).font(.subheadline).secondary()
            ShareLink(item: url) { Text("Share or save it") }.buttonStyle(WideButton())
            Button("Done") { dismiss() }.buttonStyle(WideButton(primary: false))
        }
        .padding(T.shared.space4.pt)
        .presentationDetents([.height(260), .medium])
    }
}

// MARK: - The list

private struct SavedPlans: View {
    let plans: PlanStore
    let onSignIn: () -> Void
    let onOpenFile: () -> Void
    private var state: PlanState { plans.state }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                Text("Floor plans").font(.system(.largeTitle, design: .serif)).accessibilityAddTraits(.isHeader)
                if state.signedIn {
                    if let name = state.working {
                        Button("Continue “\(name)”\(state.unsaved ? " (not saved)" : "")") { plans.model.carryOn() }.buttonStyle(WideButton())
                    }
                    Button("New floor plan") { plans.model.doNew() }.buttonStyle(WideButton(primary: state.working == nil))
                    Button("Open a layout, DXF or PDF file", action: onOpenFile).buttonStyle(Pill(look: .plain))
                }
                if let saved = state.saved, !saved.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: T.shared.space3.pt)], spacing: T.shared.space3.pt) {
                        ForEach(saved, id: \.id) { PlanCardView(plan: $0, plans: plans) }
                    }
                } else if state.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(T.shared.space6.pt)
                } else {
                    VStack(spacing: T.shared.space3.pt) {
                        Text(state.listTitle).font(.headline)
                        Text(state.listText).secondary()
                        if !state.signedIn { Button("Sign in", action: onSignIn).buttonStyle(WideButton()) }
                        else if state.failed { Button("Try again") { plans.model.refresh() }.buttonStyle(WideButton()) }
                    }
                    .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, T.shared.space6.pt)
                }
            }
            .padding(T.shared.space4.pt)
        }
        .background(Color(token: T.shared.bgPrimary))
        .task(id: state.signedIn) { plans.model.refresh() }
    }
}

private struct PlanCardView: View {
    let plan: SavedPlan
    let plans: PlanStore

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        VStack(alignment: .leading, spacing: 0) {
            Button { plans.model.open(planId: plan.id) } label: {
                Preview(path: plan.preview)
                    .aspectRatio(4 / 3, contentMode: .fit)
                    .overlay { if plans.state.openingId == plan.id { ProgressView() } }
                    .contentShape(.rect)
            }
            .buttonStyle(.plain).disabled(plans.state.openingId != nil)
            .accessibilityLabel("Open \(plan.name)")
            HStack(spacing: 0) {
                VStack(alignment: .leading) {
                    Text(plan.name).font(.headline).lineLimit(1)
                    if let line = plan.line { Text(line).font(.subheadline).secondary().lineLimit(1) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Menu {
                    Button("Delete", systemImage: "trash", role: .destructive) { plans.model.delete(planId: plan.id) }
                } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(.rect) }
                    .accessibilityLabel("More for \(plan.name)")
            }
            .padding(.leading, T.shared.space3.pt).padding(.vertical, T.shared.space1.pt)
        }
        .background(Color(token: T.shared.bgSecondary))
        .clipShape(shape)
        .overlay { shape.strokeBorder(Color(token: T.shared.borderSubtle)) }
    }

    /// The whole plan, on paper.
    private struct Preview: View {
        let path: String?
        @State private var image: UIImage?
        var body: some View {
            Color.white
                .overlay { if let image { Image(uiImage: image).resizable().scaledToFit().padding(T.shared.space2.pt) } }
                .task(id: path) { image = await PictureFile.read(path, maxEdge: 480) }
        }
    }
}

// MARK: - The editor

/// The narrowest a side-by-side layout needs.
let wideEnough: CGFloat = 720

private struct PlanEditorView: View {
    let plans: PlanStore
    let renders: RenderStore
    let onOpenFile: () -> Void
    let onTrace: () -> Void
    @State private var sheet: Extra?
    @State private var panelHeight: CGFloat = 0
    private var state: PlanState { plans.state }
    private enum Extra: Identifiable { case options, furniture; var id: Self { self } }

    var body: some View {
        GeometryReader { space in
            let flat = state.scene == nil
            let wide = space.size.width >= wideEnough
            VStack(spacing: 0) {
                bar
                if flat { tools }
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        Paper(plans: plans) { renders.model.open() }
                        if !wide, flat {
                            ScrollView { PartPanel(plans: plans) { sheet = .furniture }.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 } }
                                .scrollBounceBehavior(.basedOnSize)
                                .frame(height: min(panelHeight, max(120, space.size.height * 0.36)))
                                .background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
                        }
                    }
                    if wide, flat {
                        VStack(spacing: 0) {
                            ScrollView { PartPanel(plans: plans, onFurniture: nil).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 } }
                                .scrollBounceBehavior(.basedOnSize).frame(height: min(panelHeight, space.size.height * 0.45))
                            Divider()
                            FurniturePicker(plans: plans) {}
                        }
                        .frame(width: 320).background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
                    }
                }
            }
        }
        .background(Color(token: T.shared.bgPrimary))
        .sheet(item: $sheet) { extra in
            switch extra {
            case .options: PlanOptions(plans: plans).presentationDetents([.medium, .large])
            case .furniture: FurniturePicker(plans: plans) { sheet = nil }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
            }
        }
        .sheet(isPresented: Binding { state.feng != nil } set: { if !$0 { plans.model.closeFeng() } }) {
            if let feng = state.feng { PlanFengView(feng: feng, plans: plans).presentationDragIndicator(.visible) }
        }
    }

    private var bar: some View {
        HStack(spacing: 0) {
            icon("chevron.left", "Back to your floor plans") { plans.model.close() }
            Text(state.title + (state.unsaved ? " •" : "")).font(.headline).lineLimit(1)
                .accessibilityLabel(state.title + (state.unsaved ? ", not saved" : "")).accessibilityAddTraits(.isHeader)
                .frame(maxWidth: .infinity, alignment: .leading)
            icon("arrow.uturn.backward", "Undo") { plans.model.undo() }.disabled(!state.canUndo).opacity(state.canUndo ? 1 : 0.35)
            icon("arrow.uturn.forward", "Redo") { plans.model.redo() }.disabled(!state.canRedo).opacity(state.canRedo ? 1 : 0.35)
            Button("Save") { plans.model.save() }.buttonStyle(Pill(look: .plain)).disabled(state.blank || state.busy != nil)
            Menu {
                Section {
                    Button("Render a room", systemImage: "cube") { renders.model.open() }.disabled(state.empty)
                    Button("Feng shui analysis", systemImage: "leaf") { plans.model.fengShui() }.disabled(state.empty)
                    Button("Trace a picture", systemImage: "photo", action: onTrace)
                }
                Section {
                    Button("Export as PNG", systemImage: "square.and.arrow.up") { plans.model.exportPng() }.disabled(state.empty)
                    Button("Export as SVG", systemImage: "square.and.arrow.up") { plans.model.exportSvg() }.disabled(state.empty)
                    Button("Save layout as file", systemImage: "doc") { plans.model.exportFile() }.disabled(state.blank)
                    Button("Open a layout, DXF or PDF", systemImage: "folder", action: onOpenFile)
                }
                Section {
                    Button("Select all") { plans.model.selectAll() }.disabled(state.empty)
                    Button("Paste") { plans.model.paste() }.disabled(!state.canPaste)
                    Button("Options", systemImage: "slider.horizontal.3") { sheet = .options }
                    Button("Clear", systemImage: "trash", role: .destructive) { plans.model.clearAll() }.disabled(state.empty)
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
                ForEach(PlanTool.entries, id: \.self) { tool in
                    let locked = state.locked(tool: tool)
                    Button { plans.model.use(tool: tool) } label: {
                        HStack(spacing: 4) { Text(tool.label); if locked { Image(systemName: "lock.fill").font(.caption) } }
                    }
                    .buttonStyle(Pill(look: state.tool == tool ? .chosen : .outlined))
                    .accessibilityLabel(locked ? "\(tool.label), needs a subscription" : tool.label)
                    .accessibilityAddTraits(state.tool == tool ? .isSelected : [])
                }
            }
            .padding(.horizontal, T.shared.space3.pt).padding(.vertical, T.shared.space1.pt)
        }
        .scrollIndicators(.hidden)
    }
}

private struct Paper: View {
    let plans: PlanStore
    let onRender: () -> Void
    @State private var pictures: [String: UIImage] = [:]
    private var state: PlanState { plans.state }

    var body: some View {
        ZStack {
            Color.white
            if let scene = state.scene { WorkshopView(view: scene) }
            else { PlanSheet(layers: [state.back, state.base, state.over], scale: state.zoom, origin: CGPoint(x: state.panX, y: state.panY), pictures: pictures) }
            Fingers(
                onTouch: { plans.model.press(x: $0.x, y: $0.y) }, onMove: { plans.model.moveTo(x: $0.x, y: $0.y) },
                onLift: { plans.model.lift(x: $0.x, y: $0.y) }, onTakeBack: { plans.model.takeBack() },
                onPinch: { plans.model.pinch(by: $0, x: $1.x + $2.width, y: $1.y + $2.height, dx: $2.width, dy: $2.height) }, onPinched: {}
            )
            .accessibilityElement().accessibilityLabel(state.described).accessibilityAddTraits(.isImage)
        }
        .clipped()
        .onGeometryChange(for: CGSize.self) { $0.size } action: { plans.model.size(width: $0.width, height: $0.height) }
        .overlay(alignment: .topLeading) {
            if !blank, !state.hint.isEmpty { Text(state.hint).font(.footnote).secondary().padding(4).background(.white.opacity(0.8)).frame(maxWidth: 280, alignment: .leading).padding(4).allowsHitTesting(false).dynamicTypeSize(...DynamicTypeSize.xxxLarge) } // or it hides the plan
        }
        .overlay {
            if blank {
                VStack(spacing: T.shared.space1.pt) {
                    Text("Start drawing, or trace a picture of a plan").font(.headline)
                    Text(state.hint).font(.subheadline).secondary()
                }
                .multilineTextAlignment(.center).padding(T.shared.space6.pt).allowsHitTesting(false)
            }
        }
        .overlay(alignment: .bottomLeading) {
            VStack(alignment: .leading, spacing: 0) {
                if state.walking {
                    Button("Render this view", systemImage: "camera", action: onRender).buttonStyle(Pill(look: .filled))
                        .padding([.leading, .bottom], T.shared.space2.pt).dynamicTypeSize(...DynamicTypeSize.accessibility1)
                }
                if state.marked {
                    Button("See this view", systemImage: "eye") { plans.model.walk(still: UIAccessibility.isReduceMotionEnabled) }.buttonStyle(Pill(look: .filled))
                        .padding(.leading, T.shared.space2.pt).dynamicTypeSize(...DynamicTypeSize.accessibility1)
                }
                if state.scene != nil, state.canWalk { walking }
                HStack(spacing: 0) { FloorsMenu(plans: plans); solid }
            }
        }
        .overlay(alignment: .bottomTrailing) {
            HStack(spacing: 0) {
                if state.drawing { Button("Done") { plans.model.stopDrawing() }.buttonStyle(Pill(look: .plain)) }
                Button { plans.model.zoomOut() } label: { Image(systemName: state.walking ? "arrow.down" : "minus").frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel(state.walking ? "Step back" : "Zoom out")
                Button { plans.model.zoomIn() } label: { Image(systemName: state.walking ? "arrow.up" : "plus").frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel(state.walking ? "Step forward" : "Zoom in")
                if !state.walking { Button("Fit") { plans.model.fit() }.buttonStyle(Pill(look: .plain)) }
            }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(.white.opacity(0.92), in: .rect(cornerRadius: T.shared.radiusMd.pt))
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
            .padding(T.shared.space2.pt)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
        .task(id: state.base.traced) { pictures = await state.base.traced.pictures() }
    }

    private var blank: Bool { state.empty && !state.drawing && state.scene == nil }

    /// Into the floor at eye level and back out, and which room to stand in.
    private var walking: some View {
        HStack(spacing: T.shared.space2.pt) {
            Button { if state.walking { plans.model.leaveWalk() } else { plans.model.walk(still: UIAccessibility.isReduceMotionEnabled) } } label: {
                Text(state.walking ? "View from above" : "Walk through").font(.body.weight(.medium)).padding(.horizontal, T.shared.space3.pt).frame(minHeight: 44).contentShape(.rect)
            }
            .modifier(OnPaper())
            if state.walking {
                Menu {
                    Picker("Room", selection: Binding { state.walkRoom ?? "" } set: { plans.model.walkTo(key: $0) }) { ForEach(state.walkRooms, id: \.key) { Text($0.name).tag($0.key) } }
                        .pickerStyle(.inline).labelsHidden()
                } label: {
                    Label(state.walkLabel, systemImage: "door.left.hand.open").font(.body).lineLimit(1)
                        .padding(.horizontal, T.shared.space2.pt).frame(minHeight: 44).frame(maxWidth: 180).fixedSize(horizontal: true, vertical: false).contentShape(.rect)
                }
                .menuOrder(.fixed).accessibilityLabel("Room: \(state.walkLabel)")
                .modifier(OnPaper())
            }
        }
        .padding(.leading, T.shared.space2.pt)
    }

    /// To the floor in 3D, and back.
    private var solid: some View {
        let shown = state.scene != nil
        return Button { if shown { plans.model.close3d() } else { plans.model.open3d() } } label: {
            Text(shown ? "Plan" : "3D").font(.body.weight(.medium)).padding(.horizontal, T.shared.space3.pt).frame(minWidth: 44, minHeight: 44).contentShape(.rect)
        }
        .accessibilityLabel(shown ? "Back to the plan" : "3D view")
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .background(.white.opacity(0.92), in: .rect(cornerRadius: T.shared.radiusMd.pt))
        .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

/// A control lying on the plan.
private struct OnPaper: ViewModifier {
    func body(content: Content) -> some View {
        content.foregroundStyle(Color(token: T.shared.textPrimary))
            .background(.white.opacity(0.92), in: .rect(cornerRadius: T.shared.radiusMd.pt))
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

/// Which floor is on screen, and the others.
private struct FloorsMenu: View {
    let plans: PlanStore
    private var state: PlanState { plans.state }

    var body: some View {
        Menu {
            if state.severalFloors {
                Picker("Floor", selection: Binding { state.allFloors ? "" : state.floors.first { $0.shown }?.id ?? "" } set: { if $0.isEmpty { plans.model.showAllFloors() } else { plans.model.showFloor(id: $0) } }) {
                    if state.scene != nil, !state.walking { Text("All floors").tag("") }
                    ForEach(state.floors, id: \.id) { Text($0.name).tag($0.id) }
                }
                .pickerStyle(.inline).labelsHidden()
            }
            Section {
                Button("Add a floor above", systemImage: "plus") { plans.model.addFloor(above: true) }
                Button("Add a basement", systemImage: "plus") { plans.model.addFloor(above: false) }
                Toggle("Start with the outside walls", isOn: Binding { state.copiesOutside } set: { plans.model.doCopyOutside(on: $0) })
            }
            if state.severalFloors, !state.allFloors {
                Section {
                    if state.scene == nil { Toggle(state.underLabel, isOn: Binding { state.showsUnder } set: { plans.model.showUnder(on: $0) }) }
                    Button("Rename \(state.floorLabel)", systemImage: "pencil") { plans.model.renameFloor() }
                    Button("Delete \(state.floorLabel)", systemImage: "trash", role: .destructive) { plans.model.deleteFloor() }
                }
            }
        } label: {
            Label(state.shownLabel, systemImage: "square.3.layers.3d").font(.body).lineLimit(1)
                .padding(.horizontal, T.shared.space2.pt).frame(minHeight: 44).frame(maxWidth: 160).fixedSize(horizontal: true, vertical: false).contentShape(.rect)
        }
        .menuOrder(.fixed)
        .accessibilityLabel(state.severalFloors ? "Floors: \(state.shownLabel)" : "Floors")
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .background(.white.opacity(0.92), in: .rect(cornerRadius: T.shared.radiusMd.pt))
        .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
        .padding(T.shared.space2.pt)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

/// What's picked and what can be done with it, or how to add furniture.
private struct PartPanel: View {
    let plans: PlanStore
    let onFurniture: (() -> Void)?
    private var state: PlanState { plans.state }

    var body: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            if let part = state.picked {
                HStack {
                    Text(part.title).font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                        .onChange(of: part.title, initial: true) { AccessibilityNotification.Announcement("\(part.title) selected").post() }
                    Spacer()
                    Button("Done") { plans.model.letGo() }.buttonStyle(Pill(look: .plain))
                }
                if let door = part.door { DoorType(name: "Type", kind: door) { plans.model.turnInto(kind: $0) } }
                if part.width != nil { Sizes(part: part, unit: state.unit, plans: plans).id(part.id) }
                Flow { actions(part) }
                if let opacity = part.opacity?.doubleValue { picture(part, opacity) }
            } else {
                if let door = state.doorToPlace { DoorType(name: "New door", kind: door) { plans.model.placeDoors(kind: $0) } }
                if let room = state.room {
                    // The buttons go under a long name, or one in large text.
                    ViewThatFits(in: .horizontal) {
                        HStack { Text(room).font(.headline).lineLimit(1); Spacer(); roomActions }
                        VStack(alignment: .leading) { Text(room).font(.headline); Flow { roomActions } }
                    }
                }
                if let finish = state.finish { Finishes(finish: finish, pictures: state.floorPictures, plans: plans) }
                if let onFurniture { Button("Add furniture", action: onFurniture).buttonStyle(WideButton(primary: false)) }
                else if state.room == nil && state.doorToPlace == nil { Text("Nothing is selected.").secondary().padding(.vertical, T.shared.space2.pt) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space2.pt)
    }

    @ViewBuilder private var roomActions: some View {
        if state.canStand { Button("Stand here") { plans.model.standHere() }.buttonStyle(Pill(look: .plain)) }
        Button("Name room") { plans.model.nameRoom() }.buttonStyle(Pill(look: .plain))
    }

    @ViewBuilder private func actions(_ part: PickedPart) -> some View {
        if part.turns {
            act("↺ 45°", "Rotate 45 degrees left") { plans.model.turn(degrees: -45) }
            act("↻ 45°", "Rotate 45 degrees right") { plans.model.turn(degrees: 45) }
        }
        if let reverse = part.reverse { act(reverse) { plans.model.reverseDoor() } }
        if part.inverts { act("Invert swing") { plans.model.invertDoor() } }
        if let down = part.stairsDown?.boolValue { act(down ? "Make them go up" : "Make them go down") { plans.model.flipStairs() } }
        if part.isLabel { act("Edit text") { plans.model.renameLabel() } }
        if part.copies {
            act("Duplicate") { plans.model.duplicate() }
            act("Copy") { plans.model.doCopy() }
        }
        if part.turns { act("Mirror") { plans.model.mirror() } }
        if part.detaches { act("Detach") { plans.model.detach() } }
        if let snap = part.snapLabel {
            act(snap) { plans.model.snapToPicture() }
            act("Center", "Center the picture") { plans.model.centerPicture() }
        }
        Button("Delete", role: .destructive) { plans.model.deletePicked() }.frame(minHeight: 44).padding(.horizontal, T.shared.space2.pt).foregroundStyle(Color(token: T.shared.statusError))
    }

    private func act(_ title: String, _ label: String? = nil, _ action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(Pill(look: .plain)).accessibilityLabel(label ?? title)
    }

    @ViewBuilder private func picture(_ part: PickedPart, _ opacity: Double) -> some View {
        if part.unseen { Text("This phone can’t show this picture. It’s kept in the plan.").secondary() }
        Text("Opacity \(Int((opacity * 100).rounded()))%").font(.subheadline)
        Slider(value: Binding { opacity } set: { plans.model.fade(opacity: $0) }).accessibilityLabel("Opacity")
        Text("Drag a corner until the picture’s rooms are the right size, turn on snapping, then trace the walls with the Wall tool.").font(.subheadline).secondary()
    }
}

/// The floor and wall color of the room that was tapped.
private struct Finishes: View {
    let finish: RoomFinish
    let pictures: [String: String]
    let plans: PlanStore
    private let corner = T.shared.radiusSm.pt

    var body: some View {
        Text(finish.floorLabel).font(.subheadline)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 0) {
                none("No floor picked", finish.floor == nil) { plans.model.pickFloor(id: nil) }
                ForEach(PlanCatalog.shared.floors, id: \.id) { floor in
                    swatch(floor.name, floor.id == finish.floor?.id) { plans.model.pickFloor(id: floor.id) } look: {
                        if let picture = pictures[floor.id] { RoomPicture(path: picture, maxEdge: 96) } else { Color(hex: floor.color) }
                    }
                }
            }
        }
        Text(finish.wallLabel).font(.subheadline)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 0) {
                none("No wall color picked", finish.wall == nil) { plans.model.pickWalls(id: nil) }
                ForEach(PlanCatalog.shared.paints, id: \.id) { paint in
                    swatch(paint.name, paint.id == finish.wall?.id) { plans.model.pickWalls(id: paint.id) } look: { Color(hex: paint.color) }
                }
            }
        }
        HStack {
            ColorPicker("Your own color", selection: Binding { Color(hex: finish.wall?.color ?? "#a3b18f") } set: { if let hex = $0.hex { plans.model.pickWalls(id: hex) } }, supportsOpacity: false)
                .fixedSize()
            Spacer()
            Button("Use in every room") { plans.model.finishEveryRoom() }.buttonStyle(Pill(look: .plain)).disabled(!finish.any)
        }
    }

    private func none(_ name: String, _ on: Bool, _ pick: @escaping () -> Void) -> some View {
        swatch(name, on, pick) {
            Color.white.overlay { GeometryReader { box in Path { $0.move(to: CGPoint(x: 0, y: box.size.height)); $0.addLine(to: CGPoint(x: box.size.width, y: 0)) }.stroke(Color(token: T.shared.statusError), lineWidth: 2) } }
        }
    }

    private func swatch(_ name: String, _ on: Bool, _ pick: @escaping () -> Void, @ViewBuilder look: () -> some View) -> some View {
        Button(action: pick) {
            look().clipShape(.rect(cornerRadius: corner))
                .overlay { RoundedRectangle(cornerRadius: corner).stroke(Color(token: T.shared.borderPrimary)) }
                .padding(5)
                .overlay { if on { RoundedRectangle(cornerRadius: corner + 4).strokeBorder(Color(token: T.shared.accentPrimary), lineWidth: 3) } }
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name).accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// What kind of door it is, and the others it can be.
private struct DoorType: View {
    let name: String
    let kind: DoorKind
    let pick: (DoorKind) -> Void
    private var label: String { name == "Type" ? "Door type" : name }

    var body: some View {
        Menu {
            Picker(label, selection: Binding { kind } set: { pick($0) }) {
                ForEach(DoorKind.entries, id: \.self) { Text($0.choice).tag($0) }
            }
            .pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 4) { Text("\(name): \(kind.choice)"); Image(systemName: "chevron.up.chevron.down").font(.caption) }
                .frame(minHeight: 44).contentShape(.rect)
        }
        .menuOrder(.fixed)
        .accessibilityLabel(label).accessibilityValue(kind.choice)
        .foregroundStyle(Color(token: T.shared.accentPrimary))
    }
}

private struct Sizes: View {
    let part: PickedPart
    let unit: PlanUnit
    let plans: PlanStore
    @State private var width = ""
    @State private var depth = ""
    @State private var turn = ""
    @State private var tall = ""
    @State private var sill = ""
    @FocusState private var typing: Field?
    private enum Field { case width, depth, turn, tall, sill }

    var body: some View {
        let short = unit == .feet ? "ft" : "m"
        HStack(spacing: T.shared.space2.pt) {
            number("Width (\(short))", $width, .width)
            if part.depth != nil { number("Depth (\(short))", $depth, .depth) }
            if part.rotation != nil { number("Angle (°)", $turn, .turn) }
            if part.tall != nil { number("Height", $tall, .tall) }
            if part.sill != nil { number("Off floor", $sill, .sill) }
        }
        .onChange(of: part, initial: true) { show(part) }
        .onChange(of: typing) { old, _ in if old != nil, let now = plans.model.finishTyping(), now.id == part.id { show(now) } }
        .toolbar { ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { typing = nil } } }
    }

    private func show(_ part: PickedPart) {
        width = part.width ?? ""
        depth = part.depth ?? ""
        turn = part.rotation ?? ""
        tall = part.tall ?? ""
        sill = part.sill ?? ""
    }

    /// Only what's typed is sent on, not what the boxes are given to show.
    private func typed(_ value: Binding<String>) -> Binding<String> {
        Binding { value.wrappedValue } set: { new in
            guard new != value.wrappedValue else { return }
            value.wrappedValue = new
            plans.model.typing(id: part.id, width: width, depth: part.depth == nil ? nil : depth, rotation: part.rotation == nil ? nil : turn, tall: part.tall == nil ? nil : tall, sill: part.sill == nil ? nil : sill)
        }
    }

    private func number(_ label: String, _ value: Binding<String>, _ field: Field) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).secondary().lineLimit(1).accessibilityHidden(true)
            TextField(label, text: typed(value)).keyboardType(.numbersAndPunctuation).submitLabel(.done).focused($typing, equals: field)
                .padding(.horizontal, T.shared.space3.pt).frame(minHeight: 44)
                .background(Color(token: T.shared.bgPrimary), in: .rect(cornerRadius: T.shared.radiusMd.pt))
                .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: typing == field ? T.shared.accentPrimary : T.shared.borderStrong)) }
                .accessibilityLabel(label)
        }
    }
}

/// Side by side, going on to the next line when there's no more room.
struct Flow: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let rows = place(subviews, in: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? rows.map(\.maxX).max() ?? 0, height: rows.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        for (view, spot) in zip(subviews, place(subviews, in: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + spot.minX, y: bounds.minY + spot.minY), proposal: ProposedViewSize(spot.size))
        }
    }

    private func place(_ views: Subviews, in width: CGFloat) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0
        return views.map { view in
            var size = view.sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            if x > 0, x + size.width > width { x = 0; y += tall; tall = 0 }
            defer { x += size.width + 4; tall = max(tall, size.height) }
            return CGRect(origin: CGPoint(x: x, y: y), size: size)
        }
    }
}

private struct FurniturePicker: View {
    let plans: PlanStore
    let onAdded: () -> Void
    @State private var category = PlanCatalog.shared.categories[0]

    var body: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            Text("Furniture").font(.headline).accessibilityAddTraits(.isHeader).padding(.horizontal, T.shared.space4.pt)
            ScrollView(.horizontal) {
                HStack(spacing: T.shared.space2.pt) {
                    ForEach(PlanCatalog.shared.categories, id: \.self) { one in
                        Button(plans.model.categoryName(category: one)) { category = one }.buttonStyle(Pill(look: category == one ? .chosen : .outlined))
                            .accessibilityAddTraits(category == one ? .isSelected : [])
                    }
                }
                .padding(.horizontal, T.shared.space4.pt).padding(.vertical, 2)
            }
            .scrollIndicators(.hidden)
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: T.shared.space2.pt)], spacing: T.shared.space2.pt) {
                    ForEach(plans.model.furniture(category: category), id: \.id) { piece in
                        Button { plans.model.add(piece: piece); onAdded() } label: {
                            VStack(spacing: 4) {
                                PlanPreview(drawing: plans.model.drawing(piece: piece)).aspectRatio(1.4, contentMode: .fit)
                                Text(piece.name).font(.footnote).foregroundStyle(Color(token: T.shared.textPrimary)).lineLimit(2).multilineTextAlignment(.center)
                            }
                            .padding(T.shared.space2.pt)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .background(.white, in: .rect(cornerRadius: T.shared.radiusMd.pt))
                            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
                        }
                        .buttonStyle(.plain).accessibilityLabel(piece.name).accessibilityHint("Adds it to the plan")
                    }
                }
                .padding(.horizontal, T.shared.space4.pt).padding(.bottom, T.shared.space4.pt)
            }
        }
        .padding(.top, T.shared.space5.pt)
        .background(Color(token: T.shared.bgPrimary))
    }
}

private struct PlanOptions: View {
    let plans: PlanStore
    @Environment(\.dismiss) private var dismiss
    @State private var ceiling = ""
    @FocusState private var typing: Bool
    private var state: PlanState { plans.state }

    var body: some View {
        NavigationStack {
            Form {
                Toggle("Show grid", isOn: Binding { state.grid } set: { plans.model.showGrid(on: $0) })
                Toggle("Show dimensions", isOn: Binding { state.dimensions } set: { plans.model.showDimensions(on: $0) })
                Toggle("Snap to grid, corners and walls", isOn: Binding { state.snaps } set: { plans.model.snap(on: $0) })
                if state.snaps { slide("Snap distance", state.snapReach, "\(state.snapReach)", 4...24) { plans.model.snapReach(points: $0) } }
                slide("Wall thickness", state.wall, state.wallLabel, 6...24) { plans.model.wallThickness(halfInches: $0) }
                HStack {
                    Text(state.ceilingLabel).accessibilityHidden(true)
                    // Empty is the usual, shown faintly.
                    TextField(state.ceilingLabel, text: typed, prompt: Text(state.usualCeiling))
                        .multilineTextAlignment(.trailing).keyboardType(.numbersAndPunctuation).submitLabel(.done).focused($typing).frame(minWidth: 90, minHeight: 44)
                        .accessibilityLabel(state.ceilingLabel)
                }
                .onChange(of: state.ceiling, initial: true) { ceiling = state.ceiling }
                .onChange(of: typing) { if !typing { finish() } }
                Picker("Units", selection: Binding { state.unit } set: { plans.model.measure(unit: $0) }) {
                    ForEach(PlanUnit.entries, id: \.self) { Text($0.label).tag($0) }
                }
                Toggle("Include dimensions in exports", isOn: Binding { state.withDimensions } set: { plans.model.withDimensions(on: $0) })
            }
            .navigationTitle("Options").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }
        // The sheet covers what's said behind it.
        .overlay(alignment: .bottom) { if let said = state.said { Said(text: said, reads: false) { plans.model.heard() } } }
        .onDisappear { finish() }
    }

    private var typed: Binding<String> {
        Binding { ceiling } set: { new in
            guard new != ceiling else { return }
            ceiling = new
            plans.model.typingCeiling(text: new)
        }
    }

    private func finish() {
        _ = plans.model.finishTyping()
        ceiling = plans.model.current().ceiling
    }

    private func slide(_ title: String, _ at: Int32, _ says: String, _ range: ClosedRange<Double>, _ set: @escaping (Int32) -> Void) -> some View {
        VStack(alignment: .leading) {
            Text("\(title): \(says)").accessibilityHidden(true)
            Slider(value: Binding { Double(at) } set: { set(Int32($0.rounded())) }, in: range).accessibilityLabel(title).accessibilityValue(says)
        }
    }
}

private struct PlanFengView: View {
    let feng: PlanFeng
    let plans: PlanStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                Text("Feng shui analysis").font(.system(.title2, design: .serif)).accessibilityAddTraits(.isHeader)
                HStack(spacing: T.shared.space4.pt) {
                    Text("\(feng.score)/10").font(.title.bold()).foregroundStyle(ink(feng.score)).fixedSize()
                    Text(feng.summary)
                }
                if let better = feng.better, let score = feng.betterScore?.int32Value {
                    HStack(alignment: .top, spacing: T.shared.space3.pt) {
                        side("Current layout", feng.now, feng.score)
                        side("Suggested layout", better, score)
                    }
                    Button("Apply suggested layout") { plans.model.applyBetter() }.buttonStyle(WideButton())
                }
                if !feng.tips.isEmpty { Text("Recommendations").font(.headline).accessibilityAddTraits(.isHeader) }
                ForEach(Array(feng.tips.enumerated()), id: \.offset) { _, tip in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(tip.name) · \(tip.priority) priority").font(.headline)
                        Text(tip.principle).font(.subheadline).foregroundStyle(Color(token: T.shared.textAccent))
                        Text(tip.text)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(T.shared.space3.pt)
                    .background(Color(token: T.shared.bgSecondary), in: .rect(cornerRadius: T.shared.radiusMd.pt))
                    .accessibilityElement(children: .combine)
                }
                if let nothing = feng.nothing { Text(nothing) }
            }
            .padding(T.shared.space4.pt).padding(.top, T.shared.space3.pt)
        }
    }

    private func ink(_ score: Int32) -> Color { Color(token: score >= 7 ? T.shared.statusSuccess : score >= 4 ? T.shared.statusWarning : T.shared.statusError) }

    private func side(_ title: String, _ drawing: PlanDrawing, _ score: Int32) -> some View {
        VStack {
            Text(title).font(.subheadline.weight(.semibold)).multilineTextAlignment(.center)
            PlanPreview(drawing: drawing).aspectRatio(1, contentMode: .fit).background(.white).border(Color(token: T.shared.borderSubtle))
            Text("\(score)/10").font(.headline).foregroundStyle(ink(score))
        }
        .frame(maxWidth: .infinity).accessibilityElement(children: .combine)
    }
}
