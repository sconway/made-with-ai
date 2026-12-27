import DecoraitCore
import PhotosUI
import SwiftUI

struct DesignView: View {
    let purchases: PurchaseStore
    let room: RoomStore
    let area: AreaStore
    let arrange: ArrangeStore
    let shop: ShopStore
    let fengShui: FengShuiStore
    let share: ShareStore
    let premiumLeft: Int
    let onSignIn: () -> Void

    var body: some View {
        Group {
            if arrange.state.open {
                ArrangeView(arrange: arrange)
            } else if area.state.open {
                AreaView(area: area, room: room, premiumLeft: premiumLeft, onSignIn: onSignIn)
            } else {
                switch room.state.step {
                case .options: OptionsView(room: room, fengShui: fengShui, premiumLeft: premiumLeft, onSignIn: onSignIn)
                case .quickEdit: QuickEditView(room: room, area: area, premiumLeft: premiumLeft, onSignIn: onSignIn)
                case .result: ResultView(room: room, area: area, arrange: arrange, shop: shop, fengShui: fengShui, share: share, premiumLeft: premiumLeft, onSignIn: onSignIn)
                default: HomeView(room: room)
                }
            }
        }
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .background(Color(token: T.shared.bgPrimary))
        .sheet(isPresented: Binding { fengShui.state.open } set: { if !$0 { fengShui.model.close() } }) {
            FengShuiView(feng: fengShui, room: room, premiumLeft: premiumLeft, onSignIn: onSignIn).sellsHere(purchases)
        }
    }
}

struct Page<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) { content }
                .frame(maxWidth: 720, alignment: .leading)
                .padding(T.shared.space4.pt)
                .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }
}

// MARK: - The photo

private struct HomeView: View {
    let room: RoomStore
    @State private var asking: Source?
    @State private var showsPicker = false
    @State private var showsCamera = false
    @ScaledMetric private var tile: CGFloat = 160
    @State private var picked: PhotosPickerItem?

    private enum Source: Equatable { case camera, library, sample(String) }
    private var state: RedesignState { room.state }

    var body: some View {
        Page {
            Text("Redesign your room \(Text("from one photo").italic().foregroundStyle(Color(token: T.shared.textAccent)))")
                .font(.system(.largeTitle, design: .serif))
                .padding(.top, T.shared.space4.pt)
                .accessibilityAddTraits(.isHeader)
            Text("Pick a style and see your own room in it, furnished and finished, before you buy a thing.").secondary()
            Group {
                if CameraView.isAvailable {
                    Button("Take a photo") { ask(.camera) }.buttonStyle(WideButton())
                }
                Button(state.openingPhoto ? "Opening your photo…" : "Choose a photo") { ask(.library) }
                    .buttonStyle(WideButton(primary: !CameraView.isAvailable))
            }
            .disabled(state.busy)
            Problem(text: state.error)
            if let photo = state.photo { lastDesign(photo) }
            ExampleView().padding(.top, T.shared.space3.pt)
            Text("No photo? Start with one of ours").font(.headline).padding(.top, T.shared.space3.pt).accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: T.shared.space3.pt) { ForEach(Catalog.shared.sampleRooms, id: \.id) { sample($0) } }
            }
            .disabled(state.busy)
        }
        .photosPicker(isPresented: $showsPicker, selection: $picked, matching: .images)
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            room.model.openingPhoto()
            Task { open(try? await item.loadTransferable(type: Data.self)) }
        }
        .fullScreenCover(isPresented: $showsCamera) { CameraView(onPhoto: open).ignoresSafeArea() }
        .alert("Start with a new photo?", isPresented: Binding { asking != nil } set: { if !$0 { asking = nil } }, presenting: asking) { source in
            Button("New photo", role: .destructive) { start(source) }
            Button("Keep my last room", role: .cancel) {}
        } message: { _ in Text(state.unsavedWarning) }
    }

    private func ask(_ source: Source) { if state.unsaved == 0 { start(source) } else { asking = source } }

    private func start(_ source: Source) {
        switch source {
        case .camera: showsCamera = true
        case .library: showsPicker = true
        case let .sample(file): open(PictureFile.bundled(file).flatMap { FileManager.default.contents(atPath: $0) })
        }
    }

    private func sample(_ sample: SampleRoom) -> some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        return Button { ask(.sample(sample.file)) } label: {
            VStack(alignment: .leading, spacing: 0) {
                RoomPicture(path: PictureFile.bundled(sample.file), maxEdge: 480).aspectRatio(3 / 2, contentMode: .fit)
                VStack(alignment: .leading) {
                    Text(sample.kind).font(.subheadline).secondary()
                    Text(sample.name).font(.headline)
                }
                .multilineTextAlignment(.leading)
                .padding(T.shared.space3.pt)
            }
            .frame(width: min(tile, 260))
            .contentShape(shape)
            .clipShape(shape)
            .overlay { shape.strokeBorder(Color(token: T.shared.borderSubtle)) }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(sample.spoken)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { ask(.sample(sample.file)) }
    }

    private func open(_ data: Data?) {
        if let data { room.model.choosePhoto(data: data) } else { room.model.photoFailed() }
    }

    private func lastDesign(_ photo: Picture) -> some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        let count = state.versions.count
        return Button { room.model.resume() } label: {
            HStack(spacing: T.shared.space3.pt) {
                RoomPicture(path: (state.shown ?? photo).path, maxEdge: 320).frame(width: 80, height: 60).clipShape(.rect(cornerRadius: T.shared.radiusSm.pt))
                VStack(alignment: .leading) {
                    Text("Continue your last design").font(.headline)
                    if count > 0, let name = state.roomName { Text(name) }
                    Text(state.generating ? "Making a new version…" : count == 0 ? "No versions yet" : count == 1 ? "1 version" : "\(count) versions").secondary()
                }
                Spacer(minLength: 0)
            }
            .padding(T.shared.space3.pt)
            .contentShape(shape)
            .overlay { shape.stroke(Color(token: T.shared.borderPrimary)) }
        }
        .buttonStyle(.plain)
    }
}

