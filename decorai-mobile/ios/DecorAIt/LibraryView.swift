import DecoraitCore
import SwiftUI

/// Everything the account keeps: rooms and saved designs.
struct LibraryView: View {
    let library: LibraryStore
    let room: RoomStore
    let onSignIn: () -> Void
    let onNew: () -> Void
    @State private var opening: KeptItem?
    @State private var deleting: KeptItem?
    @Environment(PurchaseStore.self) private var purchases
    private var state: LibraryState { library.state }

    var body: some View {
        NavigationStack {
            list
                .navigationTitle("All designs") // what Back says on a design's page
                .toolbarVisibility(.hidden, for: .navigationBar)
                .navigationDestination(isPresented: Binding { state.details != nil } set: { if !$0, state.details != nil { library.model.closeDetails() } }) {
                    DetailsView(library: library) { open($0) } onDelete: { deleting = $0 }
                }
        }
        .alert("Open “\(opening?.name ?? "")”?", isPresented: Binding { opening != nil } set: { if !$0 { opening = nil } }, presenting: opening) { item in
            Button("Open") { library.model.open(id: item.id) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text(room.state.unsavedWarning) }
        .alert("Delete “\(deleting?.name ?? "")”?", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, presenting: deleting) { item in
            Button("Delete", role: .destructive) { library.model.delete(id: item.id) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text(state.deleteWarning) }
    }

    private func open(_ item: KeptItem) {
        if room.state.unsaved == 0 { library.model.open(id: item.id) } else { opening = item }
    }

    private var list: some View {
        Page {
            Text("Your library").font(.system(.title, design: .serif)).accessibilityAddTraits(.isHeader)
            if state.signedIn {
                if state.roomsEnabled {
                    Picker("Show", selection: Binding { state.tab } set: { library.model.show(tab: $0) }) {
                        ForEach(LibraryTab.entries, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                if let status = state.status {
                    Text(status).font(.subheadline).secondary()
                    if purchases.state.sells, !purchases.state.subscribed { Button("Keep more") { _ = purchases.model.open(gate: .library, then: nil) }.foregroundStyle(Color(token: T.shared.accentPrimary)).frame(minHeight: 44) }
                }
                if state.offersSearch { search }
                Problem(text: state.error)
            }
            if state.items.isEmpty {
                if state.loading { ProgressView().frame(maxWidth: .infinity).padding(T.shared.space6.pt) } else { empty }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: T.shared.space3.pt, alignment: .top)], spacing: T.shared.space3.pt) {
                ForEach(state.items, id: \.id) { item in
                    LibraryCard(item: item, library: library) {
                        if state.tab == .designs { library.model.look(id: item.id) } else { open(item) }
                    } onDelete: { deleting = item }
                        .onAppear { if item.id == state.items.last?.id { library.model.loadMore() } }
                }
            }
            if state.loading, !state.items.isEmpty, state.hasMore { ProgressView().frame(maxWidth: .infinity) }
        }
        .refreshable { library.model.refresh() }
        .onAppear { library.model.refresh() }
        .onChange(of: state.signedIn) { library.model.refresh() }
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .background(Color(token: T.shared.bgPrimary))
    }

    private var search: some View {
        let label = "Search \(state.tab.label.lowercased())"
        return CoreTextField(label: label, hint: label, words: state.query) { library.model.current().query } onType: { library.model.search(text: $0) }
            .autocorrectionDisabled()
            .submitLabel(.search)
            .padding(T.shared.space3.pt)
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: T.shared.borderStrong)) }
    }

