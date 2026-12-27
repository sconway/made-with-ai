import DecoraitCore
import StoreKit
import StoreKitTest
import XCTest
@testable import DecorAIt

/// The App Store's side of buying, against Apple's practice store.
@MainActor
final class AppStoreTests: XCTestCase {
    private let user = "11111111-2222-4333-8444-555555555555"
    private var session: SKTestSession!
    private let store = AppStore()
    private var arrived: [StorePurchase] = []

    override func setUp() async throws {
        continueAfterFailure = false
        session = try SKTestSession(configurationFileNamed: "Practice")
        session.resetToDefaultState()
        session.clearTransactions()
        session.disableDialogs = true
        store.watch { [unowned self] in arrived.append($0) }
        // The simulator's store takes a moment to start.
        var found = 0
        for _ in 0..<40 where found < 4 {
            found = await products().count
            if found < 4 { try await Task.sleep(for: .milliseconds(250)) }
        }
        XCTAssertEqual(found, 4)
    }

    override func tearDown() async throws { session.clearTransactions() }

    private struct Box<T>: @unchecked Sendable { let value: T }
    private func ask<T>(_ call: (@escaping (T) -> Void) -> Void) async -> T {
        await withCheckedContinuation { (c: CheckedContinuation<Box<T>, Never>) in call { c.resume(returning: Box(value: $0)) } }.value
    }

    private func products() async -> [StoreProduct] { await ask { store.products(ids: Array(Sale.shared.ids), answer: $0) } }
    private func buy(_ id: String) async -> BuyResult { await ask { store.buy(id: id, account: user, answer: $0) } }
    private func owned() async -> [StorePurchase] { await ask { store.owned(restoring: false, answer: $0) } ?? [] }

    func testPrices() async {
        let pack = await products().first { $0.id == "app.decorait.tokens.50" }
        XCTAssertEqual(pack?.price, "$19.99")
        XCTAssertEqual(pack?.each, "$0.39")
    }

    func testTokensStayUntilTheyAreHandedOver() async {
        let result = await buy("app.decorait.tokens.10")
        XCTAssertEqual(result, .bought)
        XCTAssertEqual(arrived.first?.productId, "app.decorait.tokens.10")
        XCTAssertEqual(arrived.first?.account?.lowercased(), user)
        XCTAssertEqual(arrived.first?.receipt.split(separator: ".").count, 3, "signed by Apple, for the server")
        let waiting = await owned()
        XCTAssertEqual(waiting.map(\.finished), [false])
        let done: KotlinBoolean = await ask { store.finish(purchase: waiting[0], answer: $0) }
        XCTAssertTrue(done.boolValue)
        let after = await owned()
        XCTAssertTrue(after.isEmpty)
    }

    func testThePlanIsStillOwnedOnceHandedOver() async {
        let result = await buy(Sale.shared.PLAN)
        XCTAssertEqual(result, .bought)
        let waiting = await owned()
        XCTAssertEqual(waiting.map(\.finished), [false])
        let _: KotlinBoolean = await ask { store.finish(purchase: waiting[0], answer: $0) }
        let after = await owned()
        XCTAssertEqual(after.map(\.productId), [Sale.shared.PLAN])
        XCTAssertEqual(after.map(\.finished), [true])
    }

    func testAParentAgreesLater() async throws {
        session.askToBuyEnabled = true
        let result = await buy("app.decorait.tokens.20")
        XCTAssertEqual(result, .pending)
        XCTAssertTrue(arrived.isEmpty)
        let asked = try XCTUnwrap(session.allTransactions().first)
        try session.approveAskToBuyTransaction(identifier: asked.identifier)
        for _ in 0..<50 where arrived.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(arrived.map(\.productId), ["app.decorait.tokens.20"])
    }

    func testAFailureIsNotAPurchase() async throws {
        try await session.setSimulatedError(.generic(.networkError(URLError(.notConnectedToInternet))), forAPI: .purchase)
        let result = await buy("app.decorait.tokens.10")
        XCTAssertEqual(result, .failed)
        let waiting = await owned()
        XCTAssertTrue(waiting.isEmpty)
    }
}