/// What to expect. Two pictures and no divider: they don't line up.
private struct ExampleView: View {
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        let example = Catalog.shared.example
        // With room to spare the after takes most of it: it's the point.
        let wide = width == .regular
        let gap = T.shared.space2.pt
        Color.clear.aspectRatio(wide ? 9 / 4 : 3, contentMode: .fit).overlay {
            GeometryReader { space in
                let first = (space.size.width - gap) / (wide ? 3 : 2)
                HStack(alignment: .bottom, spacing: gap) {
                    picture(example.before, example.beforeAlt, "Before").frame(width: first, height: first * 2 / 3)
                    picture(example.after, example.afterAlt, "After", example.style).frame(width: space.size.width - gap - first, height: (space.size.width - gap - first) * 2 / 3)
                }
                .frame(maxHeight: .infinity, alignment: .bottom)
            }
        }
    }

    private func picture(_ file: String, _ description: String, _ kicker: String, _ style: String? = nil) -> some View {
        RoomPicture(path: PictureFile.bundled(file), maxEdge: 1000)
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(kicker).font(.caption2.weight(.semibold)).textCase(.uppercase).kerning(1)
                    if let style { Text(style).font(.system(.title2, design: .serif)).italic() }
                }
                .lineLimit(1).minimumScaleFactor(0.6)
                .foregroundStyle(.white)
                .padding(T.shared.space3.pt).padding(.top, T.shared.space3.pt)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(LinearGradient(colors: [.clear, Color(token: 0xB814120F)], startPoint: .top, endPoint: .bottom)) // for words on a photo
            }
            .clipShape(.rect(cornerRadius: T.shared.radiusLg.pt))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(description)
            .accessibilityAddTraits(.isImage)
    }
}

// MARK: - The options

private struct OptionsView: View {
    let room: RoomStore
    let fengShui: FengShuiStore
    let premiumLeft: Int
    let onSignIn: () -> Void
    @State private var showsAll = false
    @State private var showsPicker = false
    @State private var picked: PhotosPickerItem?

    private let catalog = Catalog.shared
    private var state: RedesignState { room.state }

