// The rules the screens lean on that are not about the replica: which colour a
// list wears, and what a drag means.
import DielysDesign
import Testing

@testable import DielysCore

@Suite("List colours")
struct ListColoursTests {
    @Test("there are as many as the palette has")
    func count() {
        #expect(Accents.all.count == ListColours.count)
    }

    @Test("lists that arrive together spread across the palette, in its order")
    func spread() {
        let ids = ["a", "b", "c"]
        #expect(ListColours.assign(to: ids, given: [:]) == ["a": 0, "b": 1, "c": 2])
    }

    @Test("a chosen colour is kept, and a new list avoids it")
    func keepsChoice() {
        #expect(ListColours.assign(to: ["a", "b"], given: ["a": 0]) == ["a": 0, "b": 1])
        #expect(ListColours.assign(to: ["a"], given: ["a": 5]) == ["a": 5])
    }

    @Test("a colour worn only by a list that is gone counts as free")
    func goneListsDoNotCount() {
        #expect(ListColours.assign(to: ["b"], given: ["gone": 0])["b"] == 0)
    }

    @Test("the stand-in colour is the web client's, and always in range")
    func hashed() {
        // ((97 * 31) + 98) = 3105, and 3105 mod 8 = 1.
        #expect(ListColours.hashed("ab") == 1)
        for id in ["", "0198f0c2-7a11-7c3e-9d52-3b1f6a0e4d77", "zzzzzzzzzzzzzzzz"] {
            #expect((0..<ListColours.count).contains(ListColours.hashed(id)))
        }
    }
}

@Suite("Where a drag lands")
struct LandingTests {
    private let ids = ["a", "b", "c", "d"]

    @Test("down, up, to either end")
    func moves() {
        #expect(Ordering.landing(in: ids, from: 0, to: 2) == .init(id: "a", after: "b", before: "c"))
        #expect(Ordering.landing(in: ids, from: 3, to: 1) == .init(id: "d", after: "a", before: "b"))
        #expect(Ordering.landing(in: ids, from: 2, to: 0) == .init(id: "c", after: nil, before: "a"))
        #expect(Ordering.landing(in: ids, from: 1, to: 4) == .init(id: "b", after: "d", before: nil))
    }

    @Test("dropped where it was, or nowhere, is no move")
    func noMove() {
        #expect(Ordering.landing(in: ids, from: 1, to: 1) == nil)
        #expect(Ordering.landing(in: ids, from: 1, to: 2) == nil)
        #expect(Ordering.landing(in: ids, from: 9, to: 0) == nil)
        #expect(Ordering.landing(in: [], from: 0, to: 0) == nil)
    }
}
