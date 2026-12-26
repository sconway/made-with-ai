import ImageIO
import Photos
import SwiftUI
import UIKit

/// The picture in a file, no larger than needed, read off the main thread.
struct RoomPicture: View {
    let path: String?
    var maxEdge = 1600
    @State private var image: UIImage?

    var body: some View {
        // The space decides the size; the picture fills it.
        Color(token: T.shared.bgTertiary)
            .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
            .clipped()
            .contentShape(.accessibility, .rect) // what's cut off isn't there for a screen reader either
            .task(id: path) { image = await PictureFile.read(path, maxEdge: maxEdge) }
    }
}

enum PictureFile {
    /// One that came with the app.
    static func bundled(_ file: String) -> String? { Bundle.main.path(forResource: file, ofType: nil) }

    @concurrent static func read(_ path: String?, maxEdge: Int) async -> UIImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
        ]
        guard let path,
              let source = CGImageSourceCreateWithURL(URL(filePath: path) as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// Two pictures of the same room with a divider to drag across.
struct CompareView: View {
    let before: String
    let after: String
    let label: String
    @State private var left: UIImage?
    @State private var right: UIImage?
    /// Where the divider is, from 0 to 1.
    @Binding var at: Double

    var body: some View {
        Color(token: T.shared.bgTertiary)
            .aspectRatio(left.map { $0.size.width / $0.size.height } ?? 4 / 3, contentMode: .fit)
            .overlay { if let right { Image(uiImage: right).resizable().scaledToFill() } }
            .overlay {
                GeometryReader { space in
                    let x = space.size.width * at
                    if let left {
                        Image(uiImage: left).resizable().scaledToFill()
                            .frame(width: space.size.width, height: space.size.height)
                            .mask(alignment: .leading) { Rectangle().frame(width: x) }
                    }
                    Rectangle().fill(.white).frame(width: 3).position(x: x, y: space.size.height / 2)
                    Image(systemName: "chevron.left.chevron.right")
                        .font(.footnote.weight(.bold)).foregroundStyle(.black.opacity(0.7))
                        .frame(width: 36, height: 36).background(.white, in: .circle).shadow(radius: 2)
                        .position(x: x, y: space.size.height / 2)
                    Color.clear.contentShape(.rect)
                        .onTapGesture { move(to: $0.x, in: space.size.width) }
                        // Sideways only, so the page still scrolls from here.
                        .gesture(DragGesture(minimumDistance: 8).onChanged { drag in
                            if dragging || abs(drag.translation.width) > abs(drag.translation.height) { dragging = true; move(to: drag.location.x, in: space.size.width) }
                        }.onEnded { _ in dragging = false })
                }
            }
            .clipped()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue("Divider at \(Int((at * 100).rounded())) percent")
            .accessibilityAdjustableAction { at = min(1, max(0, at + ($0 == .increment ? 0.1 : -0.1))) }
            .task(id: before) { left = await PictureFile.read(before, maxEdge: 2048) }
            .task(id: after) { right = await PictureFile.read(after, maxEdge: 2048) }
    }

    @State private var dragging = false

    private func move(to x: CGFloat, in width: CGFloat) { at = min(1, max(0, x / width)) }
}

/// The system camera, for one photo.
struct CameraView: UIViewControllerRepresentable {
    let onPhoto: (Data?) -> Void
    @Environment(\.dismiss) private var dismiss

    static var isAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let camera = UIImagePickerController()
        camera.sourceType = .camera
        camera.delegate = context.coordinator
        return camera
    }

    func updateUIViewController(_: UIImagePickerController, context _: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        private let view: CameraView
        init(_ view: CameraView) { self.view = view }

        func imagePickerController(_: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            view.onPhoto((info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.95))
            view.dismiss()
        }

        func imagePickerControllerDidCancel(_: UIImagePickerController) { view.dismiss() }
    }
}

/// The phone's own photos. Only adding is asked for, never looking.
enum PhoneAlbum {
    enum Outcome { case saved, refused, failed }

    static func save(_ file: URL) async -> Outcome {
        let allowed = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard allowed == .authorized || allowed == .limited else { return .refused }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                let options = PHAssetResourceCreationOptions()
                options.originalFilename = file.lastPathComponent
                PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file, options: options)
            }
            return .saved
        } catch { return .failed }
    }
}