    var body: some View {
        Page {
            BackButton(room: room)
            RoomPicture(path: state.photo?.path).aspectRatio(4 / 3, contentMode: .fit)
                .clipShape(.rect(cornerRadius: T.shared.radiusLg.pt))
                .accessibilityElement().accessibilityLabel("Your room").accessibilityAddTraits(.isImage)
            if !state.versions.isEmpty || state.generating {
                Button("Back to your designs") { room.model.showResult() }.buttonStyle(WideButton(primary: false))
            }
            Button("Feng Shui Analysis") { fengShui.model.open() }.buttonStyle(WideButton(primary: false)).disabled(state.generating)
            Button("Quick Edit") { room.model.openQuickEdit() }.buttonStyle(WideButton(primary: false)).disabled(state.generating)
            Text("Change one thing and keep the rest of your room as it is.").font(.subheadline).secondary()
            if !state.roomEmpty {
                Heading("What should we do?")
                ForEach(Approach.entries, id: \.self) { approach in
                    Choice(chosen: state.approach == approach) { room.model.pickApproach(approach: approach) } label: {
                        VStack(alignment: .leading, spacing: T.shared.space1.pt) {
                            Text(approach.title).font(.headline)
                            Text(approach.detail).font(.subheadline).secondary()
                        }
                        .padding(T.shared.space3.pt)
                    }
                }
            }
            Heading("Style")
            Text("Pick the look you’re after, or match a photo of a room you like. Leave it and your room keeps its own.").secondary()
            if showsAll {
                ForEach(catalog.styleGroups, id: \.id) { group in
                    Text(group.name).font(.headline).accessibilityAddTraits(.isHeader)
                    grid(catalog.styles.filter { $0.group == group.id })
                }
                Text("From a photo").font(.headline).accessibilityAddTraits(.isHeader)
                grid([], photo: true)
                photoNotes
            } else {
                grid(catalog.styles.filter { $0.popular || $0.id == state.styleId }, photo: true)
                photoNotes
                Button("Show all \(catalog.styles.count) styles") { showsAll = true }.buttonStyle(WideButton(primary: false))
            }
            Section(title: "Colors", value: state.paletteSummary) { ColorChoices(room: room) }
            if state.showsItems { Section(title: "Items", value: state.itemsSummary) { ItemChoices(room: room) } }
            PremiumSwitch(isOn: Binding { state.premium } set: { room.model.setPremium(on: $0) }, signedIn: state.signedIn, left: premiumLeft)
        }
        .photosPicker(isPresented: $showsPicker, selection: $picked, matching: .images)
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            room.model.openingStylePhoto()
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) { room.model.chooseStylePhoto(data: data) } else { room.model.stylePhotoFailed() }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            BottomBar {
                Problem(text: state.error)
                if state.signedIn {
                    Button(state.generating ? "Making your design…" : "Generate design") { room.model.generate() }
                        .buttonStyle(WideButton()).disabled(state.generating)
                } else {
                    Button("Sign in to generate", action: onSignIn).buttonStyle(WideButton())
                }
            }
        }
    }

    @ViewBuilder private var photoNotes: some View {
        Problem(text: state.stylePhotoProblem)
        if state.matchesPhoto {
            Button(state.openingStylePhoto ? "Opening your photo…" : "Match a different photo") { showsPicker = true }
                .buttonStyle(WideButton(primary: false)).disabled(state.openingStylePhoto)
        }
    }

    /// A room whose look to match: picked like any other style, once there is one.
    @ViewBuilder private var photoTile: some View {
        if let photo = state.stylePhoto {
            PhotoTile(name: catalog.STYLE_PHOTO_NAME, picture: photo, chosen: state.matchesPhoto) { room.model.pickStyle(id: StylePhoto.shared.ID) }
        } else {
            let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
            Button { showsPicker = true } label: {
                VStack(alignment: .leading, spacing: 0) {
                    Color(token: T.shared.bgTertiary).aspectRatio(4 / 3, contentMode: .fit).overlay { Image(systemName: "square.and.arrow.up").secondary() }
                    Text(state.openingStylePhoto ? "Opening it…" : "Match a photo").padding(T.shared.space3.pt)
                }
                .background(Color(token: T.shared.bgSecondary))
                .clipShape(shape)
                .contentShape(shape)
                .overlay { shape.strokeBorder(Color(token: T.shared.borderPrimary)) }
            }
            .buttonStyle(.plain)
            .disabled(state.openingStylePhoto)
        }
    }

    private func grid(_ styles: [DesignStyle], photo: Bool = false) -> some View {
        TileGrid {
            ForEach(styles, id: \.id) { style in
                PhotoTile(name: style.name, picture: PictureFile.bundled("\(style.id).jpg"), chosen: state.styleId == style.id) { room.model.pickStyle(id: style.id) }
            }
            if photo { photoTile }
        }
    }
}

private struct TileGrid<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: T.shared.space3.pt)], spacing: T.shared.space3.pt) { content }
    }
}

/// The sample room in a style.
private struct PhotoTile: View {
    let name: String
    let picture: String?
    let chosen: Bool
    let action: () -> Void

    var body: some View {
        Choice(chosen: chosen, action: action) {
            VStack(alignment: .leading, spacing: 0) {
                RoomPicture(path: picture, maxEdge: 480).aspectRatio(4 / 3, contentMode: .fit).accessibilityHidden(true)
                Text(name).padding(T.shared.space3.pt)
            }
        }
    }
}

private struct SwatchTile: View {
    let name: String
    let swatches: [String]
    let chosen: Bool
    let action: () -> Void

    var body: some View {
        Choice(chosen: chosen, action: action) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 0) { ForEach(Array(swatches.enumerated()), id: \.offset) { Color(hex: $1) } }.frame(height: 56)
                Text(name).padding(T.shared.space3.pt)
            }
        }
    }
}

