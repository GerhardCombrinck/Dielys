// Fractional indexing (F5.5): a straight port of `server/src/domain/position.ts`,
// which has the full rationale for the scheme, by way of the web client's copy.
// This file must reproduce that one's behaviour exactly, character for
// character. `protocol/fixtures/positions.json` is the shared contract (F4)
// that a mismatch fails, the same way it guards the Kotlin port.
//
// Pure: no clock, no storage, no network (D1). Keys are ASCII, so the work is
// done on bytes; byte order is the order the scheme is defined in.

public struct PositionError: Error, Equatable, Sendable {
    public let message: String

    public init(_ message: String) {
        self.message = message
    }
}

public enum Position {
    /// The first key in an empty list.
    public static let first = "a0"

    /// A position strictly between `before` and `after`.
    ///
    /// Nil means "no neighbour on that side": `between(nil, nil)` is the first
    /// item in an empty list, `between(last, nil)` appends and
    /// `between(nil, first)` prepends.
    public static func between(_ before: String?, _ after: String?) throws -> String {
        let low = before.map { Array($0.utf8) }
        let high = after.map { Array($0.utf8) }
        return string(try between(low, high))
    }

    /// `count` keys in order between `before` and `after`.
    ///
    /// Not a loop over `between` at the call site: inserting n items one at a
    /// time between the same pair makes each key a character longer than the
    /// last. This spreads them instead.
    public static func betweenMany(_ before: String?, _ after: String?, count: Int) throws -> [String] {
        guard count >= 0 else {
            throw PositionError("count must be a non-negative integer, got \(count)")
        }
        let low = before.map { Array($0.utf8) }
        let high = after.map { Array($0.utf8) }
        return try betweenMany(low, high, count).map(string)
    }

    /// Throws unless `key` is a well-formed position.
    public static func validate(_ key: String) throws {
        try validate(Array(key.utf8))
    }

    public static func isValid(_ key: String) -> Bool {
        (try? validate(key)) != nil
    }

    // MARK: - On bytes

    private typealias Key = [UInt8]

    /// ASCII-ordered, so byte comparison and digit order agree.
    private static let base62 = Key("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz".utf8)
    private static let zero = UInt8(ascii: "0")
    private static let lastDigit = UInt8(ascii: "z")

    /// "A" followed by 26 zeros: the smallest integer part the encoding allows.
    private static let smallestInteger = [UInt8(ascii: "A")] + Key(repeating: zero, count: 26)

    private static func string(_ key: Key) -> String {
        String(decoding: key, as: UTF8.self)
    }

    private static func precedes(_ a: Key, _ b: Key) -> Bool {
        a.lexicographicallyPrecedes(b)
    }

