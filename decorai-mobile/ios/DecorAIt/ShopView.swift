import DecoraitCore
import SwiftUI

/// A number on each piece in the picture, which fills the space with its edges cropped.
/// Only right of the divider, where the picture is.
struct PieceMarkers: View {
    let shop: ShopStore
    let path: String
    let divider: Double
    /// Its shape is what places them.
    @State private var picture: CGSize?
    private let touch: CGFloat = 44

    var body: some View {
        GeometryReader { space in
            if let picture {
                let markers = Shop.shared.markers(
                    pieces: shop.state.pieces, width: space.size.width, height: space.size.height,
                    pictureWidth: picture.width, pictureHeight: picture.height, gap: touch
                )
                let from = space.size.width * divider
                ForEach(markers, id: \.number) { marker in
                    Button { shop.model.pick(number: marker.number) } label: {
                        PieceNumber(number: Int(marker.number), size: 28).frame(width: touch, height: touch).contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(marker.piece.name): shop or change it")
                    .allowsHitTesting(marker.x + 14 > from)
                    .position(x: marker.x, y: marker.y)
                }
            }
        }
        .mask(alignment: .trailing) { GeometryReader { space in Rectangle().padding(.leading, space.size.width * divider) } }
        .task(id: path) { picture = await PictureFile.read(path, maxEdge: 200)?.size }
    }
}

private struct PieceNumber: View {
    let number: Int
    let size: CGFloat
    var body: some View {
        // Its circle doesn't grow with the phone's text size, so neither does it.
        Text("\(number)").font(.system(size: 14, weight: .semibold)).foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(token: T.shared.accentPrimary), in: .circle)
            .overlay { Circle().strokeBorder(.white, lineWidth: 2) }
    }
}

/// The list, or what can be done with one piece: whichever is open.
struct ShopView: View {
    let shop: ShopStore
    let canChange: Bool

    var body: some View {
        NavigationStack {
            Group {
                if let menu = shop.state.menu { PieceView(shop: shop, menu: menu, canChange: canChange) } else { ShopListView(shop: shop) }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { shop.close() } } }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(Color(token: T.shared.bgPrimary))
        }
        .presentationDetents([.medium, .large])
    }
}

/// What's in the picture, or goes with its style, as searches in a few stores.
private struct ShopListView: View {
    let shop: ShopStore

    var body: some View {
        ScrollViewReader { reader in
            Page {
                if let list = shop.state.list {
                    Text(list.count).font(.headline)
                    Text(list.hint).secondary()
                    ForEach(Array(list.rows.enumerated()), id: \.element.id) { index, row in
                        item(row, number: list.fromPicture ? index + 1 : nil).id(row.id)
                    }
                    if let disclosure = shop.state.disclosure { Text(disclosure).font(.subheadline).secondary() }
                }
            }
            .onAppear { if let row = shop.state.pickedRow { reader.scrollTo(row, anchor: .center) } }
        }
        .navigationTitle("Shop this look")
    }

    private func item(_ row: ShopRow, number: Int?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: T.shared.space2.pt) {
                if let number { PieceNumber(number: number, size: 24).accessibilityHidden(true) }
                Text(row.label).font(.headline)
            }
            // Side by side, or one under the other where they don't fit.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: T.shared.space4.pt) { links(row) }
                VStack(alignment: .leading, spacing: 0) { links(row) }
            }
        }
        .padding(T.shared.space2.pt)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(row.id == shop.state.pickedRow ? Color(token: T.shared.accentPrimarySubtle) : .clear, in: .rect(cornerRadius: T.shared.radiusMd.pt))
    }

    private func links(_ row: ShopRow) -> some View {
        ForEach(row.links, id: \.url) { link in
            if let url = URL(string: link.url) {
                // The store's own app, if it's on the phone.
                Link(link.store, destination: url).foregroundStyle(Color(token: T.shared.accentPrimary))
                    .frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(.rect).accessibilityLabel(link.label)
            }
        }
    }
}

/// One piece in the picture: shop for it, or change it.
private struct PieceView: View {
    let shop: ShopStore
    let menu: PieceMenu
    let canChange: Bool
    @FocusState private var typing: Bool

    var body: some View {
        Page {
            if menu.change == nil {
                Button("Shop") { shop.model.shopPiece() }.buttonStyle(WideButton())
                Group {
                    Button("Swap…") { shop.model.startChange(change: .swap) }
                    Button("Remove") { shop.model.remove() }
                    Button("Change the rest…") { shop.model.startChange(change: .keep) }
                }
                .buttonStyle(WideButton(primary: false)).disabled(!canChange)
            } else {
                Button { shop.model.startChange(change: nil) } label: { Label("Back", systemImage: "chevron.left").frame(minHeight: 44).contentShape(.rect) }
                    .foregroundStyle(Color(token: T.shared.accentPrimary))
                Text(menu.prompt).font(.headline)
                ForEach(menu.ideas, id: \.self) { idea in
                    Button(Shop.shared.titled(text: idea)) { shop.model.swapFor(words: idea) }.buttonStyle(WideButton(primary: false)).disabled(!canChange)
                }
                CoreTextField(label: menu.prompt, hint: menu.hint, words: menu.words) { shop.model.current().menu?.words ?? "" } onType: { shop.model.setWords(text: $0) }
                    .textInputAutocapitalization(.never)
                    .focused($typing)
                    .submitLabel(.done)
                    .onSubmit { if canChange { shop.model.apply() } }
                    .padding(T.shared.space3.pt)
                    .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: typing ? T.shared.accentPrimary : T.shared.borderStrong)) }
                Button("Apply") { shop.model.apply() }.buttonStyle(WideButton()).disabled(!canChange || !menu.canApply)
            }
        }
        .navigationTitle(menu.title)
    }
}

/// The phone's own ways to keep, print or send a file.
struct SendFile: UIViewControllerRepresentable {
    let file: URL
    func makeUIViewController(context _: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [file], applicationActivities: nil) }
    func updateUIViewController(_: UIActivityViewController, context _: Context) {}
}
