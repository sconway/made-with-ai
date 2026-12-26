import DecoraitCore
import SwiftUI

/// "Check what we found": a DXF or PDF file's drawing, colored by what each part of it was read as.
struct ImportView: View {
    let state: ImportState
    let importer: ImportModel
    @State private var sizing = false
    @State private var panelHeight: CGFloat = 0

    var body: some View {
        GeometryReader { space in
            let wide = space.size.width >= wideEnough
            VStack(spacing: 0) {
                bar
                status
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        DrawingPaper(state: state, importer: importer)
                        if !wide { panel(most: max(200, space.size.height * 0.5)) }
                    }
                    if wide { panel(most: nil).frame(width: 340) }
                }
            }
        }
        .background(Color(token: T.shared.bgPrimary))
        .overlay {
            if state.busy {
                HStack(spacing: T.shared.space3.pt) { ProgressView(); Text("Making the floor plan…") }
                    .padding(T.shared.space4.pt).background(Color(token: T.shared.bgPrimary), in: .rect(cornerRadius: T.shared.radiusMd.pt)).shadow(radius: 4)
            }
        }
        .sheet(isPresented: $sizing) { SizeOf(state: state, importer: importer).presentationDetents([.medium]) }
    }

    private var bar: some View {
        HStack(spacing: T.shared.space2.pt) {
            VStack(alignment: .leading) {
                Text("Check what we found").font(.headline).accessibilityAddTraits(.isHeader)
                Text(state.file).font(.caption).secondary().truncationMode(.middle)
            }
            .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            if let size = state.size {
                Button(size) { sizing = true }.buttonStyle(Pill(look: .plain)).accessibilityLabel("Plan size: \(size). Change it")
            }
            Button { importer.cancel() } label: { Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(.rect) }
                .foregroundStyle(Color(token: T.shared.textPrimary)).accessibilityLabel("Cancel import")
        }
        .padding(.leading, T.shared.space4.pt)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: T.shared.space1.pt) {
            HStack(spacing: T.shared.space2.pt) {
                if state.check == .busy { ProgressView() }
                Text(state.status).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                    .foregroundStyle(Color(token: state.check == .unavailable ? T.shared.statusWarning : T.shared.textPrimary))
                    .onChange(of: state.status, initial: true) { AccessibilityNotification.Announcement(state.status).post() }
                if state.unsure { Button("Show me") { importer.walk() }.buttonStyle(Pill(look: .outlined)) }
            }
            if let warning = state.sizeWarning {
                HStack {
                    Text(warning).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                    Button("Set the size") { sizing = true }.buttonStyle(Pill(look: .plain))
                }
                .padding(.leading, T.shared.space3.pt).background(Color(token: T.shared.statusWarningBg), in: .rect(cornerRadius: T.shared.radiusSm.pt))
            }
        }
        .padding(.horizontal, T.shared.space4.pt).padding(.bottom, T.shared.space2.pt)
    }

    /// What was found, or about what's been touched. As tall as it needs to be, up to `most`.
    private func panel(most: CGFloat?) -> some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: T.shared.space2.pt) {
                    if let part = state.part { PartAsked(part: part, importer: importer) }
                    else if let room = state.room { RoomAsked(room: room, importer: importer).id(room.words + (room.name ?? "")) }
                    else { found }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space2.pt)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: most.map { min(panelHeight, $0) })
            if state.part == nil, state.room == nil {
                HStack(spacing: T.shared.space2.pt) {
                    Button("Cancel") { importer.cancel() }.buttonStyle(WideButton(primary: false)).frame(maxWidth: 120)
                    Button("Import layout") { importer.finish() }.buttonStyle(WideButton()).disabled(state.busy)
                }
                .padding(.horizontal, T.shared.space4.pt).padding(.bottom, T.shared.space2.pt)
            }
        }
        .background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
    }

    @ViewBuilder private var found: some View {
        Flow {
            ForEach(state.found, id: \.kind) { f in
                Button { importer.show(kind: f.kind, on: !f.shown) } label: { HStack(spacing: 6) { Dot(kind: f.kind, filled: f.shown); Text(f.label) } }
                    .buttonStyle(Pill(look: f.shown && f.drawn ? .chosen : .outlined)).disabled(!f.drawn)
                    .padding(.vertical, 3)
                    .accessibilityLabel(f.label).accessibilityValue(!f.drawn ? "" : f.shown ? "Shown" : "Hidden")
            }
        }
        Text("Tap anything on the plan to change what it is. Tap a room name to rename it.").font(.footnote).secondary()
    }
}

private struct Dot: View {
    let kind: PartKind
    var filled = true
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 3)
        shape.fill(filled ? Color(token: kind.color) : .clear).overlay { shape.strokeBorder(Color(token: kind.color)) }.frame(width: 12, height: 12)
    }
}

private struct DrawingPaper: View {
    let state: ImportState
    let importer: ImportModel

