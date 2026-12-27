import DecoraitCore
import SwiftUI

@main
struct DecorAItApp: App {
    @State private var account: AccountStore
    @State private var purchases: PurchaseStore
    @State private var room: RoomStore
    @State private var area: AreaStore
    @State private var arrange: ArrangeStore
    @State private var shop: ShopStore
    @State private var fengShui: FengShuiStore
    @State private var library: LibraryStore
    @State private var share: ShareStore
    @State private var plans: PlanStore
    @State private var renders: RenderStore
    @State private var builds: WoodStore
    @Environment(\.scenePhase) private var phase

    init() {
        let core = AppCore.make()
        account = AccountStore(core: core)
        purchases = PurchaseStore(core: core)
        room = RoomStore(core: core)
        area = AreaStore(core: core)
        arrange = ArrangeStore(core: core)
        shop = ShopStore(core: core)
        fengShui = FengShuiStore(core: core)
        library = LibraryStore(core: core)
        share = ShareStore(core: core)
        plans = PlanStore(core: core)
        renders = RenderStore(core: core)
        builds = WoodStore(core: core)
    }

    var body: some Scene {
        WindowGroup {
            RootView(account: account, purchases: purchases, room: room, area: area, arrange: arrange, shop: shop, fengShui: fengShui, library: library, share: share, plans: plans, renders: renders, builds: builds)
                .tint(Color(token: Tokens.shared.accentPrimary))
                .preferredColorScheme(.light) // as the web app is
                .onOpenURL { account.model.opened(url: $0.absoluteString) }
                .onChange(of: phase) { old, new in
                    if old == .background, new != .background { account.model.refresh(); purchases.model.catchUp() }
                }
        }
    }
}

enum AppCore {
    /// Once, at launch.
    static func make() -> Decorait {
        guard let url = Bundle.main.object(forInfoDictionaryKey: "APIBaseURL") as? String, !url.isEmpty else {
            fatalError("APIBaseURL is missing: set API_BASE_URL in ios/Config")
        }
        var folder = URL.applicationSupportDirectory.appending(path: "decorait", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // Rooms are kept on the account; the one in progress needn't fill someone's iCloud.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        // Tools the server is still trying out.
        #if DEBUG
            let previews = true
        #else
            let previews = false
        #endif
        return CreateKt.createDecorait(baseUrl: url, dataDir: folder.path(percentEncoded: false), cacheDir: URL.cachesDirectory.appending(path: "decorait").path(percentEncoded: false), secureStore: KeychainStore(), previews: previews, store: AppStore())
    }
}

/// The shared account logic, as something SwiftUI redraws for.
@MainActor @Observable
final class AccountStore {
    let model: AccountModel
    private(set) var state: AccountState
    @ObservationIgnored private let core: Decorait
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        self.core = core
        model = core.account
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// What's on sale, the same way.
@MainActor @Observable
final class PurchaseStore {
    let model: PurchaseModel
    private(set) var state: PurchaseState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.purchases
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// The shared redesign logic, the same way.
@MainActor @Observable
final class RoomStore {
    let model: RedesignModel
    private(set) var state: RedesignState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.redesign
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// The one-thing editor, the same way.
@MainActor @Observable
final class AreaStore {
    let model: AreaModel
    private(set) var state: AreaState
    /// What's selected, or the paint chosen for it, to lay over the picture.
    private(set) var overlay: UIImage?
    @ObservationIgnored private var drawn: Pixels?
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.area
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.show(state) }
        }
    }

    private func show(_ new: AreaState) {
        let pixels = new.preview ?? new.overlay
        if pixels !== drawn {
            drawn = pixels
            overlay = pixels?.toUIImage()
        }
        state = new
    }
}

/// Moving the furniture, the same way.
@MainActor @Observable
final class ArrangeStore {
    let model: ArrangeModel
    private(set) var state: ArrangeState
    /// Each is turned into a picture for the screen once, and dropped when it's gone.
    @ObservationIgnored private var drawn: [ObjectIdentifier: (pixels: Pixels, image: UIImage?)] = [:]
    @ObservationIgnored private var task = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.arrange
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.show(state) }
        }
    }

    func image(_ pixels: Pixels) -> UIImage? { drawn[ObjectIdentifier(pixels)]?.image }

    private func show(_ new: ArrangeState) {
        var kept: [ObjectIdentifier: (pixels: Pixels, image: UIImage?)] = [:]
        for pixels in new.layers.map(\.pixels) + [new.room, new.outline?.pixels].compactMap({ $0 }) {
            let id = ObjectIdentifier(pixels)
            kept[id] = drawn[id] ?? (pixels, pixels.toUIImage())
        }
        drawn = kept
        // It's paid for: if they leave the app, it gets what time there is to finish.
        if new.applying, task == .invalid {
            task = UIApplication.shared.beginBackgroundTask(withName: "Rearrange") { [weak self] in self?.rest() }
        } else if !new.applying {
            rest()
        }
        state = new
    }

    private func rest() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

/// What's in a design, and where to look for it, the same way.
@MainActor @Observable
final class ShopStore {
    let model: ShopModel
    private(set) var state: ShopState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.shop
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }

    func close() {
        model.closePiece()
        model.close()
    }
}

/// The feng shui report, the same way.
@MainActor @Observable
final class FengShuiStore {
    let model: FengShuiModel
    private(set) var state: FengShuiState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.fengShui
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// What the account keeps, the same way.
@MainActor @Observable
final class LibraryStore {
    let model: LibraryModel
    private(set) var state: LibraryState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.library
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// Sending a design out, the same way.
@MainActor @Observable
final class ShareStore {
    let model: ShareModel
    private(set) var state: ShareState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.share
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// The floor plans, the same way.
@MainActor @Observable
final class PlanStore {
    let model: PlanModel
    private(set) var state: PlanState
    /// A DXF or PDF file being looked through.
    private(set) var importing: ImportState
    @ObservationIgnored private var watch: Watch?
    @ObservationIgnored private var watchImport: Watch?

    init(core: Decorait) {
        model = core.plans
        state = model.current()
        importing = model.importer.current()
        watchImport = model.importer.watch { [weak self] state in
            MainActor.assumeIsolated { self?.importing = state }
        }
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// Woodworking, the same way.
@MainActor @Observable
final class WoodStore {
    let model: WoodModel
    private(set) var state: WoodState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.builds
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}

/// Pictures of a plan's rooms, the same way.
@MainActor @Observable
final class RenderStore {
    let model: RoomModel
    private(set) var state: RoomState
    @ObservationIgnored private var watch: Watch?

    init(core: Decorait) {
        model = core.rooms
        state = model.current()
        watch = model.watch { [weak self] state in
            MainActor.assumeIsolated { self?.state = state }
        }
    }
}
