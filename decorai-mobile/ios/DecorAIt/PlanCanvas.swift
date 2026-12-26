import DecoraitCore
import SwiftUI
import UIKit

/// A plan's shapes, moved and scaled to where they go.
struct PlanSheet: UIViewRepresentable {
    let layers: [[any PlanShape]]
    let scale: CGFloat
    let origin: CGPoint
    var pictures: [String: UIImage] = [:]

    func makeUIView(context _: Context) -> Page { Page() }
    func updateUIView(_ page: Page, context _: Context) { page.show(self) }

    /// A sheet for each layer, so one that hasn't changed isn't drawn again.
    final class Page: UIView {
        private var inks: [Ink] = []

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            clipsToBounds = true
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("not from a storyboard") }

        func show(_ sheet: PlanSheet) {
            while inks.count < sheet.layers.count { let ink = Ink(); addSubview(ink); inks.append(ink) }
            while inks.count > sheet.layers.count { inks.removeLast().removeFromSuperview() }
            for (ink, shapes) in zip(inks, sheet.layers) { ink.show(shapes, scale: sheet.scale, origin: sheet.origin, pictures: sheet.pictures) }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            for ink in inks where ink.bounds.size != bounds.size { ink.bounds = bounds; ink.redraw() }
        }
    }

    final class Ink: UIView {
        private var shapes: [any PlanShape] = []
        private var pictures: [String: UIImage] = [:]
        private var place = (scale: CGFloat(1), origin: CGPoint.zero)
        private var drawn = (scale: CGFloat(1), origin: CGPoint.zero)
        /// How long the last drawing took, in seconds.
        private var took: CFTimeInterval = 0
        private var later: Task<Void, Never>?

        init() {
            super.init(frame: .zero)
            backgroundColor = .clear
            isOpaque = false
            isUserInteractionEnabled = false
            contentMode = .redraw
            layer.anchorPoint = .zero
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("not from a storyboard") }

        func show(_ shapes: [any PlanShape], scale: CGFloat, origin: CGPoint, pictures: [String: UIImage]) {
            let same = shapes.count == self.shapes.count && zip(shapes, self.shapes).allSatisfy { $0 === $1 } && pictures == self.pictures
            if same, scale == place.scale, origin == place.origin { return }
            self.shapes = shapes
            self.pictures = pictures
            place = (scale, origin)
            // A plan too big to draw for every step of a finger moves as it is, and is drawn again once it rests.
            guard same, took > 0.012, drawn.scale > 0 else { return redraw() }
            let by = scale / drawn.scale
            transform = CGAffineTransform(a: by, b: 0, c: 0, d: by, tx: origin.x - drawn.origin.x * by, ty: origin.y - drawn.origin.y * by)
            later?.cancel()
            later = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(150))
                if !Task.isCancelled { self?.redraw() }
            }
        }

        func redraw() {
            later?.cancel()
            setNeedsDisplay()
        }

        override func draw(_: CGRect) {
            guard let context = UIGraphicsGetCurrentContext() else { return }
            let start = CACurrentMediaTime()
            transform = .identity
            drawn = place
            context.translateBy(x: place.origin.x, y: place.origin.y)
            context.scaleBy(x: place.scale, y: place.scale)
            PlanPen.shared.draw(shapes: shapes, zoom: place.scale) { self.pictures[$0.path ?? ""] }
            took = CACurrentMediaTime() - start
        }
    }
}

extension PlanDrawing {
    /// Where it goes in a view this size: its scale, and where its zero is.
    func fit(in view: CGSize) -> (scale: CGFloat, origin: CGPoint) {
        let by = min(view.width / width, view.height / height)
        return (by, CGPoint(x: (view.width - width * by) / 2 - x * by, y: (view.height - height * by) / 2 - y * by))
    }
}

/// A plan that's only looked at.
struct PlanPreview: View {
    let drawing: PlanDrawing
    @State private var pictures: [String: UIImage] = [:]

    var body: some View {
        GeometryReader { space in
            let fit = drawing.fit(in: space.size)
            PlanSheet(layers: [drawing.shapes], scale: fit.scale, origin: fit.origin, pictures: pictures)
        }
        .task(id: drawing.shapes.traced) { pictures = await drawing.shapes.traced.pictures() }
        .accessibilityElement(children: .ignore)
    }
}

extension [any PlanShape] {
    /// The files of the pictures under a plan.
    var traced: [String] { compactMap { ($0 as? PlanPicture)?.path } }
}

extension [String] {
    func pictures() async -> [String: UIImage] {
        var all: [String: UIImage] = [:]
        for path in Set(self) { all[path] = await PictureFile.read(path, maxEdge: 2048) }
        return all
    }
}
