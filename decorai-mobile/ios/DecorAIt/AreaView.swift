import DecoraitCore
import SwiftUI
import UIKit

/// One thing in a picture: tap or brush it, then remove, change or paint it.
struct AreaView: View {
    let area: AreaStore
    let room: RoomStore
    let premiumLeft: Int
    let onSignIn: () -> Void
    @State private var panelHeight: CGFloat = 0
    @FocusState private var typing: Bool
    private var state: AreaState { area.state }

    var body: some View {
        GeometryReader { space in
            VStack(spacing: 0) {
                HStack {
                    Text("Edit one thing").font(.headline).accessibilityAddTraits(.isHeader)
                    Spacer()
                    Button("Cancel") { area.model.close() }.buttonStyle(Pill(look: .plain))
                }
                .padding(.horizontal, T.shared.space4.pt)
                .background(Color(token: T.shared.bgPrimary))
                AreaEditor(area: area)
                // Never more than the picture gets, however much there is to choose.
                ScrollView {
                    controls
                        .frame(maxWidth: 720)
                        .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space3.pt)
                        .frame(maxWidth: .infinity)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(panelHeight, space.size.height * 0.48))
                // Always within reach, however far the colors scroll.
                if state.panel == .paint, state.hasSelection, !state.painting {
                    Button(state.paintLabel) { typing = false; area.model.paint() }.buttonStyle(WideButton()).disabled(!state.canPaint)
                        .frame(maxWidth: 720)
                        .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space2.pt)
                        .frame(maxWidth: .infinity)
                }
            }
            .background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
        }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            if let selected = state.selected { 
                Text("Selected: \(selected)").font(.headline)
                    .onChange(of: selected, initial: true) { AccessibilityNotification.Announcement("Selected: \(selected)").post() }
            }
            if !state.hasSelection || !state.taps.isEmpty || state.painting {
                Text(state.hint).font(.subheadline).secondary()
                    .onChange(of: state.hint) { AccessibilityNotification.Announcement(state.hint).post() }
            }
            Problem(text: room.state.error)
            if room.state.canRetry { Button("Try again") { room.model.retry() }.buttonStyle(WideButton()) }
            if !room.state.signedIn, room.state.error != nil || (!state.hasSelection && state.width > 0) {
                Button("Sign in", action: onSignIn).buttonStyle(WideButton(primary: false))
            }
            if state.painting {
                HStack(spacing: T.shared.space3.pt) {
                    ProgressView()
                    Text(state.paintLabel).font(.headline)
                    Spacer()
                    Button("Cancel") { area.model.cancelPaint() }.buttonStyle(Pill(look: .plain))
                }
            } else if state.hasSelection {
                actions
            }
            if state.panel != .paint { tools }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var actions: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: T.shared.space2.pt) { buttons }
            VStack(alignment: .leading, spacing: T.shared.space2.pt) { buttons }
        }
        if state.panel == .change {
            ChangeArea(area: area, room: room, premiumLeft: premiumLeft)
        } else if state.panel == .paint {
            PaintArea(area: area, typing: $typing)
        }
    }

    @ViewBuilder private var buttons: some View {
        Button("Remove it") { area.model.remove() }.buttonStyle(Pill(look: .filled))
        toggle("Change it…", .change)
        toggle("Paint…", .paint)
    }

    private func toggle(_ title: String, _ panel: AreaPanel) -> some View {
        Button(title) { area.model.toggle(panel: panel) }.buttonStyle(Pill(look: state.panel == panel ? .chosen : .outlined))
            .accessibilityAddTraits(state.panel == panel ? .isSelected : [])
    }

    private var tools: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) { brushes; Spacer(minLength: T.shared.space2.pt); edits }
            VStack(alignment: .leading, spacing: 0) { HStack(spacing: 0) { brushes }; HStack(spacing: 0) { edits } }
        }
        .disabled(state.painting)
    }

    @ViewBuilder private var brushes: some View {
        ForEach([Brush.small, .medium, .large], id: \.self) { brush in
            let chosen = state.brush == brush
            Button { area.model.setBrush(brush: brush) } label: {
                Circle().fill(Color(token: chosen ? T.shared.accentPrimary : T.shared.textSecondary).opacity(chosen ? 1 : 0.5))
                    .frame(width: 8 + CGFloat(brush.points) / 6, height: 8 + CGFloat(brush.points) / 6)
                    .frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(brush.label).accessibilityAddTraits(chosen ? .isSelected : [])
        }
    }

    @ViewBuilder private var edits: some View {
        Button("Erase") { area.model.setErasing(on: !state.erasing) }.buttonStyle(Pill(look: state.erasing ? .chosen : .outlined))
        .disabled(!state.canErase)
        .accessibilityHint("Then brush over what shouldn’t be selected").accessibilityAddTraits(state.erasing ? .isSelected : [])
        Button("Undo") { area.model.undo() }.buttonStyle(Pill(look: .plain)).disabled(!state.canUndo)
        Button("Clear") { area.model.clear() }.buttonStyle(Pill(look: .plain)).disabled(!state.canUndo)
    }
}

