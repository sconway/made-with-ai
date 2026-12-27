import AuthenticationServices
import DecoraitCore
import SwiftUI

struct RootView: View {
    let account: AccountStore
    let purchases: PurchaseStore
    let room: RoomStore
    let area: AreaStore
    let arrange: ArrangeStore
    let shop: ShopStore
    let fengShui: FengShuiStore
    let library: LibraryStore
    let share: ShareStore
    let plans: PlanStore
    let renders: RenderStore
    let builds: WoodStore
    @State private var tab = Screen.design
    /// Sent to sign in from another screen: back to it once that's done.
    @State private var returnTo: Screen?

    private var sells: Bool { purchases.state.sells }
    private enum Screen { case design, plans, build, library, account }
    @Environment(\.webAuthenticationSession) private var browser

    var body: some View {
        TabView(selection: $tab) {
            Tab("Design", systemImage: "house", value: Screen.design) {
                DesignView(purchases: purchases, room: room, area: area, arrange: arrange, shop: shop, fengShui: fengShui, share: share, premiumLeft: Int(account.state.premiumLeft)) { signIn(from: .design) }
            }
            Tab("Plans", systemImage: "square.split.bottomrightquarter", value: Screen.plans) {
                PlanView(plans: plans, renders: renders) { signIn(from: .plans) }
            }
            Tab("Build", systemImage: "cube", value: Screen.build) { WoodworkingView(wood: builds) { signIn(from: .build) } }
            Tab("Library", systemImage: "square.grid.2x2", value: Screen.library) {
                LibraryView(library: library, room: room) { signIn(from: .library) } onNew: { tab = .design }
            }
            Tab("Account", systemImage: "person", value: Screen.account) { AccountView(account: account, onPlans: sells ? { _ = purchases.model.open(gate: .plans, then: nil) } : nil) }
        }
        .sellsHere(purchases, when: !fengShui.state.open)
        .onChange(of: tab) { if tab != .account { returnTo = nil } }
        .onChange(of: account.state.signedIn) { _, signedIn in if signedIn, let returnTo { tab = returnTo } }
        .onChange(of: library.state.opened) { _, opened in
            if opened { library.model.shown(); tab = .design }
        }
        .task(id: account.state.openInBrowser) {
            guard let text = account.state.openInBrowser, let url = URL(string: text) else { return }
            // Not in this task: clearing the address would cancel it.
            Task { await signIn(at: url) }
            account.model.browserOpened()
        }
    }

    private func signIn(from screen: Screen) {
        share.model.close()
        fengShui.model.close()
        returnTo = screen
        tab = .account
    }

    private func signIn(at url: URL) async {
        do {
            let back = try await browser.authenticate(using: url, callback: .customScheme("app.decorait"), additionalHeaderFields: [:])
            account.model.opened(url: back.absoluteString)
        } catch { /* they closed it */ }
    }
}