    private var empty: some View {
        VStack(spacing: T.shared.space3.pt) {
            Text(state.emptyTitle).font(.headline)
            Text(state.emptyText).secondary()
            if !state.signedIn {
                Button("Sign in", action: onSignIn).buttonStyle(WideButton())
            } else if state.failed {
                Button("Try again") { library.model.refresh() }.buttonStyle(WideButton())
            } else if !state.query.isEmpty {
                Button("Clear search") { library.model.search(text: "") }.buttonStyle(WideButton(primary: false))
            } else {
                Button("Redesign a room", action: onNew).buttonStyle(WideButton())
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, T.shared.space6.pt)
    }
}

/// A design up close: what it is and how it was made, before it's opened.
private struct DetailsView: View {
    let library: LibraryStore
    let onOpen: (KeptItem) -> Void
    let onDelete: (KeptItem) -> Void
    /// Kept while the page slides away.
    @State private var details: DesignDetails?
    @State private var photo: UIImage?
    private var opening: Bool { library.state.openingId != nil }

    var body: some View {
        Page {
            if let details {
                let item = details.item
                Color.clear.frame(height: 300).overlay {
                    if let photo {
                        Image(uiImage: photo).resizable().scaledToFit().clipShape(.rect(cornerRadius: T.shared.radiusLg.pt)).accessibilityLabel(item.name)
                    }
                }
                Text(item.name).font(.system(.title, design: .serif)).accessibilityAddTraits(.isHeader)
                Problem(text: library.state.error)
                Button(opening ? "Opening…" : "Open in results") { onOpen(item) }.buttonStyle(WideButton()).disabled(opening)
                Button("Delete") { onDelete(item) }.buttonStyle(WideButton(primary: false)).disabled(opening)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(details.rows, id: \.label) { row in
                        Divider()
                        HStack(alignment: .firstTextBaseline, spacing: T.shared.space4.pt) {
                            Text(row.label).secondary()
                            Text(row.value).multilineTextAlignment(.trailing).frame(maxWidth: .infinity, alignment: .trailing)
                        }
                        .padding(.vertical, T.shared.space3.pt)
                        .accessibilityElement(children: .combine)
                    }
                    if let prompt = details.prompt {
                        Divider()
                        Text("Prompt").secondary().padding(.top, T.shared.space3.pt).padding(.bottom, T.shared.space1.pt).accessibilityAddTraits(.isHeader)
                        Text(prompt)
                    }
                }
            }
        }
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .background(Color(token: T.shared.bgPrimary))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(.visible, for: .navigationBar)
        .onChange(of: library.state.details, initial: true) { _, now in if let now { details = now } }
        .task(id: details?.item.picture) {
            guard let address = details?.item.picture, let path = try? await library.model.picture(url: address) else { return }
            photo = await PictureFile.read(path, maxEdge: 1600)
        }
    }
}

private struct LibraryCard: View {
    let item: KeptItem
    let library: LibraryStore
    let onOpen: () -> Void
    let onDelete: () -> Void
    @State private var path: String?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        VStack(alignment: .leading, spacing: 0) {
            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: 0) {
                    RoomPicture(path: path, maxEdge: 640).aspectRatio(4 / 3, contentMode: .fit)
                        .overlay {
                            if library.state.openingId == item.id {
                                ProgressView().tint(.white).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(token: T.shared.surfaceOverlay))
                            }
                        }
                    Text(item.name).font(.headline).lineLimit(1).padding(.horizontal, T.shared.space3.pt).padding(.top, T.shared.space2.pt)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(library.state.openingId != nil)
            .accessibilityLabel("\(item.name), \(item.line)")
            .accessibilityHint(library.state.tab == .designs ? "Shows its details" : "")
            HStack(spacing: 0) {
                Text(item.line).font(.subheadline).secondary().lineLimit(2).frame(maxWidth: .infinity, alignment: .leading).accessibilityHidden(true)
                Menu { Button("Delete", systemImage: "trash", role: .destructive, action: onDelete) } label: {
                    Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("More for \(item.name)")
            }
            .padding(.leading, T.shared.space3.pt)
        }
        .background(Color(token: T.shared.bgSecondary))
        .clipShape(shape)
        .overlay { shape.strokeBorder(Color(token: T.shared.borderSubtle)) }
        .task(id: item.picture) {
            guard let address = item.picture else { return }
            path = try? await library.model.picture(url: address)
        }
    }
}