/// As wide as its words, and as tall as a finger needs.
struct Pill: ButtonStyle {
    enum Look { case filled, outlined, chosen, plain }
    let look: Look
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(look == .plain ? .regular : .semibold)).lineLimit(1)
            .padding(.horizontal, look == .plain ? T.shared.space2.pt : T.shared.space3.pt)
            .frame(minHeight: 44)
            .foregroundStyle(Color(token: look == .filled ? T.shared.textOnAccent : look == .outlined ? T.shared.textPrimary : T.shared.accentPrimary))
            .background(look == .filled ? Color(token: T.shared.accentPrimary) : look == .chosen ? Color(token: T.shared.accentPrimarySubtle) : .clear, in: .capsule)
            .overlay { if look == .outlined || look == .chosen { Capsule().stroke(Color(token: look == .chosen ? T.shared.accentPrimary : T.shared.borderStrong)) } }
            .opacity(!isEnabled ? 0.4 : configuration.isPressed ? 0.7 : 1)
            .contentShape(.capsule)
    }
}

private struct ChangeArea: View {
    let area: AreaStore
    let room: RoomStore
    let premiumLeft: Int
    @FocusState private var typing: Bool
    private var state: AreaState { area.state }

    var body: some View {
        WordsBox(label: "How should it change?", hint: "Make it green velvet", lines: 1, words: state.words, typing: $typing) {
            area.model.current().words
        } onType: { area.model.setWords(text: $0) }
        Button("Apply") { typing = false; area.model.change() }.buttonStyle(WideButton()).disabled(!state.canChange)
        if state.fromQuickEdit {
            PremiumSwitch(isOn: Binding { room.state.quickEditPremium } set: { room.model.setQuickEditPremium(on: $0) }, signedIn: room.state.signedIn, left: premiumLeft)
        } else {
            PremiumSwitch(isOn: Binding { room.state.premium } set: { room.model.setPremium(on: $0) }, signedIn: room.state.signedIn, left: premiumLeft)
        }
    }
}

private struct PaintArea: View {
    let area: AreaStore
    let typing: FocusState<Bool>.Binding
    private var state: AreaState { area.state }

    var body: some View {
        Text("Paint color: \(state.colorName.isEmpty ? "pick one" : state.colorName)").font(.headline)
        Text(state.note).font(.subheadline).secondary()
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: T.shared.space1.pt)], spacing: T.shared.space1.pt) {
            ForEach(Catalog.shared.paintSwatches, id: \.hex) { color in
                let chosen = state.color?.caseInsensitiveCompare(color.hex) == .orderedSame
                Button { area.model.pickColor(hex: color.hex) } label: {
                    Circle().fill(Color(hex: color.hex))
                        .overlay { Circle().stroke(Color(token: T.shared.borderPrimary)) }
                        .padding(5)
                        .overlay { if chosen { Circle().strokeBorder(Color(token: T.shared.accentPrimary), lineWidth: 3) } }
                        .frame(width: 44, height: 44).contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(color.name).accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
        HStack(spacing: T.shared.space3.pt) {
            CoreTextField(label: "Color code", hint: "#A3B09A", words: state.hex) { area.model.current().hex } onType: { area.model.setHex(text: $0) }
                .textInputAutocapitalization(.characters).autocorrectionDisabled().submitLabel(.done).focused(typing)
                .padding(T.shared.space3.pt)
                .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: typing.wrappedValue ? T.shared.accentPrimary : T.shared.borderStrong)) }
            ColorPicker("Any color", selection: Binding { Color(hex: state.color ?? "#A3B09A") } set: { if let hex = $0.hex { area.model.pickColor(hex: hex) } }, supportsOpacity: false)
                .fixedSize()
        }
    }
}

