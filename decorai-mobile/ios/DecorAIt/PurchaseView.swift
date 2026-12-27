import DecoraitCore
import StoreKit
import SwiftUI

extension View {
    /// Over whichever screen is in front: a sheet can't open under another one.
    func sellsHere(_ purchases: PurchaseStore, when front: Bool = true) -> some View {
        environment(purchases)
            .sheet(isPresented: Binding { front && purchases.state.open } set: { if !$0, front { purchases.model.close() } }) { PurchaseView(purchases: purchases) }
    }
}

/// Every way to pay, and why it's being shown.
struct PurchaseView: View {
    let purchases: PurchaseStore
    @State private var managing = false
    private var state: PurchaseState { purchases.state }

    var body: some View {
        NavigationStack {
            Page {
                if let done = state.done { thanks(done) } else if let words = state.words { offers(words) }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { purchases.model.close() } } }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(Color(token: T.shared.bgPrimary))
        }
        .manageSubscriptionsSheet(isPresented: $managing)
        .onChange(of: state.done) { _, new in say(new) }
        .onChange(of: state.error) { _, new in say(new) }
        .onChange(of: state.notice) { _, new in say(new) }
        .onChange(of: state.busy) { _, new in if new != nil { say(state.busyWords) } }
    }

    private func say(_ words: String?) { if let words { AccessibilityNotification.Announcement(words).post() } }

    @ViewBuilder private func thanks(_ done: String) -> some View {
        title("Thank you")
        Text(done)
        if let balance = state.balance { Text("You have \(balance).").secondary() }
        Button("Done") { purchases.model.close() }.buttonStyle(WideButton())
    }

    @ViewBuilder private func offers(_ words: GateWords) -> some View {
        title(words.title)
        if let blocked = words.blocked { Text(blocked) }
        Text(words.cost).font(.subheadline).secondary()
        if let next = words.next { Text(next).font(.subheadline).secondary() }
        if let balance = state.balance { Text("You have \(balance).").font(.subheadline.weight(.medium)) }
        if state.busy != nil { HStack(spacing: T.shared.space3.pt) { ProgressView(); Text(state.busyWords) } }
        Problem(text: state.error)
        if state.canRetry { Button("Try again") { purchases.model.retry() }.buttonStyle(WideButton()).disabled(state.busy != nil) }
        if let notice = state.notice { Text(notice) }
        if state.loading, state.packs.isEmpty, state.planPrice == nil {
            Text("Getting today’s prices…").secondary()
        } else if state.nothingOnSale {
            Text("Nothing can be bought right now. Check your connection and that you’re signed in to the App Store, then open this again.").secondary()
        } else if words.tokensFirst { packs(words); plan(words) } else { plan(words); packs(words) }
        if state.subscribed {
            if state.planIsHere { Button("Change or cancel your plan") { managing = true }.buttonStyle(WideButton(primary: false)) } else if !state.loading {
                Text("Your monthly plan wasn’t bought with this Apple account. Change or cancel it where you bought it.").font(.subheadline).secondary()
            }
        }
        ViewThatFits {
            HStack(spacing: T.shared.space4.pt) { links }
            VStack(alignment: .leading, spacing: 0) { links }
        }
        .font(.subheadline)
        .foregroundStyle(Color(token: T.shared.accentPrimary))
    }

    @ViewBuilder private var links: some View {
        Button("Restore purchases") { purchases.model.restore() }.disabled(state.busy != nil).frame(minHeight: 44)
        if let terms = URL(string: state.termsUrl) { Link("Terms", destination: terms).frame(minHeight: 44) }
        if let privacy = URL(string: state.privacyUrl) { Link("Privacy Policy", destination: privacy).frame(minHeight: 44) }
    }

    @ViewBuilder private func packs(_ words: GateWords) -> some View {
        if words.showTokens, !state.packs.isEmpty {
            option("Token packs", best: words.recommends && words.tokensFirst) {
                Text("One token is one premium design. Pay once; there’s no subscription.").font(.subheadline).secondary()
                ForEach(state.packs, id: \.id) { pack in
                    let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
                    Button { purchases.model.buy(id: pack.id) } label: {
                        HStack { Text(pack.name).font(.headline); Spacer(); Text(pack.price) }
                            .padding(.horizontal, T.shared.space3.pt)
                            .frame(minHeight: 48)
                            .background(Color(token: T.shared.bgPrimary), in: shape)
                            .contentShape(shape)
                            .overlay { shape.strokeBorder(Color(token: T.shared.borderStrong)) }
                    }
                    .buttonStyle(.plain)
                    .disabled(state.busy != nil)
                }
            }
        }
    }

    @ViewBuilder private func plan(_ words: GateWords) -> some View {
        if words.showPlan, !state.subscribed, let price = state.planPrice {
            option("Monthly plan", best: words.recommends && !words.tokensFirst) {
                Text("\(price) / month").font(.title3.weight(.semibold))
                ForEach(words.planPoints, id: \.self) { point in
                    HStack(alignment: .firstTextBaseline) { Text("•").accessibilityHidden(true); Text(point) }.font(.subheadline)
                }
                Button("Subscribe") { purchases.model.buy(id: Sale.shared.PLAN) }.buttonStyle(WideButton()).disabled(state.busy != nil)
                Text(state.planTerms).font(.subheadline).secondary()
            }
        }
    }

    private func option(_ name: String, best: Bool, @ViewBuilder content: () -> some View) -> some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        return VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            HStack {
                Text(name).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                if best { Text("Best for this").font(.subheadline.weight(.medium)).foregroundStyle(Color(token: T.shared.accentPrimary)) }
            }
            content()
        }
        .padding(T.shared.space4.pt)
        .background(Color(token: T.shared.bgSecondary), in: shape)
        .overlay { shape.strokeBorder(Color(token: best ? T.shared.accentPrimary : T.shared.borderPrimary), lineWidth: best ? 2 : 1) }
    }

    private func title(_ text: String) -> some View {
        Text(text).font(.system(.title2, design: .serif)).accessibilityAddTraits(.isHeader)
    }
}