/// Optional choices, closed until asked for. What's chosen shows either way.
private struct Section<Content: View>: View {
    let title: String
    let value: String
    @ViewBuilder let content: Content
    @State private var open = false

    var body: some View {
        Button { open.toggle() } label: {
            HStack(spacing: T.shared.space3.pt) {
                Text(title).font(.system(.title2, design: .serif))
                Text(value).secondary().lineLimit(1).frame(maxWidth: .infinity, alignment: .trailing)
                Image(systemName: "chevron.down").rotationEffect(.degrees(open ? 180 : 0)).secondary().accessibilityHidden(true)
            }
            .frame(minHeight: 48)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.top, T.shared.space2.pt)
        .accessibilityLabel(title)
        .accessibilityValue("\(value), \(open ? "open" : "closed")")
        if open { content }
    }
}

private struct ColorChoices: View {
    let room: RoomStore
    private var state: RedesignState { room.state }

    var body: some View {
        Text("Optional. Used for furniture, fabrics and decor. Walls and floors stay as they are.").secondary()
        TileGrid {
            ForEach(state.paletteTiles, id: \.id) { tile in
                SwatchTile(name: tile.name, swatches: tile.swatches, chosen: state.paletteId == tile.id) { room.model.pickPalette(id: tile.id) }
            }
        }
        if state.picksColors {
            ForEach(Array(state.customColors.enumerated()), id: \.offset) { index, color in
                HStack {
                    ColorPicker(selection: Binding { Color(hex: color.hex) } set: { set(index, $0) }, supportsOpacity: false) { Text(color.name) }
                    if state.customColors.count > 1 {
                        Button("Remove") { room.model.removeColor(index: Int32(index)) }
                            .foregroundStyle(Color(token: T.shared.accentPrimary))
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Remove \(color.name)")
                    }
                }
                .frame(minHeight: 48)
            }
            if state.canAddColor { Button("Add a color") { room.model.addColor() }.buttonStyle(WideButton(primary: false)) }
        }
    }

    private func set(_ index: Int, _ color: Color) {
        if let hex = color.hex { room.model.setColor(index: Int32(index), hex: hex) }
    }
}

private struct ItemChoices: View {
    let room: RoomStore

    var body: some View {
        Text(room.state.itemsHint).secondary()
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: T.shared.space2.pt)], spacing: T.shared.space2.pt) {
            ForEach(Catalog.shared.roomItems, id: \.id) { item in
                let chosen = room.state.items.contains(item.id)
                Choice(chosen: chosen) { room.model.toggleItem(id: item.id) } label: {
                    HStack {
                        Text(item.name)
                        Spacer(minLength: 0)
                        if chosen { Image(systemName: "checkmark").foregroundStyle(Color(token: T.shared.accentPrimary)).accessibilityHidden(true) }
                    }
                    .padding(.horizontal, T.shared.space3.pt)
                    .frame(minHeight: 48)
                }
            }
        }
    }
}

struct PremiumSwitch: View {
    @Binding var isOn: Bool
    let signedIn: Bool
    let left: Int
    @Environment(PurchaseStore.self) private var purchases
    private var buys: Bool { signedIn && left == 0 && !isOn && purchases.state.sells }

    var body: some View {
        Toggle(isOn: buys ? Binding { false } set: { _ in _ = purchases.model.outOfPremium { isOn = true } } : $isOn) {
            Text("Use premium model").font(.headline)
            Text(signedIn ? "Higher fidelity. You have \(left > 0 ? "\(left)" : "none") left.\(buys ? " Tap to get more." : "")" : "Higher fidelity.").font(.subheadline).secondary()
        }
        .disabled(left == 0 && !isOn && !buys)
        .padding(.vertical, T.shared.space3.pt)
    }
}

/// What the page is for, always within reach.
private struct BottomBar<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) { content }
            .frame(maxWidth: 720)
            .padding(T.shared.space3.pt)
            .frame(maxWidth: .infinity)
            .background(Color(token: T.shared.bgSecondary))
    }
}

// MARK: - Quick Edit

/// One change to the photo as it is: nothing else to choose.
private struct QuickEditView: View {
    let room: RoomStore
    let area: AreaStore
    let premiumLeft: Int
    let onSignIn: () -> Void
    @State private var photo: UIImage?
    @FocusState private var typing: Bool
    private var state: RedesignState { room.state }

