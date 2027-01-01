import Foundation

/// What the member looked for last on this phone, the newest first. It goes nowhere else, and
/// leaves with the library when they sign out.
extension Kept {
    var searches: [SearchAsk] {
        // An earlier version kept its words alone.
        last("searches", as: [SearchAsk].self)
            ?? last("searches", as: [String].self)?.map { SearchAsk(words: $0) } ?? []
    }

    func remember(search: SearchAsk) throws {
        let others = searches.filter { !$0.isSame(as: search) }
        try keep(Array(([search] + others).prefix(8)), as: "searches")
    }

    /// One of them, or all.
    func forget(search: SearchAsk?) {
        let left = search.map { gone in searches.filter { $0 != gone } } ?? []
        if left.isEmpty { forget("searches") } else { try? keep(left, as: "searches") }
    }
}

extension Library {
    /// Keeps what was looked for on this phone, for the member whose library it is.
    func remember(search: SearchAsk) {
        guard me != nil, search.isAsked else { return }
        var search = search
        search.words = search.typed
        try? kept.remember(search: search)
    }
}