    /// The value of a base-62 digit, or nil when the byte is not one.
    private static func digitValue(_ byte: UInt8) -> Int? {
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): Int(byte - UInt8(ascii: "0"))
        case UInt8(ascii: "A")...UInt8(ascii: "Z"): Int(byte - UInt8(ascii: "A")) + 10
        case UInt8(ascii: "a")...UInt8(ascii: "z"): Int(byte - UInt8(ascii: "a")) + 36
        default: nil
        }
    }

    private static func requireDigit(_ byte: UInt8, in key: Key) throws -> Int {
        guard let value = digitValue(byte) else {
            throw PositionError("invalid digit in position: \(string(key))")
        }
        return value
    }

    private static func between(_ before: Key?, _ after: Key?) throws -> Key {
        if let before { try validate(before) }
        if let after { try validate(after) }
        if let before, let after, !precedes(before, after) {
            throw PositionError("positions out of order: \(string(before)) >= \(string(after))")
        }

        guard let before else {
            guard let after else { return Key(first.utf8) }
            // Prepend.
            let integer = try integerPart(after)
            let fraction = Key(after[integer.count...])

            // A key with a fractional part is already above its own integer
            // part, so the integer alone sits between it and everything below.
            if integer == smallestInteger {
                return try checkLength(integer + midpoint([], fraction))
            }
            if precedes(integer, after) { return integer }

            guard let decremented = try decrementInteger(integer) else {
                throw PositionError("cannot prepend any further")
            }
            return decremented
        }

        guard let after else {
            // Append: the common case, and the one the integer part exists for.
            let integer = try integerPart(before)
            let fraction = Key(before[integer.count...])
            if let incremented = try incrementInteger(integer) { return incremented }
            return try checkLength(integer + midpoint(fraction, nil))
        }

        let beforeInteger = try integerPart(before)
        let afterInteger = try integerPart(after)
        let beforeFraction = Key(before[beforeInteger.count...])
        if beforeInteger == afterInteger {
            let afterFraction = Key(after[afterInteger.count...])
            return try checkLength(beforeInteger + midpoint(beforeFraction, afterFraction))
        }

        guard let incremented = try incrementInteger(beforeInteger) else {
            throw PositionError("integer part overflowed")
        }
        // If the next whole integer still lands below `after`, use it: it is
        // the shortest key that fits.
        if precedes(incremented, after) { return incremented }
        return try checkLength(beforeInteger + midpoint(beforeFraction, nil))
    }

    /// Repeatedly inserting at the same spot lengthens the key each time. A key
    /// the server would reject at the boundary (F3) must fail here, where the
    /// message can say why, rather than as a rejected mutation later.
    private static func checkLength(_ key: Key) throws -> Key {
        if key.count > maxPositionLength {
            throw PositionError(
                "position would be \(key.count) characters, over the \(maxPositionLength) bound"
            )
        }
        return key
    }

    private static func betweenMany(_ before: Key?, _ after: Key?, _ count: Int) throws -> [Key] {
        if count == 0 { return [] }
        if count == 1 { return [try between(before, after)] }

        guard let after else {
            // Appending is cheap: walk forward from each new key.
            var cursor = before
            var keys: [Key] = []
            for _ in 0..<count {
                let next = try between(cursor, nil)
                keys.append(next)
                cursor = next
            }
            return keys
        }

        guard let before else {
            // Prepending, built backwards then reversed so the result is ascending.
            var cursor = after
            var keys: [Key] = []
            for _ in 0..<count {
                cursor = try between(nil, cursor)
                keys.append(cursor)
            }
            return keys.reversed()
        }

        // Bisect: the middle key first, then fill both halves. Splitting this
        // way makes the keys grow with log(count) rather than with count.
        let half = count / 2
        let middle = try between(before, after)
        return try betweenMany(before, middle, half)
            + [middle]
            + betweenMany(middle, after, count - half - 1)
    }

    private static func validate(_ key: Key) throws {
        if key.isEmpty { throw PositionError("position is empty") }

        let integer = try integerPart(key)
        let fraction = key[integer.count...]
        // A trailing zero is a second spelling of the same position; forbidding
        // it keeps the encoding canonical, so equal keys are equal strings.
        if fraction.last == zero {
            throw PositionError("position has a trailing zero: \(string(key))")
        }
        for byte in fraction {
            _ = try requireDigit(byte, in: key)
        }
    }

    /// The declared length of the integer part, read from its first character.
    private static func integerLength(_ head: UInt8) throws -> Int {
        switch head {
        case UInt8(ascii: "a")...UInt8(ascii: "z"): Int(head - UInt8(ascii: "a")) + 2
        case UInt8(ascii: "A")...UInt8(ascii: "Z"): Int(UInt8(ascii: "Z") - head) + 2
        default: throw PositionError("invalid position head: \(string([head]))")
        }
    }

    private static func integerPart(_ key: Key) throws -> Key {
        guard let head = key.first else { throw PositionError("invalid position head: ") }
        let length = try integerLength(head)
        if length > key.count { throw PositionError("position is too short: \(string(key))") }
        let integer = Key(key[..<length])
        for byte in integer.dropFirst() {
            _ = try requireDigit(byte, in: key)
        }
        return integer
    }

    /// Nil when the integer part cannot go any higher.
    private static func incrementInteger(_ integer: Key) throws -> Key? {
        let head = integer[0]
        var digits = Key(integer.dropFirst())

        var carry = true
        var index = digits.count - 1
        while carry && index >= 0 {
            let next = try requireDigit(digits[index], in: integer) + 1
            if next == base62.count {
                digits[index] = zero
            } else {
                digits[index] = base62[next]
                carry = false
            }
            index -= 1
        }

        if !carry { return [head] + digits }

        // Every digit rolled over, so the integer part needs to change length.
        if head == UInt8(ascii: "Z") { return [UInt8(ascii: "a"), zero] }
        if head == UInt8(ascii: "z") { return nil }

        let nextHead = head + 1
        // Crossing from the negative half shortens; staying in the positive
        // half lengthens. The length is encoded in the head, so both stay consistent.
        if nextHead > UInt8(ascii: "a") {
            digits.append(zero)
        } else {
            digits.removeLast()
        }
        return [nextHead] + digits
    }

    /// Nil when the integer part cannot go any lower.
    private static func decrementInteger(_ integer: Key) throws -> Key? {
        let head = integer[0]
        var digits = Key(integer.dropFirst())

        var borrow = true
        var index = digits.count - 1
        while borrow && index >= 0 {
            let next = try requireDigit(digits[index], in: integer) - 1
            if next == -1 {
                digits[index] = lastDigit
            } else {
                digits[index] = base62[next]
                borrow = false
            }
            index -= 1
        }

        if !borrow { return [head] + digits }

        if head == UInt8(ascii: "a") { return [UInt8(ascii: "Z"), lastDigit] }
        if head == UInt8(ascii: "A") { return nil }

        let nextHead = head - 1
        if nextHead < UInt8(ascii: "Z") {
            digits.append(lastDigit)
        } else {
            digits.removeLast()
        }
        return [nextHead] + digits
    }

    /// The shortest fractional part strictly between `a` and `b`, where both
    /// are fractional parts of the same integer part. A nil `b` means "no
    /// upper bound within this integer".
    private static func midpoint(_ a: Key, _ b: Key?) throws -> Key {
        if let b, !precedes(a, b) {
            throw PositionError("fractions out of order: \(string(a)) >= \(string(b))")
        }
        if a.last == zero || b?.last == zero {
            throw PositionError("fraction has a trailing zero")
        }

        if let b {
            // Strip the shared prefix and recurse: the answer keeps that
            // prefix, and what is left is the same problem on shorter strings.
            // Past the end of `a` the implied digit is "0", which is what
            // makes "ab" and "ab0V" compare the way the encoding says they should.
            var shared = 0
            while shared < b.count && (shared < a.count ? a[shared] : zero) == b[shared] {
                shared += 1
            }
            if shared > 0 {
                let restOfA = Key(a.dropFirst(shared))
                let restOfB = Key(b.dropFirst(shared))
                return try Key(b[..<shared]) + midpoint(restOfA, restOfB)
            }
        }

        let digitA = try a.first.map { try requireDigit($0, in: a) } ?? 0
        let digitB = try b?.first.map { try requireDigit($0, in: b ?? []) } ?? base62.count

        if digitB - digitA > 1 {
            // There is room for a digit strictly between them: one character
            // is enough. Halves round up, as `Math.round` does.
            return [base62[(digitA + digitB + 1) / 2]]
        }

        // The digits are consecutive, so the answer has to be longer.
        if let b, b.count > 1 { return [b[0]] }
        return try [base62[digitA]] + midpoint(Key(a.dropFirst()), nil)
    }
}
