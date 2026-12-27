import DecoraitCore
import StoreKit
import UIKit

/// The App Store. Kotlin calls it on the main thread, and is answered there.
final class AppStore: NSObject, StoreFront, @unchecked Sendable {
    let name = "apple"
    let title = "the App Store"
    @MainActor private var products: [String: Product] = [:]
    /// Not finished yet, by the id Kotlin knows them by.
    @MainActor private var open: [String: Transaction] = [:]
    @MainActor private var onPurchase: ((StorePurchase) -> Void)?

    /// Kotlin's callbacks aren't marked Sendable; they never leave the main thread.
    private struct Answer<T>: @unchecked Sendable { let give: (T) -> Void }

    func watch(onPurchase: @escaping (StorePurchase) -> Void) {
        let answer = Answer(give: onPurchase)
        Task { @MainActor in
            self.onPurchase = answer.give
            for await result in Transaction.updates {
                if let purchase = self.purchase(result) { answer.give(purchase) }
            }
        }
    }

    func products(ids: [String], answer: @escaping ([StoreProduct]) -> Void) {
        let answer = Answer(give: answer)
        Task { @MainActor in
            let found = (try? await Product.products(for: ids)) ?? []
            self.products = Dictionary(uniqueKeysWithValues: found.map { ($0.id, $0) })
            answer.give(found.map { product in
                let tokens = Int(Sale.shared.tokens(id: product.id))
                let each = tokens > 0 ? (product.price / Decimal(tokens)).formatted(product.priceFormatStyle.rounded(rule: .down)) : nil
                return StoreProduct(id: product.id, price: product.displayPrice, each: each)
            })
        }
    }

    func buy(id: String, account: String, answer: @escaping (BuyResult) -> Void) {
        let answer = Answer(give: answer)
        Task { @MainActor in
            let scenes = UIApplication.shared.connectedScenes
            guard let product = self.products[id], let user = UUID(uuidString: account),
                  let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return answer.give(.failed) }
            do {
                switch try await product.purchase(confirmIn: scene, options: [.appAccountToken(user)]) {
                case let .success(result):
                    guard let purchase = self.purchase(result) else { return answer.give(.failed) }
                    self.onPurchase?(purchase)
                    answer.give(.bought)
                case .userCancelled: answer.give(.cancelled)
                case .pending: answer.give(.pending)
                @unknown default: answer.give(.failed)
                }
            } catch { answer.give(.failed) }
        }
    }

    func owned(restoring: Bool, answer: @escaping ([StorePurchase]?) -> Void) {
        let answer = Answer(give: answer)
        Task { @MainActor in
            // Asks them to sign in, so only when they have asked for it.
            if restoring { do { try await StoreKit.AppStore.sync() } catch { return answer.give(nil) } }
            var all: [String: StorePurchase] = [:]
            for await result in Transaction.currentEntitlements {
                if let purchase = self.purchase(result, finished: true) { all[purchase.id] = purchase }
            }
            for await result in Transaction.unfinished {
                if let purchase = self.purchase(result) { all[purchase.id] = purchase }
            }
            answer.give(Array(all.values))
        }
    }

    func finish(purchase: StorePurchase, answer: @escaping (KotlinBoolean) -> Void) {
        let answer = Answer(give: answer)
        let id = purchase.id
        Task { @MainActor in
            await self.open.removeValue(forKey: id)?.finish()
            answer.give(true)
        }
    }

    /// nil if Apple didn't sign it, or it was refunded or taken back: Apple tells the server about those.
    @MainActor private func purchase(_ result: VerificationResult<Transaction>, finished: Bool = false) -> StorePurchase? {
        guard case let .verified(transaction) = result else { return nil }
        guard transaction.revocationDate == nil else { Task { await transaction.finish() }; return nil }
        let id = String(transaction.id)
        if !finished { open[id] = transaction }
        return StorePurchase(id: id, productId: transaction.productID, receipt: result.jwsRepresentation, account: transaction.appAccountToken?.uuidString, finished: finished, pending: false)
    }
}