    var body: some View {
        Page {
            BackButton(room: room)
            Text("Quick edit").font(.system(.title, design: .serif)).accessibilityAddTraits(.isHeader)
            Text("Change one thing, or the whole room. Everything else stays as it is.").secondary()
            // All of the photo, with room left for what's under it.
            Color.clear.frame(height: 300).overlay {
                if let photo {
                    Button { area.model.open() } label: { Image(uiImage: photo).resizable().scaledToFit().clipShape(.rect(cornerRadius: T.shared.radiusLg.pt)) }
                        .buttonStyle(.plain).accessibilityLabel("Your room").accessibilityHint("Picks one thing in it")
                }
            }
            Button("Tap or brush one thing") { typing = false; area.model.open() }.buttonStyle(WideButton(primary: false)).disabled(state.busy)
            Text("Remove it, change it or paint it. Or describe a change to the room:").secondary()
            WordsBox(label: "Describe a change", hint: "e.g. paint the walls sage green", words: state.quickEdit, typing: $typing) {
                room.model.current().quickEdit
            } onType: { room.model.setQuickEdit(text: $0) }
            PremiumSwitch(isOn: Binding { state.quickEditPremium } set: { room.model.setQuickEditPremium(on: $0) }, signedIn: state.signedIn, left: premiumLeft)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            BottomBar {
                Problem(text: state.error)
                if state.signedIn {
                    Button(state.quickEditLabel) { typing = false; room.model.applyQuickEdit() }
                        .buttonStyle(WideButton()).disabled(!state.canApplyQuickEdit)
                } else {
                    Button("Sign in to apply", action: onSignIn).buttonStyle(WideButton())
                }
            }
        }
        .task(id: state.photo?.path) { photo = await PictureFile.read(state.photo?.path, maxEdge: 1600) }
    }
}

/// What to change, in words.
struct WordsBox: View {
    let label: String
    let hint: String
    var lines = 3
    let words: String
    let typing: FocusState<Bool>.Binding
    /// What the core has now.
    let live: () -> String
    let onType: (String) -> Void

    var body: some View {
        CoreTextField(label: label, hint: hint, axis: .vertical, words: words, live: live, onType: onType)
            .lineLimit(lines...max(lines, 8))
            .focused(typing)
            .padding(T.shared.space3.pt)
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: typing.wrappedValue ? T.shared.accentPrimary : T.shared.borderStrong)) }
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { typing.wrappedValue = false } }
            }
    }
}

// MARK: - Another light

/// One tap makes a version.
private struct LightMenu: View {
    let room: RoomStore

    var body: some View {
        Menu {
            SwiftUI.Section("See it in another light") {
                ForEach(Catalog.shared.lightingPresets, id: \.key) { light in
                    Button { room.model.relight(preset: light.key) } label: {
                        Text(light.label)
                        Text(light.hint)
                        Image(uiImage: Self.sky(light.key))
                    }
                }
            }
        } label: { Text("Light") }
            .menuOrder(.fixed)
            .buttonStyle(WideButton(primary: false))
    }

    /// A small sky for each light, so the list reads at a glance.
    private static func sky(_ key: String) -> UIImage {
        let (from, to, lamp): (String, String, String?) = switch key {
        case "morning": ("#dfe9f2", "#f6efe0", nil)
        case "daylight": ("#cfe5f7", "#ffffff", nil)
        case "golden": ("#f6c36b", "#e88a4a", nil)
        case "evening": ("#4b4f7a", "#b46f5a", "#f3b968")
        default: ("#141a33", "#2e3557", "#f0b45e")
        }
        let size = CGSize(width: 28, height: 28)
        return UIGraphicsImageRenderer(size: size).image { drawing in
            let context = drawing.cgContext
            UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 6).addClip()
            let colors = [from, to].map { UIColor(Color(hex: $0)).cgColor } as CFArray
            if let sky = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: nil) {
                context.drawLinearGradient(sky, start: CGPoint(x: 9, y: 0), end: CGPoint(x: 19, y: 28), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
            }
            if let lamp {
                context.setFillColor(UIColor(Color(hex: lamp)).cgColor)
                context.fillEllipse(in: CGRect(x: 14, y: 14, width: 11, height: 11))
            }
        }
        .withRenderingMode(.alwaysOriginal)
    }
}

// MARK: - The result

private struct ResultView: View {
    let room: RoomStore
    let area: AreaStore
    let arrange: ArrangeStore
    let shop: ShopStore
    let fengShui: FengShuiStore
    let share: ShareStore
    let premiumLeft: Int
    let onSignIn: () -> Void
    @State private var divider = 0.5
    private var state: RedesignState { room.state }

