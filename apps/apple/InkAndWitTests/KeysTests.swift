import SwiftUI
import Testing

@testable import InkAndWit

/// The keys of an iPad's keyboard (decision 1573).
struct KeysTests {
    private func name(_ key: KeyEquivalent, _ modifiers: EventModifiers) -> String {
        "\(key.character) \(modifiers.rawValue)"
    }

    @Test func noTwoThingsHaveOneKey() {
        var held = Set<String>()
        // The menu Go, Add and the account (`InkCommands`).
        for key in ["1", "2", "3", "4", "5", "6", "7", "n", ","] {
            held.insert(name(KeyEquivalent(Character(key)), .command))
        }
        held.insert(name("f", [.command, .option]))
        for key in Key.allCases {
            let shortcut = key.shortcut
            #expect(held.insert(name(shortcut.key, shortcut.modifiers)).inserted, "\(key)")
        }
    }

    @Test func everyKeyHasItsPlaceInAMenu() {
        let menus =
            Key.steps + Key.moves + Key.looks + Key.marks + Key.ways + Key.views + Key.list
        #expect(menus.count == Key.allCases.count)
        #expect(Set(menus) == Set(Key.allCases))
    }

    @Test func everyMoveHasAKeyOfItsOwn() {
        for shelf in [Shelf.reading, .reference, .done, .stacks] {
            let keys = shelf.moves.map(\.key.0)
            #expect(Set(keys).count == keys.count, "\(shelf)")
        }
    }

    @Test func aHeldKeyIsPressedOnce() {
        let keys = Keys()
        var (details, next) = (0, 0)
        keys.take([.details: .init { details += 1 }, .next: .init { next += 1 }], from: UUID())
        // As the system says it again while it is held, and then pressed once more.
        for at in [10, 10.5, 10.6, 10.7, 12] { keys.press(.details, at: at) }
        #expect(details == 2)
        for at in [20, 20.5, 20.6] { keys.press(.next, at: at) }
        #expect(next == 3)
    }
}
