// `protocol/fixtures/positions.json` holds vectors computed by hand (F4). The
// TypeScript and Kotlin implementations reproduce every one; so must this, or
// the clients disagree about list order and no build notices.
import Testing

@testable import DielysCore

@Suite("Positions: golden vectors (F4)")
struct PositionVectorTests {
    private func vectors() throws -> JSONValue {
        try Fixtures.json("positions.json")
    }

    private func keys(_ group: String) throws -> [String] {
        guard let keys = try vectors()[group]?["keys"]?.array?.compactMap(\.string), !keys.isEmpty
        else { throw TestFailure("positions.json has no \(group) keys") }
        return keys
    }

    @Test("between reproduces every vector")
    func between() throws {
        guard let cases = try vectors()["between"]?.array, !cases.isEmpty else {
            throw TestFailure("positions.json has no between vectors")
        }
        for vector in cases {
            let before = vector["before"]?.string
            let after = vector["after"]?.string
            let result = try Position.between(before, after)
            #expect(
                result == vector["expected"]?.string,
                "between(\(before ?? "nil"), \(after ?? "nil"))"
            )
        }
    }

    @Test("the ordering vector is sorted by plain byte comparison")
    func ordering() throws {
        let keys = try keys("ordering")
        #expect(keys.reversed().sorted(by: precedesInCodeUnitOrder) == keys)
    }

    @Test("every key in the ordering vector is valid")
    func orderingKeysAreValid() throws {
        for key in try keys("ordering") {
            #expect(Position.isValid(key), "\(key)")
        }
    }

    @Test("every key in the invalid vector is rejected")
    func invalidKeys() throws {
        for key in try keys("invalid") {
            #expect(!Position.isValid(key), "\"\(key)\"")
        }
    }
}

@Suite("Positions")
struct PositionTests {
    @Test("an empty list starts at the documented first position")
    func first() throws {
        #expect(try Position.between(nil, nil) == Position.first)
    }

    @Test("the result is always strictly between its neighbours")
    func strictlyBetween() throws {
        var low = "a0"
        var high = "a1"
        // Halving the same gap over and over, from both sides.
        for round in 0..<200 {
            let middle = try Position.between(low, high)
            #expect(precedesInCodeUnitOrder(low, middle), "\(low) < \(middle)")
            #expect(precedesInCodeUnitOrder(middle, high), "\(middle) < \(high)")
            #expect(Position.isValid(middle))
            if round.isMultiple(of: 2) { low = middle } else { high = middle }
        }
    }

    @Test("neighbours out of order are refused")
    func outOfOrder() {
        #expect(throws: PositionError.self) { try Position.between("a1", "a0") }
        #expect(throws: PositionError.self) { try Position.between("a0", "a0") }
    }

    @Test("an invalid neighbour is refused rather than made into a key")
    func invalidNeighbour() {
        #expect(throws: PositionError.self) { try Position.between("a00", nil) }
        #expect(throws: PositionError.self) { try Position.between(nil, "!") }
    }

    @Test("appending keeps keys short and ordered across the length boundary")
    func appending() throws {
        var previous: String?
        var keys: [String] = []
        for _ in 0..<200 {
            let next = try Position.between(previous, nil)
            if let previous { #expect(precedesInCodeUnitOrder(previous, next)) }
            keys.append(next)
            previous = next
        }
        #expect(keys[0] == "a0")
        #expect(keys[61] == "az")
        #expect(keys[62] == "b00")
        #expect(keys.allSatisfy { $0.utf8.count <= 3 })
    }

    @Test("prepending keeps going below the first position")
    func prepending() throws {
        var next: String? = nil
        var keys: [String] = []
        for _ in 0..<200 {
            let key = try Position.between(nil, next)
            if let next { #expect(precedesInCodeUnitOrder(key, next)) }
            keys.append(key)
            next = key
        }
        #expect(keys.allSatisfy(Position.isValid))
    }

    @Test("betweenMany spreads keys instead of nesting them")
    func betweenMany() throws {
        let keys = try Position.betweenMany("a0", "a1", count: 100)
        #expect(keys.count == 100)
        #expect(keys == keys.sorted(by: precedesInCodeUnitOrder))
        #expect(Set(keys).count == 100)
        #expect(keys.allSatisfy { precedesInCodeUnitOrder("a0", $0) && precedesInCodeUnitOrder($0, "a1") })
        // One at a time between the same pair, the hundredth key would be far longer.
        #expect(keys.map(\.utf8.count).max() ?? 0 <= 5)
        #expect(try Position.betweenMany(nil, nil, count: 0).isEmpty)
        #expect(try Position.betweenMany(nil, nil, count: 3) == ["a0", "a1", "a2"])
    }

    @Test("a negative count is refused")
    func negativeCount() {
        #expect(throws: PositionError.self) { try Position.betweenMany(nil, nil, count: -1) }
    }

    @Test("a trailing zero is rejected: it is a second spelling of the same key")
    func trailingZero() {
        #expect(throws: PositionError.self) { try Position.validate("a00") }
        #expect(throws: PositionError.self) { try Position.validate("") }
    }
}

@Suite("Ids and timestamps")
struct IdentifierTests {
    @Test("a timestamp is ISO 8601 in UTC with milliseconds")
    func timestamps() {
        #expect(Timestamp.iso8601(milliseconds: 0) == "1970-01-01T00:00:00.000Z")
        #expect(Timestamp.iso8601(milliseconds: 1_788_858_000_000) == "2026-09-08T09:00:00.000Z")
        #expect(Timestamp.iso8601(milliseconds: 1_835_481_599_999) == "2028-02-29T23:59:59.999Z")
        #expect(Timestamp.iso8601(milliseconds: 946_684_800_000) == "2000-01-01T00:00:00.000Z")
        #expect(Timestamp.iso8601(milliseconds: 4_107_587_415_007) == "2100-03-01T12:30:15.007Z")
        #expect(Timestamp.iso8601(milliseconds: -1) == "1969-12-31T23:59:59.999Z")
        #expect(Timestamp.iso8601(milliseconds: 1_760_000_000_000) == "2025-10-09T08:53:20.000Z")
    }

    @Test("an id is a UUIDv7")
    func shape() {
        let id = UUID7.make(now: 1_760_000_000_000)
        let bytes = Array(id.utf8)
        #expect(bytes.count == 36)
        #expect([8, 13, 18, 23].allSatisfy { bytes[$0] == UInt8(ascii: "-") })
        #expect(bytes[14] == UInt8(ascii: "7"))
        #expect("89ab".utf8.contains(bytes[19]))
        #expect(id == id.lowercased())
        // The first 48 bits are the time: 1760000000000 is 0x199c82cc000.
        #expect(id.hasPrefix("0199c82c-c000-7"))
    }

    @Test("ids made later sort later, and no two are the same")
    func ordering() {
        let earlier = UUID7.make(now: 1_760_000_000_000)
        let later = UUID7.make(now: 1_760_000_000_001)
        #expect(precedesInCodeUnitOrder(earlier, later))
        let many = Set((0..<1000).map { _ in UUID7.make(now: 1_760_000_000_000) })
        #expect(many.count == 1000)
    }
}