    var body: some View {
        Page {
            BackButton(room: room)
            if let name = state.roomName {
                RoomTitle(name: name, room: room)
            } else {
                Text("Your \(Text("design").italic().foregroundStyle(Color(token: T.shared.textAccent)))")
                    .font(.system(.title, design: .serif)).accessibilityAddTraits(.isHeader)
            }
            picture.clipShape(.rect(cornerRadius: T.shared.radiusLg.pt))
            Problem(text: state.error)
            if !state.generating {
                if state.error != nil { recovery }
                if !state.versions.isEmpty { SaveAndShare(room: room, share: share, onSignIn: onSignIn) }
                if let shown = state.shown {
                    Button("Edit one thing") { area.model.open() }.buttonStyle(WideButton(primary: false)).disabled(state.busy)
                    HStack(spacing: T.shared.space3.pt) {
                        if arrange.state.available { Button("Rearrange") { arrange.model.open() }.buttonStyle(WideButton(primary: false)) }
                        LightMenu(room: room)
                    }
                    .disabled(state.busy)
                    Button(fengShui.state.buttonLabel) { fengShui.model.open() }.buttonStyle(WideButton(primary: false)).accessibilityLabel(fengShui.state.buttonDescription)
                    if state.showsVersion {
                        HStack(spacing: T.shared.space3.pt) {
                            Button(state.upscaleLabel) { room.model.upscale() }.disabled(!state.canUpscale).accessibilityLabel(state.upscaleDescription)
                            if shop.state.list != nil { Button("Shop this look") { shop.model.open() } }
                        }
                        .buttonStyle(WideButton(primary: false))
                    }
                    versions(shown)
                    ChangeBox(room: room, premiumLeft: premiumLeft)
                }
                Button("Change style or options") { room.model.showOptions() }.buttonStyle(WideButton(primary: false))
            }
        }
        // One sheet for both: "Shop" goes from the piece to the list in it.
        .sheet(isPresented: Binding { shop.state.open || shop.state.menu != nil } set: { if !$0 { shop.close() } }) { ShopView(shop: shop, canChange: !state.busy) }
    }

    @ViewBuilder private var picture: some View {
        if state.generating {
            RoomPicture(path: (state.makingFrom ?? state.photo)?.path).aspectRatio(4 / 3, contentMode: .fit)
                .overlay {
                    VStack(spacing: T.shared.space3.pt) {
                        ProgressView().tint(.white).controlSize(.large)
                        Text(state.makingTitle).font(.headline)
                        Text("You can leave the app. It keeps going.")
                    }
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.white)
                    .padding(T.shared.space4.pt)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(token: T.shared.surfaceOverlay))
                }
                .accessibilityElement(children: .combine)
        } else if let shown = state.shown, let before = state.before {
            VStack(alignment: .leading, spacing: T.shared.space2.pt) {
                Text("Drag the divider to compare.").secondary()
                CompareView(before: before.path, after: shown.path, label: "\(before.label) on the left, \(shown.label) on the right", at: $divider)
                    .clipShape(.rect(cornerRadius: T.shared.radiusLg.pt))
                    .overlay { PieceMarkers(shop: shop, path: shown.path, divider: divider) }
                    .overlay(alignment: .bottomLeading) { beforeLabel(before) }
                    .overlay(alignment: .bottomTrailing) { Tag(shown.label) }
                    .overlay(alignment: .topLeading) { if let note = state.roomNote { RoomChanged(note: note, room: room).id(shown.id) } }
            }
        } else {
            RoomPicture(path: (state.shown ?? state.photo)?.path).aspectRatio(4 / 3, contentMode: .fit)
                .accessibilityElement().accessibilityLabel("Your room").accessibilityAddTraits(.isImage)
        }
    }

    /// What's on the left. With more to pick from, it's a menu.
    @ViewBuilder private func beforeLabel(_ before: Picture) -> some View {
        if state.comparable.count > 1 {
            Menu {
                Picker("Compare with", selection: Binding { before.id } set: { room.model.compareWith(id: $0) }) {
                    ForEach(state.comparable, id: \.id) { Text($0.label).tag($0.id) }
                }
            } label: { Tag("\(before.label) ▾") }
                .accessibilityLabel("Comparing with \(before.label)")
        } else {
            Tag(before.label)
        }
    }

    @ViewBuilder private var recovery: some View {
        if !state.signedIn {
            Button("Sign in", action: onSignIn).buttonStyle(WideButton())
        } else if state.canRetry {
            Button("Try again") { room.model.retry() }.buttonStyle(WideButton())
        }
        if state.canTryBackup {
            Button("Try the free backup model") { room.model.tryBackup() }.buttonStyle(WideButton(primary: false))
        }
    }

    /// The photo and its versions. The one picked is what the next change starts from.
    @ViewBuilder private func versions(_ shown: Picture) -> some View {
        Heading("Versions")
        ScrollViewReader { reader in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: T.shared.space2.pt) {
                    ForEach(state.pictures, id: \.id) { version in
                        Choice(chosen: version.id == shown.id) { room.model.showVersion(id: version.id) } label: {
                            VStack(spacing: 0) {
                                RoomPicture(path: version.path, maxEdge: 400).frame(width: 104, height: 78)
                                Text(version.label).font(.subheadline).padding(T.shared.space2.pt)
                            }
                        }
                    }
                }
                .padding(1) // the chosen one's border
            }
            .onChange(of: shown.id, initial: true) { withAnimation { reader.scrollTo(shown.id) } }
        }
    }
}