    var body: some View {
        ZStack {
            Color.white
            PlanSheet(layers: [state.shapes, state.over], scale: state.zoom, origin: CGPoint(x: state.panX, y: state.panY))
            Fingers(
                onTouch: { importer.press(x: $0.x, y: $0.y) }, onMove: { importer.moveTo(x: $0.x, y: $0.y) },
                onLift: { importer.lift(x: $0.x, y: $0.y) }, onTakeBack: { importer.takeBack() },
                onPinch: { importer.pinch(by: $0, x: $1.x + $2.width, y: $1.y + $2.height, dx: $2.width, dy: $2.height) }, onPinched: {}
            )
            .accessibilityElement().accessibilityLabel(state.described).accessibilityAddTraits(.isImage)
        }
        .clipped()
        .onGeometryChange(for: CGSize.self) { $0.size } action: { importer.size(width: $0.width, height: $0.height) }
        .overlay(alignment: .bottomTrailing) {
            HStack(spacing: 0) {
                Button { importer.zoomOut() } label: { Image(systemName: "minus").frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel("Zoom out")
                Button { importer.zoomIn() } label: { Image(systemName: "plus").frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel("Zoom in")
                Button("Fit") { importer.fit() }.buttonStyle(Pill(look: .plain))
            }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(.white.opacity(0.92), in: .rect(cornerRadius: T.shared.radiusMd.pt))
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
            .padding(T.shared.space2.pt)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
    }
}

private struct PartAsked: View {
    let part: PartQuestion
    let importer: ImportModel

    var body: some View {
        HStack {
            Text(part.title).font(.headline).accessibilityAddTraits(.isHeader)
                .onChange(of: ObjectIdentifier(part), initial: true) { AccessibilityNotification.Announcement(part.title).post() }
            Spacer()
            Button("Done") { importer.letGo() }.buttonStyle(Pill(look: .plain))
        }
        if let about = part.about { Text(about).font(.subheadline).secondary() }
        Flow {
            ForEach(importer.kinds, id: \.self) { kind in
                Button { importer.choose(kind: kind) } label: { HStack(spacing: 6) { Dot(kind: kind); Text(importer.name(kind: kind)) } }
                    .buttonStyle(Pill(look: part.kind == kind ? .chosen : .outlined)).padding(.vertical, 3)
                    .accessibilityAddTraits(part.kind == kind ? .isSelected : [])
            }
        }
        if let piece = part.piece {
            Menu {
                ForEach(Array(part.pieces.enumerated()), id: \.offset) { _, room in
                    Section(room.name ?? "") { ForEach(room.pieces, id: \.id) { p in Button(p.name) { importer.choosePiece(id: p.id) } } }
                }
            } label: { HStack { Text(piece.name); Spacer(); Image(systemName: "chevron.up.chevron.down").font(.footnote) }.contentShape(.rect) }
                .menuOrder(.fixed)
                .buttonStyle(WideButton(primary: false))
                .accessibilityLabel("Furniture type").accessibilityValue(piece.name)
        }
        if let becomes = part.becomes { Text(becomes).font(.subheadline).secondary() }
        if let alike = part.alike { Toggle(alike, isOn: Binding { part.changesAlike } set: { importer.changeAlike(on: $0) }).frame(minHeight: 44) }
        if let step = part.step {
            HStack { Text(step).secondary(); Spacer(); Button(part.next ?? "Next") { importer.next() }.buttonStyle(Pill(look: .plain)) }
        }
    }
}

private struct RoomAsked: View {
    let room: RoomQuestion
    let importer: ImportModel
    @State private var typed = ""
    @FocusState private var typing: Bool

    var body: some View {
        if let name = room.name {
            Text("Room name").font(.headline).accessibilityAddTraits(.isHeader)
            TextField("Room name", text: $typed).accessibilityLabel("Room name").submitLabel(.done).focused($typing).onSubmit(save)
                .padding(.horizontal, T.shared.space3.pt).frame(minHeight: 44)
                .background(Color(token: T.shared.bgPrimary), in: .rect(cornerRadius: T.shared.radiusMd.pt))
                .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: typing ? T.shared.accentPrimary : T.shared.borderStrong)) }
                .onAppear { typed = name }
            if let problem = room.problem { Text(problem).font(.subheadline).foregroundStyle(Color(token: T.shared.statusError)) }
            HStack {
                Button("Not a room") { importer.notARoom() }.buttonStyle(Pill(look: .plain))
                Spacer()
                Button("Done", action: save).buttonStyle(Pill(look: .filled))
            }
        } else {
            HStack {
                Text("“\(room.words)”").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Done") { importer.letGo() }.buttonStyle(Pill(look: .plain))
            }
            Button("Use as a room name") { importer.useAsRoom() }.buttonStyle(WideButton(primary: false))
        }
    }

    private func save() { importer.nameRoom(name: String(typed.prefix(60))) }
}

private struct SizeOf: View {
    let state: ImportState
    let importer: ImportModel
    @State private var width = ""
    @State private var depth = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Width (ft)") { TextField("Width", text: $width).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    LabeledContent("Depth (ft)") { TextField("Depth", text: $depth).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                } footer: { Text(state.sizeNote) }
            }
            .navigationTitle("Plan size").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { importer.resize(width: width, depth: depth); dismiss() } }
            }
            .onAppear { width = state.width; depth = state.depth }
        }
    }
}
