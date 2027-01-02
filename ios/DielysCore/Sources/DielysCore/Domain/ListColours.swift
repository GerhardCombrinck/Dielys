// Which of the palette's colours a list wears. The Swift reading of the web
// client's `domain/accents.ts`, which follows Android's. The choice is kept on
// the device and never sent: the other person on a shared list picks their
// own. Pure: no clock, no storage, no network (D1).

public enum ListColours {
    /// How many colours there are to pick from. `Accents.all` has as many.
    public static let count = 8

    /// Whichever colour the fewest lists wear. Ties go to the lowest index, so
    /// the first few lists on a new phone come out in the palette's own order.
    public static func leastUsed(_ usage: [Int: Int]) -> Int {
        var best = 0
        for index in 1..<count where (usage[index] ?? 0) < (usage[best] ?? 0) { best = index }
        return best
    }

    /// A steady colour for a list that has not been given one yet.
    public static func hashed(_ listId: String) -> Int {
        var hash: Int32 = 0
        for unit in listId.utf16 { hash = hash &* 31 &+ Int32(unit) }
        let remainder = Int(hash) % count
        return (remainder + count) % count
    }

    /// Gives every list that has no colour the least used one, one at a time,
    /// so lists that arrive together do not all take the same. Colours already
    /// chosen are never changed.
    public static func assign(to listIds: [String], given chosen: [String: Int]) -> [String: Int] {
        var all = chosen
        var usage: [Int: Int] = [:]
        for id in listIds { if let colour = all[id] { usage[colour, default: 0] += 1 } }
        for id in listIds where all[id] == nil {
            let colour = leastUsed(usage)
            all[id] = colour
            usage[colour, default: 0] += 1
        }
        return all
    }
}