/// The room's name. Picking it renames the room.
private struct RoomTitle: View {
    let name: String
    let room: RoomStore
    @State private var renaming = false
    @State private var text = ""

    var body: some View {
        Button { text = name; renaming = true } label: {
            HStack(alignment: .firstTextBaseline) {
                Text(name).font(.system(.title, design: .serif)).multilineTextAlignment(.leading)
                Image(systemName: "pencil").foregroundStyle(Color(token: T.shared.accentPrimary)).accessibilityHidden(true)
            }
            .frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint("Renames this room")
        .alert("Name this room", isPresented: $renaming) {
            TextField("Room name", text: $text)
            Button("Save") { room.model.rename(text: text) }
            Button("Cancel", role: .cancel) {}
        }
    }
}

private struct SaveAndShare: View {
    let room: RoomStore
    let share: ShareStore
    let onSignIn: () -> Void
    /// What happened to the picture for the phone's photos.
    @State private var said: String?
    @Environment(\.openURL) private var openURL
    @State private var refused = false
    /// The design sheet, while it's being made and then on its way out.
    @State private var making = false
    @State private var sheet: URL?
    private var state: RedesignState { room.state }

    var body: some View {
        HStack(spacing: T.shared.space3.pt) {
            Menu {
                if state.signedIn {
                    Button(state.saveLabel, systemImage: state.canSave || state.saving ? "bookmark" : "bookmark.fill") { room.model.save() }.disabled(!state.canSave)
                } else {
                    Button("Sign in to save to my designs", systemImage: "bookmark", action: onSignIn)
                }
                Button("Save picture to this phone", systemImage: "square.and.arrow.down") { Task { await savePicture() } }
                Button { Task { await makeSheet() } } label: {
                    Text("Design sheet (PDF)")
                    Text("Before and after, colors and shopping list")
                    Image(systemName: "doc.richtext")
                }
            } label: { Text(state.saving ? "Saving…" : making ? "Making it…" : "Save") }
                .menuOrder(.fixed)
                .buttonStyle(WideButton(primary: false))
                .disabled(!state.showsVersion || state.saving || making)
                .sheet(isPresented: Binding { sheet != nil } set: { if !$0 { sheet = nil } }) { if let sheet { SendFile(file: sheet).presentationDetents([.medium, .large]) } }
            Button("Share") { share.model.open() }.buttonStyle(WideButton(primary: false))
        }
        .sheet(isPresented: Binding { share.state.open } set: { if !$0 { share.model.close() } }) { ShareView(share: share, onSignIn: onSignIn) }
        .alert("DecorAIt can’t add to your photos", isPresented: $refused) {
            Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
            Button("Not now", role: .cancel) {}
        } message: { Text("Allow it in Settings, under Photos, then save again.") }
        .onChange(of: state.shownId) { said = nil }
        if let text = said ?? state.notice {
            Text(text).secondary().onChange(of: text, initial: true) { AccessibilityNotification.Announcement(text).post() }
        }
        if let problem = state.saveProblem {
            Problem(text: problem)
            Button("Try again") { room.model.retrySave() }.foregroundStyle(Color(token: T.shared.accentPrimary)).frame(minHeight: 44)
        }
    }

    private func makeSheet() async {
        said = nil
        making = true
        defer { making = false }
        guard let path = try? await share.model.sheet() else { said = "The design sheet couldn’t be made. Try again in a moment."; return }
        sheet = URL(filePath: path)
    }

    private func savePicture() async {
        said = nil
        guard let path = try? await share.model.picture() else { said = "The picture wasn’t saved. Try again in a moment."; return }
        switch await PhoneAlbum.save(URL(filePath: path)) {
        case .saved: said = "Saved to your photos."
        case .refused: refused = true
        case .failed: said = "The picture wasn’t saved. Try again in a moment."
        }
    }
}

private struct ChangeBox: View {
    let room: RoomStore
    let premiumLeft: Int
    @FocusState private var typing: Bool
    private var state: RedesignState { room.state }