// MARK: - The picture

private struct AreaEditor: View {
    let area: AreaStore
    @State private var photo: UIImage?
    @State private var zoom: CGFloat = 1
    /// Of the picture's middle from the screen's.
    @State private var pan = CGSize.zero
    @State private var pulsing = false
    private static let tint = Color(.sRGB, red: 99 / 255, green: 102 / 255, blue: 241 / 255, opacity: 115 / 255)
    private var state: AreaState { area.state }

    var body: some View {
        GeometryReader { space in
            let view = space.size
            let rect = frame(in: view, zoom, held(pan, in: view, zoom))
            ZStack {
                Color(token: T.shared.bgTertiary)
                if let photo, state.width > 0 {
                    Canvas { context, _ in
                        context.draw(Image(uiImage: photo), in: rect)
                        context.drawLayer { layer in
                            if let overlay = area.overlay { layer.draw(Image(uiImage: overlay), in: rect) }
                            for stroke in state.live { brush(stroke, on: &layer, in: rect) }
                        }
                    }
                    ForEach(Array(state.taps.enumerated()), id: \.offset) { _, tap in
                        Circle().fill(Color(token: T.shared.accentPrimary)).stroke(.white, lineWidth: 3)
                            .frame(width: 24, height: 24)
                            .opacity(pulsing ? 1 : 0.4)
                            .position(x: rect.minX + tap.x * rect.width, y: rect.minY + tap.y * rect.height)
                            .onAppear { withAnimation(.easeInOut(duration: 0.6).repeatForever()) { pulsing = true } }
                            .onDisappear { pulsing = false }
                    }
                } else {
                    ProgressView()
                }
                Fingers(
                    onTouch: { touch($0, in: view) { area.model.touch(x: $0, y: $1, across: $2) } },
                    onMove: { touch($0, in: view) { x, y, _ in area.model.move(x: x, y: y) } },
                    onLift: { _ in area.model.lift() }, onTakeBack: { area.model.cancelTouch() },
                    onPinch: { pinch(by: $0, about: $1, moved: $2, in: view) },
                    onPinched: { if zoom < 1.05 { zoom = 1; pan = .zero } }
                )
            }
            .clipped()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(state.picture?.label ?? "Your room")
        .accessibilityValue(state.selected.map { "Selected: \($0)" } ?? "Nothing selected")
        .accessibilityAddTraits(.isImage)
        .accessibilityActions {
            ForEach(state.things.prefix(24), id: \.id) { thing in
                Button("\(thing.selected ? "Let go of" : "Select") \(thing.name)") { area.model.pick(id: thing.id) }
            }
        }
        .task(id: state.picture?.path) { photo = await PictureFile.read(state.picture?.path, maxEdge: 2048) }
    }

    /// Where the picture is, in a view this size.
    private func frame(in view: CGSize, _ zoom: CGFloat, _ pan: CGSize) -> CGRect {
        guard state.width > 0 else { return .zero }
        let shape = CGFloat(state.width) / CGFloat(state.height)
        let width = min(view.width, view.height * shape) * zoom
        return CGRect(x: (view.width - width) / 2 + pan.width, y: (view.height - width / shape) / 2 + pan.height, width: width, height: width / shape)
    }

    /// Not dragged off the screen.
    private func held(_ pan: CGSize, in view: CGSize, _ zoom: CGFloat) -> CGSize {
        let size = frame(in: view, zoom, .zero).size
        let x = max(0, (size.width - view.width) / 2), y = max(0, (size.height - view.height) / 2)
        return CGSize(width: min(x, max(-x, pan.width)), height: min(y, max(-y, pan.height)))
    }

    private func touch(_ point: CGPoint, in view: CGSize, then: (Double, Double, Double) -> Void) {
        let rect = frame(in: view, zoom, held(pan, in: view, zoom))
        guard rect.width > 0 else { return }
        then((point.x - rect.minX) / rect.width, (point.y - rect.minY) / rect.height, rect.width)
    }

    /// What's between the fingers stays there.
    private func pinch(by scale: CGFloat, about point: CGPoint, moved: CGSize, in view: CGSize) {
        let next = min(6, max(1, zoom * scale))
        let x = point.x - view.width / 2, y = point.y - view.height / 2
        let now = held(pan, in: view, zoom)
        pan = held(CGSize(width: (now.width - x) * next / zoom + x + moved.width, height: (now.height - y) * next / zoom + y + moved.height), in: view, next)
        zoom = next
    }

    /// Over the tint it's the same tint, not a darker one.
    private func brush(_ stroke: DecoraitCore.Stroke, on layer: inout GraphicsContext, in rect: CGRect) {
        layer.blendMode = stroke.erase ? .clear : .copy
        let spots = stroke.points.map { CGPoint(x: rect.minX + $0.x * rect.width, y: rect.minY + $0.y * rect.height) }
        var path = Path()
        path.addLines(spots.count == 1 ? [spots[0], CGPoint(x: spots[0].x + 0.01, y: spots[0].y)] : spots)
        layer.stroke(path, with: .color(Self.tint), style: StrokeStyle(lineWidth: stroke.size * rect.width, lineCap: .round, lineJoin: .round))
    }
}

/// One finger taps or brushes; two zoom and move the picture.
struct Fingers: UIViewRepresentable {
    let onTouch: (CGPoint) -> Void
    let onMove: (CGPoint) -> Void
    let onLift: (CGPoint) -> Void
    let onTakeBack: () -> Void
    let onPinch: (_ scale: CGFloat, _ about: CGPoint, _ moved: CGSize) -> Void
    let onPinched: () -> Void

