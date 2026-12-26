import DecoraitCore
import SwiftUI
import UIKit

/// The furniture in a picture, dragged to where it should be.
struct ArrangeView: View {
    let arrange: ArrangeStore
    private var state: ArrangeState { arrange.state }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Rearrange").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Cancel") { _ = arrange.model.close() }.buttonStyle(Pill(look: .plain)).disabled(state.applying)
            }
            .padding(.horizontal, T.shared.space4.pt)
            .background(Color(token: T.shared.bgPrimary))
            ArrangeRoom(arrange: arrange)
            controls
                .frame(maxWidth: 720)
                .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space3.pt)
                .frame(maxWidth: .infinity)
        }
        .background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            HStack(spacing: T.shared.space3.pt) {
                if state.working { ProgressView() }
                Text(state.status).font(.subheadline)
                    .onChange(of: state.status, initial: true) { if !state.status.isEmpty { AccessibilityNotification.Announcement(state.status).post() } }
            }
            // Always room for two lines, so the picture doesn't jump as they change.
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            if state.rotating {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: T.shared.space1.pt) { turning; straighten }
                    VStack(alignment: .leading, spacing: 0) { HStack(spacing: T.shared.space1.pt) { turning }; straighten }
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: T.shared.space2.pt) { edits; apply }
                VStack(alignment: .leading, spacing: T.shared.space2.pt) { HStack(spacing: T.shared.space2.pt) { edits }; apply }
            }
        }
    }

    @ViewBuilder private var turning: some View {
        Button("↺ 15°") { arrange.model.turn(steps: -1) }.buttonStyle(Pill(look: .plain)).accessibilityLabel("Rotate 15 degrees left")
        Text(state.angle).font(.headline).monospacedDigit().frame(minWidth: 56)
            .onChange(of: state.angle) { AccessibilityNotification.Announcement(state.angle).post() }
        Button("↻ 15°") { arrange.model.turn(steps: 1) }.buttonStyle(Pill(look: .plain)).accessibilityLabel("Rotate 15 degrees right")
    }

    private var straighten: some View {
        Button("As it was") { arrange.model.straighten() }.buttonStyle(Pill(look: .plain)).disabled(!state.turned)
    }

    @ViewBuilder private var edits: some View {
        Button("Rotate") { arrange.model.rotate() }.buttonStyle(Pill(look: state.rotating ? .chosen : .outlined)).disabled(!state.canRotate)
            .accessibilityAddTraits(state.rotating ? .isSelected : [])
        Button("Undo") { arrange.model.undo() }.buttonStyle(Pill(look: .plain)).disabled(!state.canUndo)
    }

    private var apply: some View {
        Button { arrange.model.apply() } label: { Text(state.applyLabel).fixedSize() }.buttonStyle(WideButton()).disabled(!state.canApply)
    }
}

private struct ArrangeRoom: View {
    let arrange: ArrangeStore
    @State private var photo: UIImage?
    private var state: ArrangeState { arrange.state }

    var body: some View {
        GeometryReader { space in
            let rect = frame(in: space.size)
            ZStack {
                Color(token: T.shared.bgTertiary)
                if let photo, state.width > 0 {
                    Canvas { context, _ in
                        context.drawLayer { room in
                            room.clip(to: Path(rect))
                            room.draw(Image(uiImage: state.room.flatMap(arrange.image) ?? photo), in: rect)
                            for layer in state.layers { draw(layer, on: room, in: rect) }
                            if let outline = state.outline { draw(outline, on: room, in: rect) }
                            if state.applying { room.fill(Path(rect), with: .color(.white.opacity(0.28))) }
                        }
                        if let ring = state.ring { draw(ring, on: context, from: rect.origin) }
                    }
                }
                Fingers(
                    onTouch: { at($0, in: rect, arrange.model.touch) }, onMove: { at($0, in: rect, arrange.model.move) },
                    onLift: { _ in arrange.model.lift() }, onTakeBack: { arrange.model.cancelTouch() }, onPinch: { _, _, _ in }, onPinched: {}
                )
                if photo == nil { ProgressView() }
            }
            .onChange(of: rect.width, initial: true) { if rect.width > 0 { arrange.model.setAcross(points: rect.width) } }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(state.picture?.label ?? "Your room")
        .accessibilityValue(state.selected.map { "\($0) is picked" } ?? "Nothing is picked")
        .accessibilityAddTraits(.isImage)
        .accessibilityActions {
            if !state.applying {
                if let picked = state.things.first(where: \.selected) {
                    ForEach([("Move left", -1, 0), ("Move right", 1, 0), ("Move further back", 0, -1), ("Move closer", 0, 1)], id: \.0) { name, right, down in
                        Button("\(name): \(picked.name)") { arrange.model.nudge(id: picked.id, right: Int32(right), down: Int32(down)) }
                    }
                }
                ForEach(state.things.filter { !$0.selected }.prefix(24), id: \.id) { thing in
                    Button("Pick \(thing.name)") { arrange.model.pick(id: thing.id) }
                }
            }
        }
        .task(id: state.picture?.path) { photo = await PictureFile.read(state.picture?.path, maxEdge: 2048) }
    }

    /// Where the picture is, in a view this size.
    private func frame(in view: CGSize) -> CGRect {
        guard state.width > 0 else { return .zero }
        let shape = CGFloat(state.width) / CGFloat(state.height)
        let width = min(view.width, view.height * shape)
        return CGRect(x: (view.width - width) / 2, y: (view.height - width / shape) / 2, width: width, height: width / shape)
    }

    private func at(_ point: CGPoint, in rect: CGRect, _ then: (Double, Double) -> Void) {
        if rect.width > 0 { then((point.x - rect.minX) / rect.width, (point.y - rect.minY) / rect.height) }
    }

    private func draw(_ layer: ArrangeLayer, on context: GraphicsContext, in rect: CGRect) {
        guard let image = arrange.image(layer.pixels) else { return }
        context.draw(Image(uiImage: image), in: CGRect(x: rect.minX + layer.left * rect.width, y: rect.minY + layer.top * rect.height, width: layer.width * rect.width, height: layer.height * rect.height))
    }

    private func draw(_ ring: ArrangeRing, on context: GraphicsContext, from corner: CGPoint) {
        let accent = Color(token: 0xFF1E_6BFF)
        let oval = Path(ellipseIn: CGRect(x: corner.x + ring.x - ring.acrossRadius, y: corner.y + ring.y - ring.downRadius, width: ring.acrossRadius * 2, height: ring.downRadius * 2))
        context.stroke(oval, with: .color(.white.opacity(0.9)), lineWidth: 7)
        context.stroke(oval, with: .color(accent), lineWidth: 3)
        let knob = CGPoint(x: corner.x + ring.knobX, y: corner.y + ring.knobY)
        for (radius, color) in [(15.5, Color.white), (12.5, accent)] {
            context.fill(Path(ellipseIn: CGRect(x: knob.x - radius, y: knob.y - radius, width: radius * 2, height: radius * 2)), with: .color(color))
        }
        // Two small arrowheads: it goes both ways.
        for way in [-1.0, 1] {
            var head = Path()
            head.addLines([CGPoint(x: knob.x + way * 9, y: knob.y), CGPoint(x: knob.x + way * 3, y: knob.y - 5), CGPoint(x: knob.x + way * 3, y: knob.y + 5)])
            head.closeSubpath()
            context.fill(head, with: .color(.white))
        }
    }
}