    var body: some View {
        Heading("What would you change?")
        Text("Describe it. Each change makes a new version, and earlier ones stay above.").secondary()
        if let note = state.baseNote {
            HStack {
                Text(note).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                Button("Use the latest") { room.model.showLatest() }
                    .foregroundStyle(Color(token: T.shared.accentPrimary)).frame(minHeight: 44)
            }
        }
        WordsBox(label: "What would you change?", hint: "e.g. make the walls a warm light grey, add more plants near the window…", words: state.change, typing: $typing) {
            room.model.current().change
        } onType: { room.model.setChange(text: $0) }
        PremiumSwitch(isOn: Binding { state.premium } set: { room.model.setPremium(on: $0) }, signedIn: state.signedIn, left: premiumLeft)
        if state.offersNext {
            Button(state.next.label) { typing = false; room.model.makeNext() }.buttonStyle(WideButton())
        }
    }
}

// MARK: - Pieces

/// A text field for words the core keeps. What's drawn (`words`) can be a few
/// letters behind the typing, so it only says that something changed: every
/// letter goes to the core at once, and what it has now (`live`) is what counts.
struct CoreTextField: View {
    let label: String
    let hint: String
    var axis: Axis = .horizontal
    let words: String
    let live: () -> String
    let onType: (String) -> Void
    @State private var text = ""

    var body: some View {
        TextField(label, text: Binding { text } set: { onType($0); text = live() }, prompt: Text(hint), axis: axis)
            .accessibilityLabel(label)
            .onChange(of: words, initial: true) { text = live() }
    }
}

private struct BackButton: View {
    let room: RoomStore
    var body: some View {
        Button { _ = room.model.back() } label: { Label("Back", systemImage: "chevron.left").frame(minHeight: 44).contentShape(.rect) }
            .foregroundStyle(Color(token: T.shared.accentPrimary))
    }
}

private struct Choice<Content: View>: View {
    let chosen: Bool
    let action: () -> Void
    @ViewBuilder let label: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        Button(action: action) {
            label.frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(token: chosen ? T.shared.accentPrimarySubtle : T.shared.bgSecondary))
                .clipShape(shape)
                .overlay { shape.strokeBorder(Color(token: chosen ? T.shared.accentPrimary : T.shared.borderSubtle), lineWidth: chosen ? 2 : 1) }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

/// A wall, window or door isn't where it was. What about it opens under the label.
private struct RoomChanged: View {
    let note: String
    let room: RoomStore
    @State private var open = false
    private var state: RedesignState { room.state }

    var body: some View {
        Button { open = true } label: {
            Label("Room changed", systemImage: "exclamationmark.triangle").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                .padding(.horizontal, T.shared.space3.pt).padding(.vertical, T.shared.space1.pt)
                .background(Color(token: T.shared.statusWarning), in: .capsule)
                .padding(T.shared.space2.pt)
                .frame(minHeight: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Says what changed")
        .popover(isPresented: $open) {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                Text("This version changed the room").font(.headline).accessibilityAddTraits(.isHeader)
                Text(note).secondary().fixedSize(horizontal: false, vertical: true)
                HStack(spacing: T.shared.space2.pt) {
                    if state.canRedoRoom {
                        Button("Try again") { open = false; room.model.redoRoom() }.buttonStyle(WideButton()).disabled(state.busy)
                    }
                    Button("Keep it") { open = false; room.model.keepRoom() }.buttonStyle(WideButton(primary: false))
                }
                if let cost = state.redoRoomCost { Text(cost).font(.footnote).secondary() }
            }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .padding(T.shared.space4.pt)
            .frame(width: 320)
            .presentationCompactAdaptation(.popover)
            .presentationBackground(Color(token: T.shared.bgPrimary)) // it's over a picture
        }
    }
}

private struct Tag: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(.subheadline).foregroundStyle(.white)
            .padding(.horizontal, T.shared.space2.pt).padding(.vertical, T.shared.space1.pt)
            .background(Color(token: T.shared.surfaceOverlay), in: .rect(cornerRadius: T.shared.radiusSm.pt))
            .padding(T.shared.space2.pt)
            .frame(minHeight: 44)
            .contentShape(.rect)
    }
}

struct Heading: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(.system(.title2, design: .serif)).padding(.top, T.shared.space4.pt).accessibilityAddTraits(.isHeader)
    }
}

struct Problem: View {
    let text: String?
    var body: some View {
        if let text {
            Text(text).foregroundStyle(Color(token: T.shared.statusError))
                .onChange(of: text, initial: true) { AccessibilityNotification.Announcement(text).post() }
        }
    }
}

extension View {
    func secondary() -> some View { foregroundStyle(Color(token: T.shared.textSecondary)) }
}
