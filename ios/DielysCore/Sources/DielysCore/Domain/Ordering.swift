// How tasks and lists are ordered. The Swift reading of the web client's
// `domain/taskOrder.ts`, `taskPlacement.ts` and `listOrder.ts`, which follow
// Android's. Pure: no clock, no storage, no network (D1).

/// Plain byte order, which is what a position and an id sort by (F5.5).
///
/// Not Swift's own `<` on `String`: that compares by Unicode rules, and the
/// other clients and the server compare code units. For the ASCII that
/// positions and ids are made of the two agree, but this says what is meant.
public func precedesInCodeUnitOrder(_ a: String, _ b: String) -> Bool {
    a.utf8.lexicographicallyPrecedes(b.utf8)
}

public enum Ordering {
    /// `(position, id)` ascending (F5.5). The id breaks a tie when two devices
    /// insert at the same spot while offline.
    public static func sorted(_ tasks: [TaskItem]) -> [TaskItem] {
        tasks.sorted { a, b in
            if a.position != b.position { return precedesInCodeUnitOrder(a.position, b.position) }
            return precedesInCodeUnitOrder(a.id, b.id)
        }
    }

    /// The tasks still to do, in order.
    public static func active(_ tasks: [TaskItem]) -> [TaskItem] {
        sorted(tasks.filter { $0.deletedAt == nil && !$0.done })
    }

    /// The tasks ticked off, in order.
    public static func done(_ tasks: [TaskItem]) -> [TaskItem] {
        sorted(tasks.filter { $0.deletedAt == nil && $0.done })
    }

    /// This account's list order, as the server would answer it (PROTOCOL.md
    /// "Ordering the lists"): positioned lists first by position, then the
    /// unpositioned ones in the order the last memberships answer gave them
    /// (`rank`), with lists made here and not yet on the server last.
    public static func sorted(_ lists: [LocalList]) -> [LocalList] {
        lists.sorted { a, b in
            switch (a.position, b.position) {
            case (let left?, let right?):
                if left != right { return precedesInCodeUnitOrder(left, right) }
                return precedesInCodeUnitOrder(a.id, b.id)
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            case (nil, nil):
                if a.rank != b.rank { return a.rank < b.rank }
                return precedesInCodeUnitOrder(a.id, b.id)
            }
        }
    }

    /// Where the top of a list is for a new task arriving there (#62): under
    /// the run of starred tasks at the top. A star writes a position rather
    /// than acting as a sort key, so that run is what "starred" looks like.
    public static func spotUnderStarred(_ active: [TaskItem]) -> Int {
        var index = 0
        while index < active.count && active[index].starred { index += 1 }
        return index
    }

    /// Gives every list without a position one, in the order it is already
    /// shown, so the first drag changes nothing but the row that was moved.
    public static func seedPositions(_ ordered: [LocalList]) throws -> [LocalList] {
        if ordered.allSatisfy({ $0.position != nil }) { return ordered }
        var previous: String?
        var seeded: [LocalList] = []
        for var list in ordered {
            let position = try list.position ?? Position.between(previous, nil)
            previous = position
            list.position = position
            seeded.append(list)
        }
        return seeded
    }

    /// A row that was dragged, and the rows it now lies between.
    public struct Landing: Equatable, Sendable {
        public var id: String
        public var after: String?
        public var before: String?
    }

    /// Where a drag ended, as `Repository`'s moves want it: the neighbours on
    /// either side. `to` is counted before the row is taken out, which is how
    /// a list on the iPhone reports a drag. Nil when the row did not move.
    public static func landing(in ids: [String], from: Int, to: Int) -> Landing? {
        guard ids.indices.contains(from), (0...ids.count).contains(to) else { return nil }
        let at = to > from ? to - 1 : to
        if at == from { return nil }
        var rest = ids
        let id = rest.remove(at: from)
        return Landing(
            id: id,
            after: at > 0 ? rest[at - 1] : nil,
            before: at < rest.count ? rest[at] : nil
        )
    }
}