    func makeUIView(context _: Context) -> Pad { Pad(self) }
    func updateUIView(_ pad: Pad, context _: Context) { pad.does = self }

    final class Pad: UIView {
        var does: Fingers
        private var fingers: [UITouch] = []
        private var brushing = false
        private var began: TimeInterval = 0
        /// A second finger this soon meant to zoom all along.
        private static let grace = 0.4

        init(_ does: Fingers) {
            self.does = does
            super.init(frame: .zero)
            isMultipleTouchEnabled = true
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("not from a storyboard") }

        override func touchesBegan(_ touches: Set<UITouch>, with _: UIEvent?) {
            let alone = fingers.isEmpty
            fingers += touches
            if alone, fingers.count == 1 {
                brushing = true
                began = fingers[0].timestamp
                does.onTouch(fingers[0].location(in: self))
            } else if brushing {
                brushing = false
                if touches.first!.timestamp - began < Self.grace { does.onTakeBack() } else { does.onLift(fingers[0].location(in: self)) }
            }
        }

        override func touchesMoved(_: Set<UITouch>, with event: UIEvent?) {
            if brushing {
                for touch in event?.coalescedTouches(for: fingers[0]) ?? [fingers[0]] { does.onMove(touch.location(in: self)) }
            } else if fingers.count > 1 {
                let (a, b) = (fingers[0].location(in: self), fingers[1].location(in: self))
                let (c, d) = (fingers[0].previousLocation(in: self), fingers[1].previousLocation(in: self))
                let was = hypot(c.x - d.x, c.y - d.y)
                let middle = CGPoint(x: (c.x + d.x) / 2, y: (c.y + d.y) / 2)
                does.onPinch(was > 1 ? hypot(a.x - b.x, a.y - b.y) / was : 1, middle, CGSize(width: (a.x + b.x) / 2 - middle.x, height: (a.y + b.y) / 2 - middle.y))
            }
        }

        override func touchesEnded(_ touches: Set<UITouch>, with _: UIEvent?) { ended(touches, taken: false) }
        override func touchesCancelled(_ touches: Set<UITouch>, with _: UIEvent?) { ended(touches, taken: true) }

        private func ended(_ touches: Set<UITouch>, taken: Bool) {
            fingers.removeAll { touches.contains($0) }
            guard fingers.isEmpty else { return }
            if !brushing { does.onPinched() } else if taken { does.onTakeBack() } else { does.onLift(touches.first!.location(in: self)) }
            brushing = false
        }
    }
}
